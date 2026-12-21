// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {ERC20Upgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC20/ERC20Upgradeable.sol";
import {ReentrancyGuardUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/ReentrancyGuardUpgradeable.sol";
import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import {PausableUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IUsdVault} from "../interfaces/IUsdVault.sol";

interface IUsdVaultPriceOracle {
    function getValidPrice() external view returns (uint256);

    function cachePrice() external;

    function resetCache() external;
}

interface IUsdVaultController {
    struct FeePerc {
        uint256 totalFeePerc;
        uint256 protocolFeePerc;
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

    function systemReserveState() external view returns (SystemState memory state);

    function systemDeviations() external view returns (uint256 subDR, uint256 vmDR);

    function underlyingOracle() external view returns (address);

    function underlying() external view returns (address);

    function perpSr() external view returns (address);

    function targetSystemRatio() external view returns (uint256);

    function flashMint2(
        uint256 underlyingAmtIntoPerpSr,
        uint256 underlyingAmtIntoPerpJr,
        uint256 minPerpSrAmtOut,
        uint256 minPerpJrAmtOut
    )
        external
        returns (uint256 perpSrAmt, uint256 perpJrAmt, FeePerc memory perpSrFeePerc, FeePerc memory perpJrFeePerc);

    function flashRedeem2(uint256 perpSrAmtRedeemed, uint256 perpJrAmtRedeemed, uint256 minUnderlyingAmtOut)
        external
        returns (uint256 underlyingAmt, FeePerc memory perpSrFeePerc, FeePerc memory perpJrFeePerc);
}

interface IUsdVaultDexStrategy {
    function isHealthy() external view returns (bool);

    function referencePrice(address sellToken, address buyToken) external view returns (uint256);

    function maxFillable(address sellToken, address buyToken, uint256 maxSellAmt, uint256 minBuyAmt)
        external
        view
        returns (uint256 sellAmt, uint256 buyAmt);

    function trade(address sellToken, address buyToken, uint256 sellAmt) external returns (uint256 buyAmt);
}

/// @notice Clean-room implementation of the evidence-backed USD Vault core paths.
/// @dev Phase 5B preserves the target-observed split between authorized inventory swaps and the direct DEX fallback.
contract UsdVault is
    Initializable,
    ERC20Upgradeable,
    ReentrancyGuardUpgradeable,
    OwnableUpgradeable,
    PausableUpgradeable,
    IUsdVault
{
    using SafeERC20 for IERC20;

    error InvalidParamDefn();
    error InvalidPerc();
    error InvalidRange();
    error NoOp();
    error OpUnavailable(string reason);
    error SlippageTooHigh();
    error UnauthorizedCall();
    error UnrecognizedAsset();
    error VaultInitialized();

    event SwapperUpdated(address indexed account, bool authorized);

    uint256 public constant override ONE = 1e18;
    uint256 private constant WAD = ONE;
    uint256 private constant USD_UNIT = 1e6;
    uint256 private constant UNDERLYING_UNIT = 1e8;
    uint256 private constant INVENTORY_QUOTE_MARGIN_PERC = 1e16;
    uint256 private constant MIN_BUY_BPS = 9_985;
    uint256 private constant BPS = 10_000;
    uint32 private constant DEFAULT_REBALANCE_FREQ_SEC = 28_800;
    uint32 private constant DEFAULT_REBALANCE_OFFSET_SEC = 21_600;
    uint64 private constant DEFAULT_MAX_DEPLOYMENT_VELOCITY_PERC = 330_000_000_000_000_000;
    uint96 private constant DEFAULT_TARGET_DR = 1_027_500_000_000_000_000;
    uint96 private constant DEFAULT_EQ_DR_LOWER = 1_022_000_000_000_000_000;
    uint96 private constant DEFAULT_EQ_DR_UPPER = 1_033_000_000_000_000_000;
    uint128 private constant DEFAULT_MIN_OP_USD_VAL = 50e18;
    uint32 private constant DEFAULT_ACTIVE_REBALANCE_DELAY_SEC = 3_600;
    uint64 private constant DEFAULT_MAX_USD_DEVIATION_PERC = 5_000_000_000_000_000;
    uint64 private constant DEFAULT_MAX_UNDERLYING_DEVIATION_PERC = 50_000_000_000_000_000;
    uint64 private constant DEFAULT_MAX_FLASH_MINT_FEE_PERC = 5_000_000_000_000_000;
    uint64 private constant DEFAULT_MAX_FLASH_REDEEM_FEE_PERC = 5_000_000_000_000_000;
    uint32 private constant TARGET_DEFAULT_REBALANCE_FREQ_SEC = 86_400;
    uint32 private constant TARGET_DEFAULT_REBALANCE_OFFSET_SEC = 0;
    uint96 private constant TARGET_DEFAULT_TARGET_DR = 1e18;
    uint96 private constant TARGET_DEFAULT_EQ_DR_LOWER = 1e18;
    uint96 private constant TARGET_DEFAULT_EQ_DR_UPPER = 1e18;
    uint128 private constant TARGET_DEFAULT_MIN_OP_USD_VAL = 0;
    uint32 private constant TARGET_DEFAULT_ACTIVE_REBALANCE_DELAY_SEC = 0;
    uint64 private constant TARGET_DEFAULT_MAX_UNDERLYING_DEVIATION_PERC = 25_000_000_000_000_000;
    uint64 private constant TARGET_DEFAULT_MAX_FLASH_FEE_PERC = 1_000_000_000_000_000;
    int64 private constant TARGET_DEFAULT_ORACLE_DEVIATION_PERC = 1_500_000_000_000_000;
    uint256 public constant override MINIMUM_LIQUIDITY = 1e16;

    IERC20 internal _usdToken;
    IERC20 internal _perpSrToken;
    IERC20 internal _underlyingToken;
    address internal _perpController;
    uint128 internal _sessionBudgetUsdVal;
    uint64 internal _sessionOpenedAtSec;
    bool internal _sessionIsMintingPerp;
    uint32 internal _rebalanceFreqSec;
    uint32 internal _rebalanceOffsetSec;
    uint64 internal _maxDeploymentVelocityPerc;
    uint96 internal _targetDR;
    uint128 internal _minOpUsdVal;
    uint96 internal _eqDRLower;
    uint32 internal _activeRebalanceDelaySec;
    uint96 internal _eqDRUpper;
    address internal _dexStrategy;
    address internal _usdOracle;
    mapping(address => bool) internal _isSwapper;
    uint64 internal _maxUsdDeviationPerc;
    uint64 internal _maxUnderlyingDeviationPerc;
    uint64 internal _maxFlashMintFeePerc;
    uint64 internal _maxFlashRedeemFeePerc;
    address private _keeper;
    int64 internal _oracleDeviationPerc;

    struct RebalancePlan {
        uint256 maxRebalanceUnderlying;
        uint256 underlyingPrice;
        uint256 rebalanceUsdVal;
        bool isMintingPerp;
        uint256 currentDR;
        bool sessionActive;
        uint256 sessionBudgetUsdVal;
        uint256 sessionOpenedAtSec;
        uint256 perpSrTotalSupply;
        uint256 perpSrReserveValue;
    }

    struct ExecutionContext {
        RebalancePlan plan;
        uint256 referencePrice;
        address underlyingOracle;
    }

    modifier onlyKeeper() {
        if (msg.sender != _keeper) revert UnauthorizedCall();
        _;
    }

    constructor() {
        _disableInitializers();
    }

    /// @notice Target-compatible USD Vault initializer.
    function init(
        string calldata name_,
        string calldata symbol_,
        address usdToken_,
        address perpController_,
        address dexStrategy_
    ) external initializer {
        _initializeUpgradeableBase(name_, symbol_);
        address underlyingToken_ = IUsdVaultController(perpController_).underlying();
        address perpSrToken_ = IUsdVaultController(perpController_).perpSr();
        _setCoreDependencies(usdToken_, perpSrToken_, underlyingToken_, perpController_);
        _applyLocalDefaults();
        _applyTargetDefaults();
        _keeper = msg.sender;
        IERC20(underlyingToken_).forceApprove(perpController_, type(uint256).max);
        IERC20(perpSrToken_).forceApprove(perpController_, type(uint256).max);
        _setDexStrategy(dexStrategy_);
    }

    /// @notice Initializes the local proxy-compatible vault module.
    /// @dev LOCAL-CLEANROOM scaffolding, not a target-confirmed initializer ABI.
    function initLocal(
        string calldata name_,
        string calldata symbol_,
        address usdToken_,
        address perpSrToken_,
        address underlyingToken_,
        address perpController_
    ) external initializer {
        _initializeCore(name_, symbol_, usdToken_, perpSrToken_, underlyingToken_, perpController_);
        _keeper = msg.sender;
    }

    /// @notice Initializes a fresh local deployment with the phase-5B execution dependencies.
    /// @dev LOCAL-CLEANROOM deployment scaffolding. The target initializer ABI has not been copied.
    function initExecution(
        string calldata name_,
        string calldata symbol_,
        address usdToken_,
        address perpSrToken_,
        address underlyingToken_,
        address perpController_,
        address dexStrategy_,
        address usdOracle_,
        address swapper_
    ) external initializer {
        if (dexStrategy_ == address(0) || usdOracle_ == address(0) || swapper_ == address(0)) {
            revert InvalidParamDefn();
        }
        _initializeCore(name_, symbol_, usdToken_, perpSrToken_, underlyingToken_, perpController_);
        _keeper = msg.sender;
        _dexStrategy = dexStrategy_;
        _usdOracle = usdOracle_;
        _isSwapper[swapper_] = true;
    }

    function _initializeCore(
        string calldata name_,
        string calldata symbol_,
        address usdToken_,
        address perpSrToken_,
        address underlyingToken_,
        address perpController_
    ) private {
        if (
            usdToken_ == address(0) || perpSrToken_ == address(0) || underlyingToken_ == address(0)
                || perpController_ == address(0)
        ) revert InvalidParamDefn();
        _initializeUpgradeableBase(name_, symbol_);
        _setCoreDependencies(usdToken_, perpSrToken_, underlyingToken_, perpController_);
        _applyLocalDefaults();
    }

    function _initializeUpgradeableBase(string calldata name_, string calldata symbol_) private {
        __ERC20_init(name_, symbol_);
        __ReentrancyGuard_init();
        __Ownable_init(msg.sender);
        __Pausable_init();
    }

    function _setCoreDependencies(
        address usdToken_,
        address perpSrToken_,
        address underlyingToken_,
        address perpController_
    ) private {
        if (IERC20Metadata(usdToken_).decimals() != 6 || IERC20Metadata(underlyingToken_).decimals() != 8) {
            revert InvalidParamDefn();
        }
        _usdToken = IERC20(usdToken_);
        _perpSrToken = IERC20(perpSrToken_);
        _underlyingToken = IERC20(underlyingToken_);
        _perpController = perpController_;
    }

    function _applyLocalDefaults() private {
        _rebalanceFreqSec = DEFAULT_REBALANCE_FREQ_SEC;
        _rebalanceOffsetSec = DEFAULT_REBALANCE_OFFSET_SEC;
        _maxDeploymentVelocityPerc = DEFAULT_MAX_DEPLOYMENT_VELOCITY_PERC;
        _targetDR = DEFAULT_TARGET_DR;
        _minOpUsdVal = DEFAULT_MIN_OP_USD_VAL;
        _eqDRLower = DEFAULT_EQ_DR_LOWER;
        _eqDRUpper = DEFAULT_EQ_DR_UPPER;
        _activeRebalanceDelaySec = DEFAULT_ACTIVE_REBALANCE_DELAY_SEC;
        _maxUsdDeviationPerc = DEFAULT_MAX_USD_DEVIATION_PERC;
        _maxUnderlyingDeviationPerc = DEFAULT_MAX_UNDERLYING_DEVIATION_PERC;
        _maxFlashMintFeePerc = DEFAULT_MAX_FLASH_MINT_FEE_PERC;
        _maxFlashRedeemFeePerc = DEFAULT_MAX_FLASH_REDEEM_FEE_PERC;
    }

    function _applyTargetDefaults() private {
        _rebalanceFreqSec = TARGET_DEFAULT_REBALANCE_FREQ_SEC;
        _rebalanceOffsetSec = TARGET_DEFAULT_REBALANCE_OFFSET_SEC;
        _targetDR = TARGET_DEFAULT_TARGET_DR;
        _minOpUsdVal = TARGET_DEFAULT_MIN_OP_USD_VAL;
        _eqDRLower = TARGET_DEFAULT_EQ_DR_LOWER;
        _activeRebalanceDelaySec = TARGET_DEFAULT_ACTIVE_REBALANCE_DELAY_SEC;
        _eqDRUpper = TARGET_DEFAULT_EQ_DR_UPPER;
        _maxUnderlyingDeviationPerc = TARGET_DEFAULT_MAX_UNDERLYING_DEVIATION_PERC;
        _maxFlashMintFeePerc = TARGET_DEFAULT_MAX_FLASH_FEE_PERC;
        _maxFlashRedeemFeePerc = TARGET_DEFAULT_MAX_FLASH_FEE_PERC;
        _oracleDeviationPerc = TARGET_DEFAULT_ORACLE_DEVIATION_PERC;
    }

    function usdBalance() public view returns (uint256) {
        return _usdToken.balanceOf(address(this));
    }

    function perpSrBalance() public view returns (uint256) {
        return _perpSrToken.balanceOf(address(this));
    }

    function underlyingBalance() public view returns (uint256) {
        return _underlyingToken.balanceOf(address(this));
    }

    function usd() external view returns (address) {
        return address(_usdToken);
    }

    function underlying() external view returns (address) {
        return address(_underlyingToken);
    }

    function perpSr() external view returns (address) {
        return address(_perpSrToken);
    }

    function usdUnitAmt() external view returns (uint96) {
        return uint96(USD_UNIT);
    }

    function underlyingUnitAmt() external view returns (uint96) {
        return uint96(UNDERLYING_UNIT);
    }

    function perpController() external view returns (address) {
        return _perpController;
    }

    function sessionBudgetUsdVal() external view returns (uint128) {
        return _sessionBudgetUsdVal;
    }

    function sessionOpenedAtSec() external view returns (uint64) {
        return _sessionOpenedAtSec;
    }

    function sessionIsMintingPerp() external view returns (bool) {
        return _sessionIsMintingPerp;
    }

    function rebalanceFreqSec() external view returns (uint32) {
        return _rebalanceFreqSec;
    }

    function rebalanceOffsetSec() external view returns (uint32) {
        return _rebalanceOffsetSec;
    }

    function maxDeploymentVelocityPerc() external view returns (uint64) {
        return _maxDeploymentVelocityPerc;
    }

    function targetDR() external view returns (uint96) {
        return _targetDR;
    }

    function eqDRRange() external view returns (uint96 lower, uint96 upper) {
        return (_eqDRLower, _eqDRUpper);
    }

    function minOpUsdVal() external view returns (uint128) {
        return _minOpUsdVal;
    }

    function activeRebalanceDelaySec() external view returns (uint32) {
        return _activeRebalanceDelaySec;
    }

    function dexStrategy() external view returns (address) {
        return _dexStrategy;
    }

    function usdOracle() external view returns (address) {
        return _usdOracle;
    }

    function isSwapper(address account) external view returns (bool) {
        return _isSwapper[account];
    }

    function keeper() external view returns (address) {
        return _keeper;
    }

    function oracleDeviationPerc() external view returns (int64) {
        return _oracleDeviationPerc;
    }

    /// @notice BNB-DESIGN safety control for rotating or revoking inventory actors.
    function updateSwapper(address account, bool authorized) external virtual onlyOwner {
        if (account == address(0)) revert InvalidParamDefn();
        _isSwapper[account] = authorized;
        emit SwapperUpdated(account, authorized);
    }

    function updateKeeper(address keeper_) external onlyOwner {
        _keeper = keeper_;
    }

    function updateDexStrategy(address dexStrategy_) external onlyOwner {
        _setDexStrategy(dexStrategy_);
    }

    function _setDexStrategy(address dexStrategy_) private {
        if (!IUsdVaultDexStrategy(dexStrategy_).isHealthy()) revert OpUnavailable("strategy");
        address previous = _dexStrategy;
        if (previous != address(0)) {
            _usdToken.forceApprove(previous, 0);
            _underlyingToken.forceApprove(previous, 0);
        }
        _dexStrategy = dexStrategy_;
        _usdToken.forceApprove(dexStrategy_, type(uint256).max);
        _underlyingToken.forceApprove(dexStrategy_, type(uint256).max);
    }

    function updateHealthCheckParams(address usdOracle_, uint64 maxUsdDeviation, uint64 maxUnderlyingDeviation)
        external
        onlyOwner
    {
        if (maxUsdDeviation > WAD || maxUnderlyingDeviation > WAD) revert InvalidPerc();
        if (usdOracle_ != address(0)) IUsdVaultPriceOracle(usdOracle_).getValidPrice();
        _usdOracle = usdOracle_;
        _maxUsdDeviationPerc = maxUsdDeviation;
        _maxUnderlyingDeviationPerc = maxUnderlyingDeviation;
    }

    function updateOpLimits(uint128 minOpUsdVal_, uint64 maxFlashMintFee, uint64 maxFlashRedeemFee) external onlyOwner {
        if (maxFlashMintFee >= WAD || maxFlashRedeemFee >= WAD) revert InvalidPerc();
        _minOpUsdVal = minOpUsdVal_;
        _maxFlashMintFeePerc = maxFlashMintFee;
        _maxFlashRedeemFeePerc = maxFlashRedeemFee;
    }

    function updateSessionParams(uint32 freqSec, uint32 offsetSec, uint32 activeDelaySec, uint64 velocity)
        external
        virtual
        onlyOwner
    {
        if (freqSec == 0 || offsetSec >= freqSec) revert InvalidParamDefn();
        if (velocity > WAD) revert InvalidPerc();
        _rebalanceFreqSec = freqSec;
        _rebalanceOffsetSec = offsetSec;
        _activeRebalanceDelaySec = activeDelaySec;
        _maxDeploymentVelocityPerc = velocity;
    }

    function updateTargetDR(uint96 targetDR_, IUsdVault.Range calldata range) external virtual onlyOwner {
        if (range.lower > targetDR_ || targetDR_ > range.upper) revert InvalidRange();
        _targetDR = targetDR_;
        _eqDRLower = range.lower;
        _eqDRUpper = range.upper;
    }

    function updateOracleDeviationPerc(int64 perc) external onlyOwner {
        if (perc <= -int64(int256(WAD)) || perc >= int64(int256(WAD))) revert InvalidPerc();
        _oracleDeviationPerc = perc;
    }

    function pause() external onlyKeeper {
        _pause();
    }

    function unpause() external onlyKeeper {
        _unpause();
    }

    function burn(uint256 amount) external {
        _burn(msg.sender, amount);
    }

    function burnFrom(address account, uint256 amount) external {
        _spendAllowance(account, msg.sender, amount);
        _burn(account, amount);
    }

    function maxUsdDeviationPerc() external view returns (uint64) {
        return _maxUsdDeviationPerc;
    }

    function maxUnderlyingDeviationPerc() external view returns (uint64) {
        return _maxUnderlyingDeviationPerc;
    }

    function maxFlashMintFeePerc() external view returns (uint64) {
        return _maxFlashMintFeePerc;
    }

    function maxFlashRedeemFeePerc() external view returns (uint64) {
        return _maxFlashRedeemFeePerc;
    }

    function sessionCapacity()
        external
        view
        returns (bool active, bool sessionIsMintingPerp_, uint256 sessionBudgetUsdVal_, uint256 sessionOpenedAtSec_)
    {
        return _sessionCapacity();
    }

    function _sessionCapacity()
        internal
        view
        virtual
        returns (bool active, bool sessionIsMintingPerp_, uint256 sessionBudgetUsdVal_, uint256 sessionOpenedAtSec_)
    {
        sessionOpenedAtSec_ = ((block.timestamp - _rebalanceOffsetSec) / _rebalanceFreqSec) * _rebalanceFreqSec
            + _rebalanceOffsetSec;
        active = sessionOpenedAtSec_ == _sessionOpenedAtSec;
        if (active) {
            return (true, _sessionIsMintingPerp, _sessionBudgetUsdVal, _sessionOpenedAtSec);
        }

        // An inactive preview keeps the last persisted direction. The current
        // required direction belongs to rebalanceCapacity(); it is committed
        // here only after a successful rebalance execution.
        sessionIsMintingPerp_ = _sessionIsMintingPerp;
        sessionBudgetUsdVal_ = Math.mulDiv(getTVL(), _maxDeploymentVelocityPerc, WAD);
    }

    function rebalanceCapacity()
        public
        view
        virtual
        returns (
            uint256 maxRebalanceUnderlying,
            uint256 underlyingPrice,
            bool isMintingPerp,
            uint256 currentDR,
            IUsdVault.SystemState memory state
        )
    {
        IUsdVaultController.SystemState memory controllerState =
            IUsdVaultController(_perpController).systemReserveState();
        state.perpSr = IUsdVault.ReserveState({
            totalSupply: controllerState.perpSr.totalSupply,
            reserveValue: controllerState.perpSr.reserveValue,
            vm: controllerState.perpSr.vm
        });
        state.perpJr = IUsdVault.ReserveState({
            totalSupply: controllerState.perpJr.totalSupply,
            reserveValue: controllerState.perpJr.reserveValue,
            vm: controllerState.perpJr.vm
        });
        underlyingPrice = IUsdVaultPriceOracle(IUsdVaultController(_perpController).underlyingOracle()).getValidPrice();
        (currentDR,) = IUsdVaultController(_perpController).systemDeviations();
        isMintingPerp = currentDR > _targetDR;

        if (currentDR >= _eqDRLower && currentDR <= _eqDRUpper) {
            return (0, underlyingPrice, isMintingPerp, currentDR, state);
        }

        uint256 targetSystemRatio_ = IUsdVaultController(_perpController).targetSystemRatio();
        if (targetSystemRatio_ == 0 || _targetDR == 0) return (0, underlyingPrice, isMintingPerp, currentDR, state);
        uint256 denominator = targetSystemRatio_ * uint256(_targetDR);
        uint256 targetSrReserve;

        if (isMintingPerp) {
            targetSrReserve = Math.mulDiv(state.perpJr.reserveValue, WAD * WAD, denominator);
            uint256 systemCapacity =
                targetSrReserve > state.perpSr.reserveValue ? targetSrReserve - state.perpSr.reserveValue : 0;
            uint256 usdValue = usdBalance() * (WAD / USD_UNIT);
            uint256 assetCapacity = underlyingPrice == 0 ? 0 : Math.mulDiv(usdValue, UNDERLYING_UNIT, underlyingPrice);
            maxRebalanceUnderlying = Math.min(systemCapacity, assetCapacity);
        } else {
            targetSrReserve = Math.mulDiv(state.perpJr.reserveValue, WAD * WAD, denominator, Math.Rounding.Ceil);
            uint256 systemCapacity =
                state.perpSr.reserveValue > targetSrReserve ? state.perpSr.reserveValue - targetSrReserve : 0;
            uint256 assetCapacity = state.perpSr.totalSupply == 0
                ? 0
                : Math.mulDiv(perpSrBalance(), state.perpSr.reserveValue, state.perpSr.totalSupply);
            maxRebalanceUnderlying = Math.min(systemCapacity, assetCapacity);
        }
    }

    /// @dev Builds and validates the bounded plan used by both inventory and direct execution.
    ///      The returned plan is committed only after all asset movement succeeds.
    function _validatedRebalancePlan() internal view returns (RebalancePlan memory plan) {
        IUsdVault.SystemState memory state;
        (plan.maxRebalanceUnderlying, plan.underlyingPrice, plan.isMintingPerp, plan.currentDR, state) =
            rebalanceCapacity();
        plan.perpSrTotalSupply = state.perpSr.totalSupply;
        plan.perpSrReserveValue = state.perpSr.reserveValue;
        if (plan.maxRebalanceUnderlying == 0) revert NoOp();

        bool sessionDirection;
        (plan.sessionActive, sessionDirection, plan.sessionBudgetUsdVal, plan.sessionOpenedAtSec) = _sessionCapacity();
        if (plan.sessionActive && sessionDirection != plan.isMintingPerp) revert OpUnavailable("direction");

        uint256 sessionCapacityUnderlying = plan.underlyingPrice == 0
            ? 0
            : Math.mulDiv(plan.sessionBudgetUsdVal, UNDERLYING_UNIT, plan.underlyingPrice);
        plan.maxRebalanceUnderlying = Math.min(plan.maxRebalanceUnderlying, sessionCapacityUnderlying);
        if (plan.maxRebalanceUnderlying == 0) revert OpUnavailable("no capacity");
        plan.rebalanceUsdVal = Math.mulDiv(plan.maxRebalanceUnderlying, plan.underlyingPrice, UNDERLYING_UNIT);
        if (plan.rebalanceUsdVal < _minOpUsdVal) revert OpUnavailable("min size");
    }

    /// @dev Called only after rebalance asset execution has succeeded atomically.
    function _commitRebalanceSession(RebalancePlan memory plan, uint256 consumedUsdVal) internal {
        if (consumedUsdVal > plan.sessionBudgetUsdVal) revert OpUnavailable("capacity");
        _setSessionState(
            plan.isMintingPerp, uint128(plan.sessionBudgetUsdVal - consumedUsdVal), uint64(plan.sessionOpenedAtSec)
        );
    }

    /// @notice Permissionless direct-DEX fallback after the active-session delay.
    function rebalance() external virtual nonReentrant whenNotPaused {
        _executeDirectRebalance(true);
    }

    /// @notice Permissionless maintenance entry used by external automation.
    /// @dev Settling already-owned BTC does not change the Perp position or consume a rebalance budget.
    ///      Preserve the DEX and independent oracle checks even when new Perp trades are unavailable.
    function upkeep() external virtual nonReentrant whenNotPaused {
        ExecutionContext memory context = _loadPriceContext(true);

        uint256 maxUnderlyingSell = _underlyingToken.balanceOf(address(this));
        if (maxUnderlyingSell == 0) revert NoOp();
        uint256 minUsdBuy =
            Math.mulDiv(maxUnderlyingSell, context.referencePrice * MIN_BUY_BPS, 1e20 * BPS, Math.Rounding.Ceil);
        (uint256 underlyingSell,) = IUsdVaultDexStrategy(_dexStrategy)
            .maxFillable(address(_underlyingToken), address(_usdToken), maxUnderlyingSell, minUsdBuy);
        if (underlyingSell == 0) revert NoOp();

        _underlyingToken.forceApprove(_dexStrategy, underlyingSell);
        uint256 usdBought =
            IUsdVaultDexStrategy(_dexStrategy).trade(address(_underlyingToken), address(_usdToken), underlyingSell);
        if (usdBought < _proportionalMinBuy(minUsdBuy, underlyingSell, maxUnderlyingSell)) {
            revert SlippageTooHigh();
        }
    }

    /// @notice Authorized inventory callback; external market settlement remains outside this Vault.
    function swap(address tokenIn, address tokenOut, uint256 tokenInAmt, uint256 tokenOutAmt)
        external
        virtual
        nonReentrant
        whenNotPaused
    {
        if (!_isSwapper[msg.sender]) revert UnauthorizedCall();

        bool isMintingPerp = tokenIn == address(_underlyingToken) && tokenOut == address(_usdToken);
        bool isRedeemingPerp = tokenIn == address(_usdToken) && tokenOut == address(_underlyingToken);
        if (!isMintingPerp && !isRedeemingPerp) revert InvalidParamDefn();

        ExecutionContext memory context = _loadExecutionContext(false);
        if (context.plan.isMintingPerp != isMintingPerp) revert OpUnavailable("direction");
        if (isMintingPerp) {
            _executeInventoryMint(context, tokenInAmt, tokenOutAmt);
        } else {
            _executeInventoryRedeem(context, tokenInAmt, tokenOutAmt);
        }
    }

    function isAcceptable(IUsdVault.SwapParams calldata swapParams) external view virtual override returns (bool) {
        bool isMintingPerp =
            swapParams.tokenIn == address(_underlyingToken) && swapParams.tokenOut == address(_usdToken);
        bool isRedeemingPerp =
            swapParams.tokenIn == address(_usdToken) && swapParams.tokenOut == address(_underlyingToken);
        if (!isMintingPerp && !isRedeemingPerp) revert UnrecognizedAsset();
        if (swapParams.tokenInAmt == 0) return false;
        if (swapParams.tokenOutAmt == 0) return true;

        address oracle = IUsdVaultController(_perpController).underlyingOracle();
        uint256 price = IUsdVaultPriceOracle(oracle).getValidPrice();
        if (price == 0) return false;

        if (isMintingPerp) {
            uint256 mintOracleUsdValue = Math.mulDiv(swapParams.tokenInAmt, price, UNDERLYING_UNIT);
            uint256 rawUsdValue = mintOracleUsdValue / (WAD / USD_UNIT);
            uint256 maxUsdOut = Math.mulDiv(rawUsdValue, WAD + INVENTORY_QUOTE_MARGIN_PERC, WAD);
            return swapParams.tokenOutAmt <= maxUsdOut;
        }

        uint256 redeemOracleUsdValue = Math.mulDiv(swapParams.tokenOutAmt, price, UNDERLYING_UNIT);
        uint256 minUsdValue = Math.mulDiv(redeemOracleUsdValue, WAD - INVENTORY_QUOTE_MARGIN_PERC, WAD);
        uint256 minUsdIn = minUsdValue / (WAD / USD_UNIT);
        return swapParams.tokenInAmt >= minUsdIn;
    }

    function maxAcceptableTerms()
        external
        view
        virtual
        returns (IUsdVault.SwapTerms memory underlyingIn, IUsdVault.SwapTerms memory usdIn)
    {
        underlyingIn.tokenIn = address(_underlyingToken);
        underlyingIn.tokenOut = address(_usdToken);
        usdIn.tokenIn = address(_usdToken);
        usdIn.tokenOut = address(_underlyingToken);

        uint256 maxRebalanceUnderlying;
        uint256 underlyingPrice;
        bool isMintingPerp;
        (maxRebalanceUnderlying, underlyingPrice, isMintingPerp,,) = rebalanceCapacity();
        if (maxRebalanceUnderlying == 0 || underlyingPrice == 0) return (underlyingIn, usdIn);

        (bool active, bool sessionDirection, uint256 previewSessionBudgetUsdVal,) = _sessionCapacity();
        if (active && sessionDirection != isMintingPerp) return (underlyingIn, usdIn);
        uint256 sessionCapacityUnderlying = Math.mulDiv(previewSessionBudgetUsdVal, UNDERLYING_UNIT, underlyingPrice);
        maxRebalanceUnderlying = Math.min(maxRebalanceUnderlying, sessionCapacityUnderlying);
        if (maxRebalanceUnderlying == 0) return (underlyingIn, usdIn);

        uint256 rebalanceUsdVal = Math.mulDiv(maxRebalanceUnderlying, underlyingPrice, UNDERLYING_UNIT);
        if (rebalanceUsdVal < _minOpUsdVal) return (underlyingIn, usdIn);
        int256 deviation = int256(_oracleDeviationPerc);

        if (isMintingPerp) {
            uint256 upperFactor = uint256(int256(WAD) + deviation);
            underlyingIn.minTokenInAmt = maxRebalanceUnderlying;
            underlyingIn.maxTokenOutAmt = Math.mulDiv(rebalanceUsdVal, upperFactor, WAD) / (WAD / USD_UNIT);
        } else {
            uint256 netUnderlying = Math.mulDiv(maxRebalanceUnderlying, WAD - _maxFlashRedeemFeePerc, WAD);
            uint256 lowerFactor = uint256(int256(WAD) - deviation);
            uint256 minUsdVal = Math.mulDiv(netUnderlying, underlyingPrice, UNDERLYING_UNIT);
            minUsdVal = Math.mulDiv(minUsdVal, lowerFactor, WAD);
            usdIn.minTokenInAmt = minUsdVal / (WAD / USD_UNIT);
            usdIn.maxTokenOutAmt = netUnderlying;
        }
    }

    /// @dev Base can settle through a synchronous callback without changing
    /// the funding order for previously deployed inventory integrations.
    function _collectMintInventory(uint256 underlyingIn, uint256) internal virtual {
        _underlyingToken.safeTransferFrom(msg.sender, address(this), underlyingIn);
    }

    function _payMintInventory(uint256 usdOut) internal virtual {
        _usdToken.safeTransfer(msg.sender, usdOut);
    }

    function _executeInventoryMint(ExecutionContext memory context, uint256 underlyingIn, uint256 usdOut) private {
        if (underlyingIn == 0 || underlyingIn > context.plan.maxRebalanceUnderlying) {
            revert OpUnavailable("capacity");
        }
        _validateInventoryPrice(context.plan.underlyingPrice, underlyingIn, usdOut, true);
        uint256 consumedUsdVal = usdOut * (WAD / USD_UNIT);
        _validateActualRebalance(context.plan, consumedUsdVal);

        _collectMintInventory(underlyingIn, usdOut);
        _underlyingToken.forceApprove(_perpController, underlyingIn);
        (,, IUsdVaultController.FeePerc memory fee,) =
            IUsdVaultController(_perpController).flashMint2(underlyingIn, 0, 0, 0);
        _validateFlashFee(fee, _maxFlashMintFeePerc);
        _payMintInventory(usdOut);

        _finalizeRebalance(context, consumedUsdVal);
    }

    function _executeInventoryRedeem(ExecutionContext memory context, uint256 usdIn, uint256 underlyingOut) private {
        if (underlyingOut == 0 || underlyingOut > context.plan.maxRebalanceUnderlying) {
            revert OpUnavailable("capacity");
        }
        _validateInventoryPrice(context.plan.underlyingPrice, underlyingOut, usdIn, false);
        uint256 perpToRedeem = _perpForUnderlying(context.plan, context.plan.maxRebalanceUnderlying);

        _usdToken.safeTransferFrom(msg.sender, address(this), usdIn);
        _perpSrToken.forceApprove(_perpController, perpToRedeem);
        (uint256 underlyingReceived, IUsdVaultController.FeePerc memory fee,) =
            IUsdVaultController(_perpController).flashRedeem2(perpToRedeem, 0, 0);
        _validateFlashFee(fee, _maxFlashRedeemFeePerc);
        if (underlyingReceived < underlyingOut) revert SlippageTooHigh();
        _underlyingToken.safeTransfer(msg.sender, underlyingOut);

        uint256 consumedUsdVal = Math.mulDiv(underlyingReceived, context.plan.underlyingPrice, UNDERLYING_UNIT);
        _validateActualRebalance(context.plan, consumedUsdVal);
        _finalizeRebalance(context, consumedUsdVal);
    }

    function _executeDirectRebalance(bool enforceDelay) private {
        ExecutionContext memory context = _loadExecutionContext(true);
        if (enforceDelay && block.timestamp < context.plan.sessionOpenedAtSec + uint256(_activeRebalanceDelaySec)) {
            revert OpUnavailable("active delayed");
        }

        uint256 consumedUsdVal;
        if (context.plan.isMintingPerp) {
            consumedUsdVal = _directMint(context);
        } else {
            consumedUsdVal = _directRedeem(context);
        }
        _validateActualRebalance(context.plan, consumedUsdVal);
        _finalizeRebalance(context, consumedUsdVal);
    }

    function _directMint(ExecutionContext memory context) private returns (uint256 consumedUsdVal) {
        uint256 maxUsdSell = Math.mulDiv(context.plan.maxRebalanceUnderlying, context.referencePrice, 1e20);
        uint256 minUnderlyingBuy = Math.mulDiv(maxUsdSell, MIN_BUY_BPS * 1e20, context.referencePrice * BPS);
        (uint256 usdSell,) = IUsdVaultDexStrategy(_dexStrategy)
            .maxFillable(address(_usdToken), address(_underlyingToken), maxUsdSell, minUnderlyingBuy);
        if (usdSell == 0) revert NoOp();

        _usdToken.forceApprove(_dexStrategy, usdSell);
        uint256 underlyingBought =
            IUsdVaultDexStrategy(_dexStrategy).trade(address(_usdToken), address(_underlyingToken), usdSell);
        if (underlyingBought < _proportionalMinBuy(minUnderlyingBuy, usdSell, maxUsdSell)) {
            revert SlippageTooHigh();
        }

        _underlyingToken.forceApprove(_perpController, underlyingBought);
        (,, IUsdVaultController.FeePerc memory fee,) =
            IUsdVaultController(_perpController).flashMint2(underlyingBought, 0, 0, 0);
        _validateFlashFee(fee, _maxFlashMintFeePerc);
        consumedUsdVal = usdSell * (WAD / USD_UNIT);
    }

    function _directRedeem(ExecutionContext memory context) private returns (uint256 consumedUsdVal) {
        uint256 maxUnderlyingSell = context.plan.maxRebalanceUnderlying;
        uint256 minUsdBuy = Math.mulDiv(maxUnderlyingSell, context.referencePrice * MIN_BUY_BPS, 1e20 * BPS);
        (uint256 quotedUnderlyingSell,) = IUsdVaultDexStrategy(_dexStrategy)
            .maxFillable(address(_underlyingToken), address(_usdToken), maxUnderlyingSell, minUsdBuy);
        if (quotedUnderlyingSell == 0) revert NoOp();

        uint256 perpToRedeem = _perpForUnderlying(context.plan, quotedUnderlyingSell);
        _perpSrToken.forceApprove(_perpController, perpToRedeem);
        (uint256 underlyingReceived, IUsdVaultController.FeePerc memory fee,) =
            IUsdVaultController(_perpController).flashRedeem2(perpToRedeem, 0, 0);
        _validateFlashFee(fee, _maxFlashRedeemFeePerc);

        _underlyingToken.forceApprove(_dexStrategy, underlyingReceived);
        uint256 usdBought =
            IUsdVaultDexStrategy(_dexStrategy).trade(address(_underlyingToken), address(_usdToken), underlyingReceived);
        if (usdBought < _proportionalMinBuy(minUsdBuy, underlyingReceived, maxUnderlyingSell)) {
            revert SlippageTooHigh();
        }
        consumedUsdVal = Math.mulDiv(underlyingReceived, context.plan.underlyingPrice, UNDERLYING_UNIT);
    }

    function _proportionalMinBuy(uint256 fullMinBuy, uint256 actualSell, uint256 maxSell)
        private
        pure
        returns (uint256)
    {
        return Math.mulDiv(fullMinBuy, actualSell, maxSell, Math.Rounding.Ceil);
    }

    function _loadExecutionContext(bool requireHealthy) private returns (ExecutionContext memory context) {
        context = _loadPriceContext(requireHealthy);
        context.plan = _validatedRebalancePlan();
    }

    function _loadPriceContext(bool requireHealthy) private returns (ExecutionContext memory context) {
        if (_dexStrategy == address(0) || _usdOracle == address(0)) {
            revert OpUnavailable("execution unavailable");
        }
        if (requireHealthy && !IUsdVaultDexStrategy(_dexStrategy).isHealthy()) {
            revert OpUnavailable("dex unhealthy");
        }

        uint256 usdPrice = IUsdVaultPriceOracle(_usdOracle).getValidPrice();
        if (usdPrice == 0) revert OpUnavailable("usd oracle");
        if (usdPrice < WAD - _maxUsdDeviationPerc || usdPrice > WAD + _maxUsdDeviationPerc) {
            revert OpUnavailable("usd peg");
        }
        context.underlyingOracle = IUsdVaultController(_perpController).underlyingOracle();
        IUsdVaultPriceOracle(context.underlyingOracle).cachePrice();
        uint256 underlyingPrice = IUsdVaultPriceOracle(context.underlyingOracle).getValidPrice();
        if (underlyingPrice == 0) {
            revert OpUnavailable("underlying oracle");
        }
        uint256 dexReferencePrice =
            IUsdVaultDexStrategy(_dexStrategy).referencePrice(address(_underlyingToken), address(_usdToken));
        if (dexReferencePrice == 0) revert OpUnavailable("reference price");
        uint256 lowerReferencePrice = Math.mulDiv(underlyingPrice, WAD - _maxUnderlyingDeviationPerc, WAD);
        uint256 upperReferencePrice = Math.mulDiv(underlyingPrice, WAD + _maxUnderlyingDeviationPerc, WAD);
        if (dexReferencePrice < lowerReferencePrice || dexReferencePrice > upperReferencePrice) {
            revert OpUnavailable("oracle divergence");
        }
        // BNB-DESIGN / CLEANROOM SAFETY: DEX spot is only a health signal. Settlement floors use the independent
        // oracle so an in-band spot move cannot weaken the Vault's minimum output protection.
        context.referencePrice = underlyingPrice;
    }

    function _validateFlashFee(IUsdVaultController.FeePerc memory fee, uint64 maxFeePerc) private pure {
        if (fee.totalFeePerc > maxFeePerc) revert OpUnavailable("flash fee");
    }

    function _validateActualRebalance(RebalancePlan memory plan, uint256 consumedUsdVal) private view {
        if (consumedUsdVal > plan.sessionBudgetUsdVal) revert OpUnavailable("capacity");
        if (consumedUsdVal < _minOpUsdVal) revert OpUnavailable("min size");
    }

    function _validateInventoryPrice(uint256 underlyingPrice, uint256 underlyingAmt, uint256 usdAmt, bool vaultBuys)
        private
        view
    {
        uint256 oracleUsdVal = Math.mulDiv(underlyingAmt, underlyingPrice, UNDERLYING_UNIT);
        uint256 actualUsdVal = usdAmt * (WAD / USD_UNIT);
        if (vaultBuys) {
            uint256 maxUsdVal = Math.mulDiv(oracleUsdVal, WAD + _maxUnderlyingDeviationPerc, WAD);
            if (actualUsdVal > maxUsdVal) revert SlippageTooHigh();
        } else {
            uint256 minUsdVal = Math.mulDiv(oracleUsdVal, WAD - _maxUnderlyingDeviationPerc, WAD);
            if (actualUsdVal < minUsdVal) revert SlippageTooHigh();
        }
    }

    function _perpForUnderlying(RebalancePlan memory plan, uint256 underlyingAmt) private pure returns (uint256) {
        if (plan.perpSrTotalSupply == 0 || plan.perpSrReserveValue == 0) revert NoOp();
        return Math.mulDiv(underlyingAmt, plan.perpSrTotalSupply, plan.perpSrReserveValue, Math.Rounding.Ceil);
    }

    function _finalizeRebalance(ExecutionContext memory context, uint256 consumedUsdVal) private {
        _commitRebalanceSession(context.plan, consumedUsdVal);
        emit Rebalance(context.plan.currentDR, context.plan.underlyingPrice, consumedUsdVal, context.plan.isMintingPerp);
        IUsdVaultPriceOracle(context.underlyingOracle).resetCache();
    }

    function getTVL() public view virtual returns (uint256) {
        IUsdVaultController.SystemState memory state = IUsdVaultController(_perpController).systemReserveState();
        uint256 underlyingPrice =
            IUsdVaultPriceOracle(IUsdVaultController(_perpController).underlyingOracle()).getValidPrice();

        uint256 perpUnderlying = Math.mulDiv(perpSrBalance(), state.perpSr.reserveValue, state.perpSr.totalSupply);
        uint256 usdValue = usdBalance() * (WAD / USD_UNIT);
        uint256 idleUnderlyingValue = Math.mulDiv(underlyingBalance(), underlyingPrice, UNDERLYING_UNIT);
        uint256 perpValue = Math.mulDiv(perpUnderlying, underlyingPrice, UNDERLYING_UNIT);
        return usdValue + idleUnderlyingValue + perpValue;
    }

    /// @notice Establishes the target-observed USD-only first-notes state.
    /// @dev The one-dollar note price, locked minimum and no-op threshold are target-confirmed.
    function initDeposit(uint256 usdAmt) external override onlyOwner nonReentrant returns (uint256 notesMinted) {
        if (totalSupply() != 0) revert VaultInitialized();
        _checkSeedState();
        notesMinted = usdAmt * (WAD / USD_UNIT);
        if (notesMinted <= MINIMUM_LIQUIDITY) return 0;

        _usdToken.safeTransferFrom(msg.sender, address(this), usdAmt);
        _mint(address(this), MINIMUM_LIQUIDITY);
        _mint(msg.sender, notesMinted - MINIMUM_LIQUIDITY);

        emit Deposit(0, 0, MINIMUM_LIQUIDITY);
        emit Deposit(usdAmt, 0, notesMinted - MINIMUM_LIQUIDITY);
    }

    function _checkSeedState() internal view virtual {}

    function computeMintAmt(uint256 usdMax, uint256 perpSrMax)
        public
        view
        virtual
        returns (uint256 notesMinted, uint256 usdAmtIn, uint256 perpSrAmtIn)
    {
        uint256 usdBal = usdBalance();
        uint256 perpBal = perpSrBalance();

        if (usdBal == 0 && perpBal != 0) {
            // A fully deployed Senior vault accepts only SR, including a zero-cash router quote.
            perpSrAmtIn = perpSrMax;
        } else if (usdMax * perpBal <= perpSrMax * usdBal) {
            usdAmtIn = usdMax;
            perpSrAmtIn = usdMax * perpBal / usdBal;
        } else {
            perpSrAmtIn = perpSrMax;
            usdAmtIn = perpSrMax * usdBal / perpBal;
        }

        IUsdVaultController.SystemState memory state = IUsdVaultController(_perpController).systemReserveState();
        uint256 underlyingPrice =
            IUsdVaultPriceOracle(IUsdVaultController(_perpController).underlyingOracle()).getValidPrice();
        uint256 perpUnderlying = Math.mulDiv(perpSrAmtIn, state.perpSr.reserveValue, state.perpSr.totalSupply);
        uint256 depositValue =
            usdAmtIn * (WAD / USD_UNIT) + Math.mulDiv(perpUnderlying, underlyingPrice, UNDERLYING_UNIT);

        notesMinted = Math.mulDiv(depositValue, totalSupply(), getTVL());
        // On the SR-only route, leave dust with the caller if it cannot buy one note.
        if (notesMinted == 0 && usdBal == 0 && usdMax == 0) return (0, 0, 0);
    }

    function deposit(uint256 usdMax, uint256 perpSrMax)
        external
        virtual
        nonReentrant
        whenNotPaused
        returns (uint256 notesMinted)
    {
        // TARGET-CONFIRMED for a positive and zero-input direct deposit on a
        // synthetic local proxy of the public target implementation: the
        // configured strategy is checked before quote calculation or token
        // movement. The legacy `init` path deliberately leaves this optional
        // only for older LOCAL-CLEANROOM unit fixtures; production deployment
        // uses initExecution, which always configures a strategy.
        if (_dexStrategy != address(0) && !IUsdVaultDexStrategy(_dexStrategy).isHealthy()) {
            revert OpUnavailable("strategy");
        }
        uint256 usdAmtIn;
        uint256 perpSrAmtIn;
        (notesMinted, usdAmtIn, perpSrAmtIn) = computeMintAmt(usdMax, perpSrMax);
        if (notesMinted == 0 && usdAmtIn == 0 && perpSrAmtIn == 0) return 0;

        if (usdAmtIn != 0) _usdToken.safeTransferFrom(msg.sender, address(this), usdAmtIn);
        if (perpSrAmtIn != 0) _perpSrToken.safeTransferFrom(msg.sender, address(this), perpSrAmtIn);
        _mint(msg.sender, notesMinted);

        emit Deposit(usdAmtIn, perpSrAmtIn, notesMinted);
    }

    function computeRedemptionAmts(uint256 notesAmt)
        public
        view
        virtual
        returns (uint256 usdAmtOut, uint256 perpSrAmtOut)
    {
        // Two-leg integrations cannot account for a third output. Holders can always
        // select redeemInKind to claim their share of all three reserves while unpaused.
        _requireNoIdleUnderlying();
        (usdAmtOut, perpSrAmtOut,) = previewRedeemInKind(notesAmt);
    }

    function previewRedeemInKind(uint256 notesAmt)
        public
        view
        returns (uint256 usdAmtOut, uint256 perpSrAmtOut, uint256 btcAmtOut)
    {
        uint256 supply = totalSupply();
        if (notesAmt == 0) return (0, 0, 0);
        usdAmtOut = Math.mulDiv(notesAmt, usdBalance(), supply);
        perpSrAmtOut = Math.mulDiv(notesAmt, perpSrBalance(), supply);
        btcAmtOut = Math.mulDiv(notesAmt, underlyingBalance(), supply);
    }

    function redeem(uint256 notesAmt)
        external
        virtual
        nonReentrant
        whenNotPaused
        returns (uint256 usdAmtOut, uint256 perpSrAmtOut)
    {
        _requireNoIdleUnderlying();
        (usdAmtOut, perpSrAmtOut,) = _redeemReserves(notesAmt);
    }

    /// @notice Claim proportional reserves without relying on a DEX, upkeep or an oracle.
    function redeemInKind(uint256 notesAmt, uint256 minUsd, uint256 minSr, uint256 minBtc)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 usdOut, uint256 srOut, uint256 btcOut)
    {
        (usdOut, srOut, btcOut) = _redeemReserves(notesAmt);
        if (usdOut < minUsd || srOut < minSr || btcOut < minBtc) revert SlippageTooHigh();
    }

    function _requireNoIdleUnderlying() private view {
        if (underlyingBalance() != 0) revert OpUnavailable("idle underlying");
    }

    function _redeemReserves(uint256 notesAmt) private returns (uint256 usdOut, uint256 srOut, uint256 btcOut) {
        (usdOut, srOut, btcOut) = previewRedeemInKind(notesAmt);
        if (notesAmt != 0 && usdOut == 0 && srOut == 0 && btcOut == 0) revert NoOp();
        _burn(msg.sender, notesAmt);
        if (usdOut != 0) _usdToken.safeTransfer(msg.sender, usdOut);
        if (srOut != 0) _perpSrToken.safeTransfer(msg.sender, srOut);
        if (btcOut != 0) {
            _underlyingToken.safeTransfer(msg.sender, btcOut);
            emit IdleUnderlyingRedeemed(msg.sender, btcOut);
        }
        emit Redeem(notesAmt, usdOut, srOut);
    }

    /// @dev Reserved for a future evidence-backed note issuance path. This is
    ///      reachable only from derived contracts, such as the local test harness.
    function _mintNotes(address to, uint256 amount) internal {
        _mint(to, amount);
    }

    /// @dev Reserved for the separately evidenced rebalance phase. The production
    ///      contract has no external session mutator in this phase.
    function _setSessionState(bool isMintingPerp, uint128 budgetUsdVal, uint64 openedAtSec) internal {
        _sessionIsMintingPerp = isMintingPerp;
        _sessionBudgetUsdVal = budgetUsdVal;
        _sessionOpenedAtSec = openedAtSec;
    }
}
