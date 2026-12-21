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
import {IUsdVaultDexStrategy, IUsdVaultPriceOracle, IUsdVaultController} from "../src/vault/UsdVault.sol";

/// @dev Base-specific public ledger. The generic vault has additional selectors that
/// cannot be removed by overriding an inherited Solidity function.
abstract contract BaseDollarLedger is
    Initializable,
    ERC20Upgradeable,
    ReentrancyGuardUpgradeable,
    OwnableUpgradeable,
    PausableUpgradeable
{
    struct ReserveState {
        uint256 totalSupply;
        uint256 reserveValue;
        uint256 vm;
    }

    struct SystemState {
        ReserveState perpSr;
        ReserveState perpJr;
    }

    struct Range {
        uint96 lower;
        uint96 upper;
    }

    struct SwapParams {
        address tokenIn;
        address tokenOut;
        uint256 tokenInAmt;
        uint256 tokenOutAmt;
    }

    struct SwapTerms {
        address tokenIn;
        address tokenOut;
        uint256 minTokenInAmt;
        uint256 maxTokenOutAmt;
    }

    event Deposit(uint256 usdAmtIn, uint256 perpSrAmtIn, uint256 notesMinted);
    event Redeem(uint256 notesAmt, uint256 usdAmtOut, uint256 perpSrAmtOut);
    event Rebalance(uint256 drBefore, uint256 underlyingPrice, uint256 rebalanceUsdVal, bool isMintingPerp);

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

    uint256 public constant ONE = 1e18;
    uint256 private constant WAD = ONE;
    uint256 private constant USD_UNIT = 1e6;
    uint256 private constant UNDERLYING_UNIT = 1e8;
    uint256 public constant MINIMUM_LIQUIDITY = 1e16;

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
        _targetDR = _eqDRLower = _eqDRUpper = uint96(ONE);
        _rebalanceFreqSec = 1 days;
        _maxDeploymentVelocityPerc = 33e16;
        _maxUsdDeviationPerc = 5e15;
        _maxUnderlyingDeviationPerc = 25e15;
        _maxFlashMintFeePerc = _maxFlashRedeemFeePerc = 1e15;
        _oracleDeviationPerc = 15e14;
        _keeper = msg.sender;
        IERC20(underlyingToken_).forceApprove(perpController_, type(uint256).max);
        IERC20(perpSrToken_).forceApprove(perpController_, type(uint256).max);
        _setDexStrategy(dexStrategy_);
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
    function updateSwapper(address account, bool authorized) external onlyOwner {
        _isSwapper[account] = authorized;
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

    function initDeposit(uint256 usdAmt) external onlyOwner nonReentrant returns (uint256 notesMinted) {
        if (totalSupply() != 0) revert VaultInitialized();
        _requireNotPaused();
        notesMinted = usdAmt * (WAD / USD_UNIT);
        if (notesMinted <= MINIMUM_LIQUIDITY) return 0;

        _usdToken.safeTransferFrom(msg.sender, address(this), usdAmt);
        _mint(address(this), MINIMUM_LIQUIDITY);
        _mint(msg.sender, notesMinted - MINIMUM_LIQUIDITY);

        emit Deposit(0, 0, MINIMUM_LIQUIDITY);
        emit Deposit(usdAmt, 0, notesMinted - MINIMUM_LIQUIDITY);
    }

    function _sessionCapacity() internal view virtual returns (bool, bool, uint256, uint256);

    function _setSessionState(bool isMintingPerp, uint128 budgetUsdVal, uint64 openedAtSec) internal {
        _sessionIsMintingPerp = isMintingPerp;
        _sessionBudgetUsdVal = budgetUsdVal;
        _sessionOpenedAtSec = openedAtSec;
    }
}
