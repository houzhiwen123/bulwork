// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {Ownable2StepUpgradeable} from "@openzeppelin/contracts-upgradeable/access/Ownable2StepUpgradeable.sol";
import {ReentrancyGuardUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/ReentrancyGuardUpgradeable.sol";
import {PerpBalancer} from "../policy/PerpBalancer.sol";
import {PerpMath} from "../policy/PerpMath.sol";
import {IPerpToken} from "../interfaces/IPerpToken.sol";
import {IBondsManager} from "../interfaces/IBondsManager.sol";

interface IFeePolicyController {
    struct OpSystemChange {
        uint256 subDRPre;
        uint256 subDRPost;
        uint256 vmDRPre;
        uint256 vmDRPost;
    }

    struct OpFeeInput {
        bool isPerpSrOp;
        bool isFlashOp;
        OpSystemChange systemDeviation;
    }

    struct OpFees {
        uint256 totalFeePerc;
        uint256 protocolFeePerc;
    }

    function computeOpFees(OpFeeInput calldata input) external view returns (OpFees memory);
    function computeRebalanceVal(uint256 srTVL, uint256 jrTVL, uint256 targetSystemRatio)
        external
        view
        returns (uint256, bool);
    function protocolFeeCollector() external view returns (address);
    function perpSrAUMFeePerc() external view returns (uint64);
    function perpJrAUMFeePerc() external view returns (uint64);
}

interface IBondIssuerController {
    struct BondInfo {
        address manager;
        bytes32 bondID;
        address srTranche;
        address jrTranche;
    }

    function issue() external returns (bool issued, BondInfo memory info);
    function latestBondInfo() external view returns (BondInfo memory);
    function bondsManager() external view returns (address);
}

interface IUnderlyingOracleController {
    function cachePrice() external;
    function resetCache() external;
}

contract PerpController is Initializable, Ownable2StepUpgradeable, ReentrancyGuardUpgradeable {
    using SafeERC20 for IERC20;

    error InsufficientLiquidity();
    error InsufficientRollover();
    error InvalidParamDefn();
    error InvalidPerc();
    error LastRebalanceTooRecent();
    error NoOp();
    error OpDisabled();
    error OutOfRebalanceWindow();
    error SlippageExceededLimit();
    error SystemOpsPaused();
    error UnauthorizedCall();
    error UnexpectedAsset();
    error UnexpectedAmount();
    error UserOpsPaused();
    error ValueCapExceeded();
    error ZeroSupply();

    event AumFees(address indexed token, uint256 amount);
    event OpFees(address indexed token, uint256 totalFeeAmt, uint256 protocolFeeAmt);
    event Rebalance(uint256 rebalanceValue, bool isPerpSrPayer);

    uint256 private constant WAD = 1e18;
    uint32 private constant PRIME_APPROVAL = uint32(bytes4(keccak256("primeApproval(address)")));
    uint32 private constant REVOKE_APPROVAL = uint32(bytes4(keccak256("revokeApproval(address)")));
    PerpMath private immutable _math;

    struct FeePerc {
        uint256 totalFeePerc;
        uint256 protocolFeePerc;
    }

    struct TokenAmount {
        address token;
        uint256 amount;
    }

    struct BondInfo {
        address manager;
        bytes32 bondID;
        address srTranche;
        address jrTranche;
    }

    struct PerpState {
        uint256 totalSupply;
        uint256 reserveValue;
        uint256 vm;
    }

    struct SystemState {
        PerpState perpSr;
        PerpState perpJr;
    }

    struct MintQuote {
        SystemState preState;
        SystemState postState;
        uint256 srGrossShares;
        uint256 jrGrossShares;
        uint256 srValue;
        uint256 jrValue;
        FeePerc srFeePerc;
        FeePerc jrFeePerc;
    }

    address public underlying;
    address public perpSr;
    address public perpJr;
    address public feePolicy;
    address public balancer;
    address public issuer;
    address public keeper;
    address public underlyingOracle;

    uint256 public targetSystemRatio;
    uint256 public targetPerpJrVM;
    uint256 public valueCap;
    uint256 public minCleanupVal;
    uint256 public perpJrReservedUnderlyingAmt;
    uint64 public perpJrReservedUnderlyingPerc;
    uint32 public minMaturitySec;
    uint32 public rebalanceFreqSec;
    uint32 public rebalanceWindowOffsetSec;
    uint32 public rebalanceWindowLengthSec;
    uint64 public lastRebalanceTimestampSec;
    bool public userOpsPaused;
    bool public systemOpsPaused;

    mapping(address => uint256) public collectedFeeBal;
    mapping(address => uint256) public protocolFeeBals;
    BondInfo private _latestBondInfo;

    modifier onlyKeeper() {
        if (msg.sender != keeper) revert UnauthorizedCall();
        _;
    }

    constructor() {
        _math = new PerpMath();
        _disableInitializers();
    }

    function init(address underlying_, address perpSr_, address perpJr_) external virtual initializer {
        if (underlying_ == address(0) || perpSr_ == address(0) || perpJr_ == address(0)) {
            revert InvalidParamDefn();
        }
        underlying = underlying_;
        perpSr = perpSr_;
        perpJr = perpJr_;
        keeper = msg.sender;
        targetSystemRatio = 2_847_475_019e9;
        targetPerpJrVM = 1_333_333_333_000_000_000;
        valueCap = 1_000_000_000;
        minCleanupVal = 1_000_000;
        minMaturitySec = 604_800;
        perpJrReservedUnderlyingAmt = 1_000_000;
        perpJrReservedUnderlyingPerc = 1e16;
        rebalanceFreqSec = 86_400;
        rebalanceWindowOffsetSec = 64_800;
        rebalanceWindowLengthSec = 86_400;
        userOpsPaused = true;
        __Ownable_init(msg.sender);
        __Ownable2Step_init();
        __ReentrancyGuard_init();
    }

    function latestBondInfo() external view returns (BondInfo memory) {
        return _latestBondInfo;
    }

    function systemReserveState()
        public
        view
        returns (
            SystemState memory state,
            PerpBalancer.ReserveData memory perpSrRd,
            PerpBalancer.ReserveData memory perpJrRd
        )
    {
        perpSrRd = IPerpToken(perpSr).reserveData();
        perpJrRd = IPerpToken(perpJr).reserveData();
        state.perpSr = _perpState(perpSr, perpSrRd);
        state.perpJr = _perpState(perpJr, perpJrRd);
    }

    function systemDeviations() public view returns (uint256 subDR_, uint256 vmDR_) {
        (SystemState memory state,,) = systemReserveState();
        return computeDRs(state, targetSystemRatio, targetPerpJrVM);
    }

    function computeDRs(SystemState memory state, uint256 targetSystemRatio_, uint256 targetPerpJrVM_)
        public
        pure
        returns (uint256 subDR_, uint256 vmDR_)
    {
        if (state.perpSr.reserveValue == 0) return (type(uint120).max, 0);
        if (state.perpJr.reserveValue == 0) return (0, 0);
        // TARGET-CONFIRMED: flashRedeem2_sr (DIFF_HARNESS.md fee-rounding probe).
        subDR_ = Math.mulDiv(
            Math.mulDiv(state.perpJr.reserveValue, WAD, state.perpSr.reserveValue), WAD, targetSystemRatio_
        );
        vmDR_ = Math.mulDiv(state.perpJr.vm, WAD, targetPerpJrVM_);
    }

    function reservedPerpJrLiquidity() public view returns (uint256) {
        PerpState memory jr = _perpState(perpJr, IPerpToken(perpJr).reserveData());
        uint256 percentage = Math.mulDiv(jr.reserveValue, perpJrReservedUnderlyingPerc, WAD);
        return percentage > perpJrReservedUnderlyingAmt ? percentage : perpJrReservedUnderlyingAmt;
    }

    function availPerpJrLiquidity() public view returns (uint256) {
        uint256 idle = IERC20(underlying).balanceOf(perpJr);
        uint256 reserved = reservedPerpJrLiquidity();
        return idle > reserved ? idle - reserved : 0;
    }

    function rebalanceWindow(uint256 blockTs) public view returns (uint64 windowStart, uint64 windowEnd) {
        uint256 start =
            ((blockTs - rebalanceWindowOffsetSec) / rebalanceFreqSec) * rebalanceFreqSec + rebalanceWindowOffsetSec;
        windowStart = SafeCast.toUint64(start);
        windowEnd = SafeCast.toUint64(start + rebalanceWindowLengthSec);
    }

    function pauseUserOps(bool paused) external onlyKeeper {
        userOpsPaused = paused;
    }

    function pauseSystemOps(bool paused) external onlyKeeper {
        systemOpsPaused = paused;
    }

    function updateDRTargets(uint256 targetSystemRatio_, uint256 targetPerpJrVM_) external onlyOwner {
        if (targetSystemRatio_ <= WAD || targetPerpJrVM_ == 0) revert InvalidParamDefn();
        targetSystemRatio = targetSystemRatio_;
        targetPerpJrVM = targetPerpJrVM_;
    }

    function updateFeePolicy(address feePolicy_) external onlyOwner {
        feePolicy = feePolicy_;
    }

    function updateIssuer(address issuer_) external onlyOwner {
        address oldIssuer = issuer;
        if (oldIssuer != address(0)) {
            _callJrApproval(REVOKE_APPROVAL, IBondIssuerController(oldIssuer).bondsManager());
        }
        _callJrApproval(PRIME_APPROVAL, IBondIssuerController(issuer_).bondsManager());
        issuer = issuer_;
    }

    function _callJrApproval(uint32 selector, address spender) private {
        assembly ("memory-safe") {
            mstore(0, shl(224, selector))
            mstore(4, spender)
            if iszero(call(gas(), sload(perpJr.slot), 0, 0, 36, 0, 0)) {
                returndatacopy(0, 0, returndatasize())
                revert(0, returndatasize())
            }
        }
    }

    function setUnderlyingOracle() external onlyOwner {
        underlyingOracle = IBondsManager(IBondIssuerController(issuer).bondsManager()).oracleOf(underlying);
    }

    function resetUnderlyingOracle() external onlyOwner {
        underlyingOracle = address(0);
    }

    function updateKeeper(address keeper_) external onlyOwner {
        keeper = keeper_;
    }

    function updateLiquidityThresholds(uint256 amount_, uint64 percentage_) external onlyOwner {
        if (percentage_ > WAD) revert InvalidPerc();
        perpJrReservedUnderlyingAmt = amount_;
        perpJrReservedUnderlyingPerc = percentage_;
    }

    function updateMinCleanupVal(uint256 minCleanupVal_) external onlyOwner {
        minCleanupVal = minCleanupVal_;
    }

    function updatePerpBalancer(address balancer_) external onlyOwner {
        balancer = balancer_;
    }

    function updateRebalanceWindow(uint32 freqSec, uint32 windowOffsetSec, uint32 windowLengthSec) external onlyOwner {
        if (freqSec == 0 || windowOffsetSec > freqSec || windowLengthSec == 0 || windowLengthSec > freqSec) {
            revert InvalidParamDefn();
        }
        rebalanceFreqSec = freqSec;
        rebalanceWindowOffsetSec = windowOffsetSec;
        rebalanceWindowLengthSec = windowLengthSec;
    }

    function updateRolloverEligibility(uint32 minMaturitySec_) external onlyOwner {
        if (minMaturitySec_ == 0) revert InvalidParamDefn();
        minMaturitySec = minMaturitySec_;
    }

    function updateValueCap(uint256 valueCap_) external onlyKeeper {
        valueCap = valueCap_;
    }

    function flashMint2(
        uint256 underlyingAmtIntoPerpSr,
        uint256 underlyingAmtIntoPerpJr,
        uint256 minPerpSrAmtOut,
        uint256 minPerpJrAmtOut
    )
        external
        nonReentrant
        returns (uint256 perpSrAmt, uint256 perpJrAmt, FeePerc memory perpSrFeePerc, FeePerc memory perpJrFeePerc)
    {
        _requireUserOperation(underlyingAmtIntoPerpSr, underlyingAmtIntoPerpJr);
        // TARGET-CONFIRMED: entry cachePrice / final resetCache (ROUND18_ORACLE_CACHE.md).
        _cacheOraclePrice();
        MintQuote memory quote = _quoteUnderlyingMint(underlyingAmtIntoPerpSr, underlyingAmtIntoPerpJr);
        // TARGET-CONFIRMED: flashMint2_sr/jr/both (DIFF_HARNESS.md triage).
        _receiveUnderlying(perpSr, underlyingAmtIntoPerpSr);
        if (quote.srGrossShares != 0) IPerpToken(perpSr).mintTo(address(this), quote.srGrossShares);
        _receiveUnderlying(perpJr, underlyingAmtIntoPerpJr);
        if (quote.jrGrossShares != 0) IPerpToken(perpJr).mintTo(address(this), quote.jrGrossShares);

        if (underlyingAmtIntoPerpSr != 0 && issuer != address(0)) {
            _issueAndRegister();
            // TARGET-CONFIRMED: value_cap_at/over revert selector; cleanup-threshold mechanism is inferred.
            if (IERC20(underlying).balanceOf(perpSr) > minCleanupVal) {
                if (!_executeRollover()) {
                    revert InsufficientRollover();
                }
            }
        }

        (quote.postState,,) = systemReserveState();
        (quote.srFeePerc, quote.jrFeePerc) = _computeFeePercs(quote.preState, quote.postState, true, true, true);
        perpSrFeePerc = quote.srFeePerc;
        perpJrFeePerc = quote.jrFeePerc;
        if (
            (underlyingAmtIntoPerpSr != 0 && perpSrFeePerc.totalFeePerc >= WAD)
                || (underlyingAmtIntoPerpJr != 0 && perpJrFeePerc.totalFeePerc >= WAD)
        ) revert OpDisabled();
        (perpSrAmt, perpJrAmt) = _calculateMintAmounts(quote, minPerpSrAmtOut, minPerpJrAmtOut);
        // TARGET-CONFIRMED: flashMint2_sr/jr/both (DIFF_HARNESS.md triage).
        if (perpSrAmt != 0) IERC20(perpSr).safeTransfer(msg.sender, perpSrAmt);
        if (quote.srGrossShares != 0) _recordFee(perpSr, quote.srGrossShares, quote.srFeePerc);
        if (perpJrAmt != 0) IERC20(perpJr).safeTransfer(msg.sender, perpJrAmt);
        if (quote.jrGrossShares != 0) _recordFee(perpJr, quote.jrGrossShares, quote.jrFeePerc);
        // TARGET-CONFIRMED: failing value-cap paths transfer outputs and record fees before the
        // final check; the revert remains atomic (Controller differential, fixed block 54,990,962).
        _checkValueCap(quote.preState, quote.postState, underlyingAmtIntoPerpSr, underlyingAmtIntoPerpJr);
        // TARGET-CONFIRMED: entry cachePrice / final resetCache (ROUND18_ORACLE_CACHE.md).
        _resetOracleCache();
    }

    function flashRedeem2(uint256 perpSrAmtRedeemed, uint256 perpJrAmtRedeemed, uint256 minUnderlyingAmtOut)
        external
        nonReentrant
        returns (uint256 underlyingAmt, FeePerc memory perpSrFeePerc, FeePerc memory perpJrFeePerc)
    {
        _requireUserOperation(perpSrAmtRedeemed, perpJrAmtRedeemed);
        SystemState memory preState;
        PerpBalancer.ReserveData memory srRd;
        PerpBalancer.ReserveData memory preJrRd;
        (preState, srRd, preJrRd) = systemReserveState();
        uint256 srGross = perpSrAmtRedeemed == 0
            ? 0
            : Math.mulDiv(perpSrAmtRedeemed, preState.perpSr.reserveValue, preState.perpSr.totalSupply);
        uint256 jrGross = perpJrAmtRedeemed == 0
            ? 0
            : Math.mulDiv(perpJrAmtRedeemed, preState.perpJr.reserveValue, preState.perpJr.totalSupply);

        _moveSrReservesToPerpJr(srRd, srGross);
        // TARGET-CONFIRMED: flashRedeem2_sr/jr (DIFF_HARNESS.md triage).
        if (perpSrAmtRedeemed != 0) IPerpToken(perpSr).burnFrom(msg.sender, perpSrAmtRedeemed);
        if (perpJrAmtRedeemed != 0) IPerpToken(perpJr).burnFrom(msg.sender, perpJrAmtRedeemed);
        _withdrawUnderlying(perpJr, srGross + jrGross);

        SystemState memory postState;
        PerpBalancer.ReserveData memory postJrRd;
        (postState,, postJrRd) = systemReserveState();
        (perpSrFeePerc, perpJrFeePerc) =
            _computeFeePercs(preState, postState, true, perpSrAmtRedeemed != 0, perpJrAmtRedeemed != 0);
        if (
            (perpSrAmtRedeemed != 0 && perpSrFeePerc.totalFeePerc >= WAD)
                || (perpJrAmtRedeemed != 0 && perpJrFeePerc.totalFeePerc >= WAD)
        ) revert OpDisabled();

        uint256 srNet = srGross - Math.mulDiv(srGross, perpSrFeePerc.totalFeePerc, WAD);
        uint256 jrNet = jrGross - Math.mulDiv(jrGross, perpJrFeePerc.totalFeePerc, WAD);
        underlyingAmt = srNet + jrNet;
        _sendFlashRedeemOutput(srGross, perpSrFeePerc, msg.sender);
        _sendFlashRedeemOutput(jrGross, perpJrFeePerc, msg.sender);
        if (underlyingAmt < minUnderlyingAmtOut) revert SlippageExceededLimit();

        uint256 reserved = Math.mulDiv(postState.perpJr.reserveValue, perpJrReservedUnderlyingPerc, WAD);
        if (reserved < perpJrReservedUnderlyingAmt) reserved = perpJrReservedUnderlyingAmt;
        if (postJrRd.underlyingBal < preJrRd.underlyingBal && postJrRd.underlyingBal < reserved) {
            revert InsufficientLiquidity();
        }
    }

    function mint2(
        TokenAmount calldata srTrAmtIn,
        TokenAmount calldata jrTrAmtIn,
        uint256 minPerpSrAmtOut,
        uint256 minPerpJrAmtOut
    )
        external
        nonReentrant
        returns (uint256 perpSrAmt, uint256 perpJrAmt, FeePerc memory perpSrFeePerc, FeePerc memory perpJrFeePerc)
    {
        _requireUserOperation(srTrAmtIn.amount, jrTrAmtIn.amount);
        if (issuer != address(0)) _issueAndRegister();
        if (srTrAmtIn.token != _latestBondInfo.srTranche || jrTrAmtIn.token != _latestBondInfo.jrTranche) {
            revert UnexpectedAsset();
        }

        MintQuote memory quote = _quoteTrancheMint(srTrAmtIn, jrTrAmtIn);
        perpSrFeePerc = quote.srFeePerc;
        perpJrFeePerc = quote.jrFeePerc;
        if (perpSrFeePerc.totalFeePerc >= WAD || perpJrFeePerc.totalFeePerc >= WAD) revert OpDisabled();
        (perpSrAmt, perpJrAmt) = _calculateMintAmounts(quote, 0, 0);
        // TARGET-CONFIRMED: mint2_latest_pair (DIFF_HARNESS.md triage).
        _receiveTranche(perpSr, srTrAmtIn);
        _deliverMint(perpSr, quote.srGrossShares, perpSrAmt, quote.srFeePerc);
        _receiveTranche(perpJr, jrTrAmtIn);
        _deliverMint(perpJr, quote.jrGrossShares, perpJrAmt, quote.jrFeePerc);
        if (perpSrAmt < minPerpSrAmtOut || perpJrAmt < minPerpJrAmtOut) revert SlippageExceededLimit();
        _checkValueCap(quote.preState, quote.postState, quote.srValue, quote.jrValue);
    }

    function redeem2(uint256 perpSrAmtRedeemed, uint256 perpJrAmtRedeemed, uint256 minValOut)
        external
        nonReentrant
        returns (
            PerpBalancer.ReserveAmounts memory returnedPerpSrReserveAmounts,
            PerpBalancer.ReserveAmounts memory returnedPerpJrReserveAmounts,
            FeePerc memory perpSrFeePerc,
            FeePerc memory perpJrFeePerc
        )
    {
        _requireUserOperation(perpSrAmtRedeemed, perpJrAmtRedeemed);
        PerpMath.BasketRedemptionQuote memory quote = _quoteRedeem2(perpSrAmtRedeemed, perpJrAmtRedeemed);
        perpSrFeePerc = FeePerc(quote.srTotalFeePerc, quote.srProtocolFeePerc);
        perpJrFeePerc = FeePerc(quote.jrTotalFeePerc, quote.jrProtocolFeePerc);
        returnedPerpSrReserveAmounts = quote.srAmounts;
        returnedPerpJrReserveAmounts = quote.jrAmounts;
        if (quote.basketValue < minValOut) revert SlippageExceededLimit();
        // TARGET-CONFIRMED: redeem2 (DIFF_HARNESS.md triage).
        IPerpToken(perpSr).burnFrom(msg.sender, perpSrAmtRedeemed);
        IPerpToken(perpSr).transferReservesTo(msg.sender, quote.srAmounts);
        _recordRedeemFee(perpSr, perpSrAmtRedeemed, quote.srFeePerp, perpSrFeePerc);
        IPerpToken(perpJr).burnFrom(msg.sender, perpJrAmtRedeemed);
        IPerpToken(perpJr).transferReservesTo(msg.sender, quote.jrAmounts);
        _recordRedeemFee(perpJr, perpJrAmtRedeemed, quote.jrFeePerp, perpJrFeePerc);
    }

    function rebalance() external nonReentrant {
        if (systemOpsPaused) revert SystemOpsPaused();
        (uint64 windowStart, uint64 windowEnd) = rebalanceWindow(block.timestamp);
        if (block.timestamp < windowStart || block.timestamp >= windowEnd) revert OutOfRebalanceWindow();
        if (lastRebalanceTimestampSec != 0 && block.timestamp < uint256(lastRebalanceTimestampSec) + rebalanceFreqSec) {
            revert LastRebalanceTooRecent();
        }
        // TARGET-CONFIRMED: pause, window and cooldown guards precede cachePrice; successful paths still
        // cache before any reserve valuation and reset last (ControllerOraclePriorityProbe.t.sol).
        _cacheOraclePrice();

        // Trace order: protocol-split fee balances settle before computeRebalanceVal; the plan transfers,
        // then AUM mints. See CONTROLLER_PROBES_2.md R2 and CODEX_REVIEW_PROBES.md Round 2 R2/AUM trace.
        _settleCollectedFees();
        (SystemState memory state, PerpBalancer.ReserveData memory srRd, PerpBalancer.ReserveData memory jrRd) =
            systemReserveState();
        (uint256 rebalanceValue, bool isPerpSrPayer) = IFeePolicyController(feePolicy)
            .computeRebalanceVal(state.perpSr.reserveValue, state.perpJr.reserveValue, targetSystemRatio);
        emit Rebalance(rebalanceValue, isPerpSrPayer);

        PerpBalancer.ReserveAmounts memory plan =
            PerpBalancer(balancer).computeSystemRebalancePlan(isPerpSrPayer ? srRd : jrRd, rebalanceValue);
        address payer = isPerpSrPayer ? perpSr : perpJr;
        address receiver = isPerpSrPayer ? perpJr : perpSr;
        IPerpToken(payer).transferReservesTo(receiver, plan);
        IPerpToken(receiver).handleTransferReservesIn(plan);

        _mintAumFee(perpSr, IFeePolicyController(feePolicy).perpSrAUMFeePerc());
        _mintAumFee(perpJr, IFeePolicyController(feePolicy).perpJrAUMFeePerc());
        lastRebalanceTimestampSec = windowStart;
        // TARGET-CONFIRMED: entry cachePrice / final resetCache (ROUND18_ORACLE_CACHE.md).
        _resetOracleCache();
    }

    function upkeep() external nonReentrant {
        if (systemOpsPaused) revert SystemOpsPaused();
        // TARGET-CONFIRMED: entry cachePrice / final resetCache (ROUND18_ORACLE_CACHE.md).
        _cacheOraclePrice();
        bool srRecovered = IPerpToken(perpSr).recover();
        bool jrRecovered = IPerpToken(perpJr).recover();
        bool issued = issuer != address(0) && _issueAndRegister();
        if (!srRecovered && !jrRecovered && !issued) revert NoOp();
        // TARGET-CONFIRMED: entry cachePrice / final resetCache (ROUND18_ORACLE_CACHE.md).
        _resetOracleCache();
    }

    /// @notice Executes the evidence-backed standard or backup rollover branch.
    function rollover() external nonReentrant {
        if (systemOpsPaused) revert SystemOpsPaused();

        // TARGET-CONFIRMED: entry cachePrice / final resetCache (ROUND18_ORACLE_CACHE.md).
        _cacheOraclePrice();
        IPerpToken(perpSr).recover();
        IPerpToken(perpJr).recover();
        if (issuer != address(0)) _issueAndRegister();
        if (!_executeRollover()) revert InsufficientRollover();
        // TARGET-CONFIRMED: entry cachePrice / final resetCache (ROUND18_ORACLE_CACHE.md).
        _resetOracleCache();
    }

    function _executeRollover() private returns (bool executed) {
        PerpBalancer.ReserveData memory srRd = IPerpToken(perpSr).reserveData();
        PerpBalancer.ReserveData memory jrRd = IPerpToken(perpJr).reserveData();
        uint256 jrReserveValue = _perpState(perpJr, jrRd).reserveValue;
        uint256 percentage = Math.mulDiv(jrReserveValue, perpJrReservedUnderlyingPerc, WAD);
        uint256 reserved = percentage > perpJrReservedUnderlyingAmt ? percentage : perpJrReservedUnderlyingAmt;
        address manager = _latestBondInfo.manager;

        PerpBalancer.RolloverExecution memory execution =
            PerpBalancer(balancer).computePerpSrRolloverPlan(srRd, jrRd, manager, minMaturitySec, reserved);
        // INFERRED from the target amount boundary and InsufficientRollover() revert; see DIFF_HARNESS.md.
        if (execution.underlyingValRolled < minCleanupVal) return false;
        // TARGET-CONFIRMED for flashMint2 lazy rollover: reject an incomplete cleanup plan before
        // any reserve movement. Public rollover deliberately permits partial completion.
        if (
            msg.sig == this.flashMint2.selector
                && (execution.stale.underlyingAmt > srRd.underlyingBal
                    || srRd.underlyingBal - execution.stale.underlyingAmt > minCleanupVal)
        ) return false;

        IPerpToken(perpSr).transferReservesTo(perpJr, execution.stale);
        IPerpToken(perpJr).handleTransferReservesIn(execution.stale);

        IPerpToken.BondDeposit[] memory deposits = new IPerpToken.BondDeposit[](execution.freshBondDepositAmts.length);
        for (uint256 i; i < deposits.length; ++i) {
            PerpBalancer.BondDepositParams memory item = execution.freshBondDepositAmts[i];
            deposits[i] = IPerpToken.BondDeposit(item.bondID, item.underlyingAmt);
        }
        IPerpToken(perpJr).bondDepositsForRollover(manager, deposits);

        PerpBalancer.ReserveAmounts memory fresh = PerpBalancer.ReserveAmounts(0, execution.freshSrTrAmts);
        IPerpToken(perpJr).transferReservesTo(perpSr, fresh);
        for (uint256 i; i < execution.freshSrTrAmts.length; ++i) {
            IPerpToken(perpSr).logBalance(execution.freshSrTrAmts[i].token);
        }
        return true;
    }

    function pullProtocolFees(address token, address to, uint256 amount) external {
        address collector = IFeePolicyController(feePolicy).protocolFeeCollector();
        if (msg.sender != collector) revert UnauthorizedCall();
        protocolFeeBals[token] -= amount;
        IERC20(token).safeTransfer(to, amount);
    }

    function _issueAndRegister() private returns (bool issued) {
        IBondIssuerController.BondInfo memory info;
        (issued, info) = IBondIssuerController(issuer).issue();
        _latestBondInfo = BondInfo(info.manager, info.bondID, info.srTranche, info.jrTranche);
        if (info.srTranche != address(0)) IPerpToken(perpSr).registerTranche(info.srTranche);
        if (info.jrTranche != address(0)) IPerpToken(perpJr).registerTranche(info.jrTranche);
    }

    function _resetOracleCache() private {
        address oracle = underlyingOracle;
        if (oracle != address(0)) IUnderlyingOracleController(oracle).resetCache();
    }

    function _cacheOraclePrice() private {
        address oracle = underlyingOracle;
        if (oracle != address(0)) IUnderlyingOracleController(oracle).cachePrice();
    }

    function _receiveUnderlying(address perp, uint256 amount) private {
        if (amount == 0) return;
        IERC20(underlying).safeTransferFrom(msg.sender, perp, amount);
        PerpBalancer.TokenAmount[] memory none = new PerpBalancer.TokenAmount[](0);
        IPerpToken(perp).handleTransferReservesIn(PerpBalancer.ReserveAmounts(amount, none));
    }

    function _receiveTranche(address perp, TokenAmount calldata input) private {
        if (input.amount == 0) return;
        IERC20(input.token).safeTransferFrom(msg.sender, perp, input.amount);
        IPerpToken(perp).handleMint2TrancheIn(input.token);
    }

    function _withdrawUnderlying(address perp, uint256 amount) private {
        if (amount == 0) return;
        PerpBalancer.TokenAmount[] memory none = new PerpBalancer.TokenAmount[](0);
        IPerpToken(perp).transferReservesTo(address(this), PerpBalancer.ReserveAmounts(amount, none));
    }

    function _moveSrReservesToPerpJr(PerpBalancer.ReserveData memory srRd, uint256 amount) private {
        if (amount == 0) return;
        PerpBalancer.ReserveAmounts memory amounts = PerpBalancer(balancer).computeSystemRebalancePlan(srRd, amount);
        IPerpToken(perpSr).transferReservesTo(perpJr, amounts);
        IPerpToken(perpJr).handleTransferReservesIn(amounts);
    }

    function _sendFlashRedeemOutput(uint256 gross, FeePerc memory fee, address to) private {
        if (gross == 0) return;
        uint256 feeAmt = Math.mulDiv(gross, fee.totalFeePerc, WAD);
        IERC20(underlying).safeTransfer(to, gross - feeAmt);
        _recordFee(underlying, gross, fee);
    }

    function _recordFee(address token, uint256 gross, FeePerc memory fee) private returns (uint256 totalFeeAmt) {
        totalFeeAmt = Math.mulDiv(gross, fee.totalFeePerc, WAD);
        // Round-1 split vectors match protocolFeeAmt = floor(gross * protocolFeePerc / 1e18);
        // collected fees are the remainder: totalFeeAmt - protocolFeeAmt.
        uint256 protocolFeeAmt = Math.mulDiv(gross, fee.protocolFeePerc, WAD);
        protocolFeeBals[token] += protocolFeeAmt;
        collectedFeeBal[token] += totalFeeAmt - protocolFeeAmt;
        emit OpFees(token, totalFeeAmt, protocolFeeAmt);
    }

    function _recordRedeemFee(address token, uint256 input, uint256 feePerp, FeePerc memory fee) private {
        IPerpToken(token).mintTo(address(this), feePerp);
        uint256 protocolFeeAmt = Math.mulDiv(input, fee.protocolFeePerc, WAD);
        protocolFeeBals[token] += protocolFeeAmt;
        collectedFeeBal[token] += feePerp - protocolFeeAmt;
        emit OpFees(token, feePerp, protocolFeeAmt);
    }

    function _settleCollectedFees() private {
        uint256 srCollected = collectedFeeBal[perpSr];
        if (srCollected != 0) {
            collectedFeeBal[perpSr] = 0;
            IPerpToken(perpSr).burnFrom(address(this), srCollected);
        }
        uint256 jrCollected = collectedFeeBal[perpJr];
        if (jrCollected != 0) {
            collectedFeeBal[perpJr] = 0;
            IPerpToken(perpJr).burnFrom(address(this), jrCollected);
        }
        uint256 underlyingCollected = collectedFeeBal[underlying];
        if (underlyingCollected != 0) {
            collectedFeeBal[underlying] = 0;
            IERC20(underlying).safeTransfer(perpJr, underlyingCollected);
            PerpBalancer.TokenAmount[] memory none = new PerpBalancer.TokenAmount[](0);
            IPerpToken(perpJr).handleTransferReservesIn(PerpBalancer.ReserveAmounts(underlyingCollected, none));
        }
    }

    function _mintAumFee(address perp, uint64 feePerc) private {
        if (feePerc == 0) return;
        uint256 supply = IPerpToken(perp).totalSupply();
        uint256 amount = Math.mulDiv(supply, feePerc, WAD - feePerc);
        IPerpToken(perp).mintTo(IFeePolicyController(feePolicy).protocolFeeCollector(), amount);
        emit AumFees(perp, amount);
    }

    function _computeFeePercs(
        SystemState memory preState,
        SystemState memory postState,
        bool isFlashOp,
        bool srOp,
        bool jrOp
    ) private view returns (FeePerc memory srFee, FeePerc memory jrFee) {
        (srFee.totalFeePerc, srFee.protocolFeePerc, jrFee.totalFeePerc, jrFee.protocolFeePerc) =
            _math.computeFeePercs(
                feePolicy,
                preState.perpSr.reserveValue,
                preState.perpJr.reserveValue,
                preState.perpJr.vm,
                postState.perpSr.reserveValue,
                postState.perpJr.reserveValue,
                postState.perpJr.vm,
                targetSystemRatio,
                targetPerpJrVM,
                isFlashOp,
                srOp,
                jrOp
            );
    }

    function _quoteUnderlyingMint(uint256 srInput, uint256 jrInput) private view returns (MintQuote memory quote) {
        SystemState memory preState;
        (preState,,) = systemReserveState();
        quote.preState = preState;
        (quote.srGrossShares, quote.jrGrossShares) = _math.proRataMintShares(
            srInput,
            jrInput,
            preState.perpSr.totalSupply,
            preState.perpJr.totalSupply,
            preState.perpSr.reserveValue,
            preState.perpJr.reserveValue
        );
    }

    function _quoteTrancheMint(TokenAmount calldata srInput, TokenAmount calldata jrInput)
        private
        view
        returns (MintQuote memory quote)
    {
        PerpBalancer.ReserveData memory srRd;
        PerpBalancer.ReserveData memory jrRd;
        SystemState memory preState;
        (preState, srRd, jrRd) = systemReserveState();
        quote.preState = preState;
        quote.srValue = _trancheValue(srInput);
        quote.jrValue = _trancheValue(jrInput);
        bool genesis;
        (quote.srGrossShares, quote.jrGrossShares, genesis) = _math.trancheMintShares(
            srInput.amount,
            jrInput.amount,
            quote.srValue,
            quote.jrValue,
            preState.perpSr.totalSupply,
            preState.perpJr.totalSupply,
            preState.perpSr.reserveValue,
            preState.perpJr.reserveValue
        );
        uint256 srVm = srInput.amount == 0 ? WAD : IPerpTokenTrancheData(srInput.token).data().volatilityMultiplier;
        uint256 jrVm = jrInput.amount == 0 ? WAD : IPerpTokenTrancheData(jrInput.token).data().volatilityMultiplier;
        quote.postState = _postTrancheMint(
            preState, srRd, jrRd, quote.srValue, quote.jrValue, srVm, jrVm, quote.srGrossShares, quote.jrGrossShares
        );
        if (!genesis) {
            // TARGET-CONFIRMED: mint2_latest_pair (DIFF_HARNESS.md triage).
            SystemState memory feePostState = _postTrancheMint(
                preState,
                srRd,
                jrRd,
                _trancheReserveValueDelta(perpSr, srRd, srInput),
                _trancheReserveValueDelta(perpJr, jrRd, jrInput),
                srVm,
                jrVm,
                quote.srGrossShares,
                quote.jrGrossShares
            );
            (quote.srFeePerc, quote.jrFeePerc) =
                _computeFeePercs(preState, feePostState, false, srInput.amount != 0, jrInput.amount != 0);
        }
    }

    function _quoteRedeem2(uint256 srInput, uint256 jrInput)
        private
        view
        returns (PerpMath.BasketRedemptionQuote memory quote)
    {
        PerpBalancer.ReserveData memory srRd;
        PerpBalancer.ReserveData memory jrRd;
        SystemState memory preState;
        (preState, srRd, jrRd) = systemReserveState();
        return _math.quoteBasketRedemption(feePolicy, srRd, jrRd, srInput, jrInput, _redemptionState(preState));
    }

    function _redemptionState(SystemState memory state) private view returns (PerpMath.RedemptionState memory) {
        return PerpMath.RedemptionState(
            state.perpSr.totalSupply,
            state.perpJr.totalSupply,
            state.perpSr.reserveValue,
            state.perpJr.reserveValue,
            state.perpJr.vm,
            targetSystemRatio,
            targetPerpJrVM
        );
    }

    function _calculateMintAmounts(MintQuote memory quote, uint256 minSr, uint256 minJr)
        private
        pure
        returns (uint256 srNet, uint256 jrNet)
    {
        srNet = quote.srGrossShares;
        jrNet = quote.jrGrossShares;
        if (srNet != 0) srNet -= Math.mulDiv(srNet, quote.srFeePerc.totalFeePerc, WAD);
        if (jrNet != 0) jrNet -= Math.mulDiv(jrNet, quote.jrFeePerc.totalFeePerc, WAD);
        if (srNet < minSr || jrNet < minJr) revert SlippageExceededLimit();
    }

    function _requireUserOperation(uint256 first, uint256 second) private view {
        if (userOpsPaused) revert UserOpsPaused();
        if (first == 0 && second == 0) revert UnexpectedAmount();
    }

    function _deliverMint(address perp, uint256 grossShares, uint256 netShares, FeePerc memory fee) private {
        IPerpToken(perp).mintTo(msg.sender, netShares);
        IPerpToken(perp).mintTo(address(this), grossShares - netShares);
        _recordFee(perp, grossShares, fee);
    }

    function _perpState(address perp, PerpBalancer.ReserveData memory rd)
        private
        view
        returns (PerpState memory state)
    {
        state.totalSupply = IPerpToken(perp).totalSupply();
        (state.reserveValue, state.vm) = _math.reserveState(rd);
    }

    function _postTrancheMint(
        SystemState memory pre,
        PerpBalancer.ReserveData memory srRd,
        PerpBalancer.ReserveData memory jrRd,
        uint256 srValue,
        uint256 jrValue,
        uint256 srVm,
        uint256 jrVm,
        uint256 srShares,
        uint256 jrShares
    ) private view returns (SystemState memory post) {
        post.perpSr = _stateAfterDeposit(pre.perpSr, srRd, srValue, srVm, srShares);
        post.perpJr = _stateAfterDeposit(pre.perpJr, jrRd, jrValue, jrVm, jrShares);
    }

    function _stateAfterDeposit(
        PerpState memory pre,
        PerpBalancer.ReserveData memory rd,
        uint256 value,
        uint256 vm,
        uint256 shares
    ) private view returns (PerpState memory post) {
        (post.totalSupply, post.reserveValue, post.vm) =
            _math.stateAfterDeposit(pre.totalSupply, pre.reserveValue, rd, value, vm, shares);
    }

    function _checkValueCap(SystemState memory pre, SystemState memory post, uint256 srInput, uint256 jrInput)
        private
        view
    {
        _math.checkValueCap(
            pre.perpSr.reserveValue,
            pre.perpJr.reserveValue,
            post.perpSr.reserveValue,
            post.perpJr.reserveValue,
            valueCap,
            srInput,
            jrInput,
            targetSystemRatio
        );
    }

    function _trancheValue(TokenAmount calldata input) private view returns (uint256) {
        if (input.amount == 0) return 0;
        IPerpTokenTrancheData.Data memory data = IPerpTokenTrancheData(input.token).data();
        return Math.mulDiv(input.amount, data.trancheClaim, data.trancheSupply);
    }

    function _trancheReserveValueDelta(address perp, PerpBalancer.ReserveData memory rd, TokenAmount calldata input)
        private
        view
        returns (uint256)
    {
        if (input.amount == 0) return 0;
        for (uint256 i; i < rd.trancheData.length; ++i) {
            PerpBalancer.ReserveTrancheData memory item = rd.trancheData[i];
            if (item.data.tranche == input.token) {
                uint256 postValue =
                    Math.mulDiv(item.balance + input.amount, item.data.trancheClaim, item.data.trancheSupply);
                return postValue - item.value;
            }
        }

        IPerpTokenTrancheData.Data memory data = IPerpTokenTrancheData(input.token).data();
        uint256 balance = IERC20(input.token).balanceOf(perp);
        return Math.mulDiv(balance + input.amount, data.trancheClaim, data.trancheSupply);
    }
}

interface IPerpTokenTrancheData {
    struct Data {
        uint256 trancheSupply;
        uint256 trancheClaim;
        uint256 totalClaim;
        uint256 volatilityMultiplier;
        uint256 underlyingOpenPrice;
        bool isMature;
        uint64 secondsToMaturity;
        uint64 trancheRatio;
        uint64 valueRatio;
        bytes32 bondID;
        bool isSenior;
        address tranche;
        address counterpart;
        address manager;
    }

    function data() external view returns (Data memory);
}
