// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;
import {
    IUsdVaultPriceOracle as Oracle,
    IUsdVaultDexStrategy as Venue,
    IUsdVaultController as Controller
} from "../src/vault/UsdVault.sol";
import {BaseDollarLedger} from "./BaseDollarLedger.sol";
import {PerpBalancer} from "../src/policy/PerpBalancer.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface ISessionMaker {
    function onSwap(bytes calldata ticket) external;
}

interface IUSDReserve {
    function reserveData() external view returns (PerpBalancer.ReserveData memory);
}

interface IUSDDeviations {
    function targetPerpJrVM() external view returns (uint256);
    function computeDRs(Controller.SystemState calldata state, uint256 ratio, uint256 targetVM)
        external
        view
        returns (uint256, uint256);
}

/// @dev Base-only fresh test deployment with cbBTC (8 digits) and USDC (6 digits).
/// Signed oracle spread applies to both public quotes and settlement.
abstract contract BaseSessionUsd is BaseDollarLedger {
    using SafeERC20 for IERC20;
    error VaultNotInitialized();

    function updateTargetDR(uint96 target, Range calldata band) external onlyOwner {
        if (target == 0) revert InvalidParamDefn();
        if (band.lower > target || band.upper < target) revert InvalidRange();
        _targetDR = target;
        _eqDRLower = band.lower;
        _eqDRUpper = band.upper;
    }

    function updateSessionParams(uint32 freq, uint32 offset, uint32 delay, uint64 rate) external onlyOwner {
        if (offset >= freq || delay >= freq) revert InvalidParamDefn();
        if (rate > ONE) revert InvalidPerc();
        _rebalanceFreqSec = freq;
        _rebalanceOffsetSec = offset;
        _activeRebalanceDelaySec = delay;
        _maxDeploymentVelocityPerc = rate;
    }

    function _sessionCapacity() internal view override returns (bool, bool, uint256, uint256) {
        uint256 span = _rebalanceFreqSec;
        uint256 start = _sessionOpenedAtSec;
        if (block.timestamp < start + span) return (true, _sessionIsMintingPerp, _sessionBudgetUsdVal, start);
        start = block.timestamp / span * span + _rebalanceOffsetSec;
        if (start > block.timestamp) start -= span;
        return (false, _sessionIsMintingPerp, Math.mulDiv(getTVL(), _maxDeploymentVelocityPerc, ONE), start);
    }

    function _oracle() private view returns (Oracle) {
        return Oracle(Controller(_perpController).underlyingOracle());
    }

    function _btcWorth(uint256 units, uint256 assets, uint256 supply) private pure returns (uint256) {
        return supply == 0 ? 0 : Math.mulDiv(units, assets, supply);
    }

    function _cash(uint256 sats, uint256 price) private pure returns (uint256) {
        return Math.mulDiv(sats, price, 1e20);
    }

    function _sats(uint256 cash, uint256 price) private pure returns (uint256) {
        return Math.mulDiv(cash, 1e20, price);
    }

    function _value(uint256 cash, uint256 units, uint256 idle) private view returns (uint256) {
        // Only the senior basket contributes to USD NAV. Query it directly so
        // failure of the unrelated junior reserve does not disable deposits.
        PerpBalancer.ReserveData memory rd = IUSDReserve(address(_perpSrToken)).reserveData();
        uint256 value = rd.underlyingBal;
        for (uint256 i; i < rd.trancheData.length; ++i) {
            value += rd.trancheData[i].value;
        }
        uint256 supply = _perpSrToken.totalSupply();
        return cash * 1e12 + Math.mulDiv(idle + _btcWorth(units, value, supply), _oracle().getValidPrice(), 1e8);
    }

    function getTVL() public view returns (uint256) {
        return _value(usdBalance(), perpSrBalance(), underlyingBalance());
    }

    function computeMintAmt(uint256 cashLimit, uint256 srLimit)
        public
        view
        returns (uint256 notes, uint256 cash, uint256 units)
    {
        uint256 supply = totalSupply();
        if (supply == 0 || (cashLimit == 0 && srLimit == 0)) return (0, 0, 0);
        uint256 dollars = usdBalance();
        uint256 sr = perpSrBalance();
        if (dollars == 0 && sr != 0) {
            units = srLimit;
        } else {
            cash = cashLimit;
            units = Math.mulDiv(cash, sr, dollars);
            if (units > srLimit) {
                units = srLimit;
                cash = Math.mulDiv(units, dollars, sr);
            }
        }
        notes = Math.mulDiv(supply, _value(cash, units, 0), getTVL());
    }

    function deposit(uint256 cashLimit, uint256 srLimit) external nonReentrant whenNotPaused returns (uint256 notes) {
        if (totalSupply() == 0) revert VaultNotInitialized();
        Oracle o = _checkMarket(true);
        uint256 cash;
        uint256 units;
        (notes, cash, units) = computeMintAmt(cashLimit, srLimit);
        if (notes != 0) {
            if (cash != 0) _usdToken.safeTransferFrom(msg.sender, address(this), cash);
            if (units != 0) _perpSrToken.safeTransferFrom(msg.sender, address(this), units);
            _mint(msg.sender, notes);
            emit Deposit(cash, units, notes);
        }
        o.resetCache();
    }

    function computeRedemptionAmts(uint256 notes) public view returns (uint256, uint256) {
        uint256 supply = totalSupply();
        if (notes == 0 || supply == 0) return (0, 0);
        return (Math.mulDiv(notes, usdBalance(), supply), Math.mulDiv(notes, perpSrBalance(), supply));
    }

    /// @dev Like the reference, the Base two-output route leaves idle BTC in the vault.
    function redeem(uint256 notes) external nonReentrant whenNotPaused returns (uint256 cash, uint256 sr) {
        (cash, sr) = computeRedemptionAmts(notes);
        if (cash == 0 && sr == 0) return (0, 0);
        _burn(msg.sender, notes);
        if (cash != 0) _usdToken.safeTransfer(msg.sender, cash);
        if (sr != 0) _perpSrToken.safeTransfer(msg.sender, sr);
        emit Redeem(notes, cash, sr);
    }

    function _inBand(uint256 dr) private view returns (bool) {
        return _eqDRLower <= dr && dr <= _eqDRUpper;
    }

    function rebalanceCapacity()
        public
        view
        returns (uint256 cap, uint256 price, bool mint, uint256 dr, SystemState memory state)
    {
        Controller ctrl = Controller(_perpController);
        Controller.SystemState memory s = ctrl.systemReserveState();
        state.perpSr = ReserveState(s.perpSr.totalSupply, s.perpSr.reserveValue, s.perpSr.vm);
        state.perpJr = ReserveState(s.perpJr.totalSupply, s.perpJr.reserveValue, s.perpJr.vm);
        IUSDDeviations calc = IUSDDeviations(_perpController);
        (dr,) = calc.computeDRs(s, ctrl.targetSystemRatio(), calc.targetPerpJrVM());
        price = _oracle().getValidPrice();
        uint256 target = _targetDR;
        mint = dr > target;
        if (!_inBand(dr) && target != 0) {
            uint256 available = mint
                ? _sats(usdBalance(), price)
                : _btcWorth(perpSrBalance(), s.perpSr.reserveValue, s.perpSr.totalSupply);
            cap = Math.min(available, Math.mulDiv(s.perpSr.reserveValue, mint ? dr - target : target - dr, target));
        }
    }

    function _less(uint256 amount) private view returns (uint256) {
        return Math.mulDiv(amount, uint256(int256(ONE) - _oracleDeviationPerc), ONE, Math.Rounding.Ceil);
    }

    function _terms(bool buy, uint256 sats, uint256 price) private view returns (SwapTerms memory) {
        uint256 dollars = _cash(sats, price);
        if (!buy) return SwapTerms(address(_usdToken), address(_underlyingToken), _less(dollars), sats);
        return SwapTerms(
            address(_underlyingToken),
            address(_usdToken),
            sats,
            Math.mulDiv(dollars, uint256(int256(ONE) + _oracleDeviationPerc), ONE)
        );
    }

    function buyUnderlyingTerms(uint256 sats) external view returns (SwapTerms memory) {
        return _terms(true, sats, _oracle().getValidPrice());
    }

    function sellUnderlyingTerms(uint256 sats) external view returns (SwapTerms memory) {
        return _terms(false, sats, _oracle().getValidPrice());
    }

    function _direction(address paid, address received) private view returns (bool) {
        if (paid == address(_underlyingToken) && received == address(_usdToken)) return true;
        if (paid == address(_usdToken) && received == address(_underlyingToken)) return false;
        revert UnrecognizedAsset();
    }

    function _fits(bool buy, uint256 take, uint256 give, uint256 price) private view returns (bool) {
        if (buy) return give <= _terms(true, take, price).maxTokenOutAmt;
        return take >= _terms(false, give, price).minTokenInAmt;
    }

    function isAcceptable(SwapParams calldata p) external view returns (bool) {
        return _fits(_direction(p.tokenIn, p.tokenOut), p.tokenInAmt, p.tokenOutAmt, _oracle().getValidPrice());
    }

    function maxAcceptableTerms() external view returns (SwapTerms memory buy, SwapTerms memory sell) {
        (uint256 cap, uint256 price, bool mint,,) = rebalanceCapacity();
        (bool active, bool dir, uint256 budget,) = _sessionCapacity();
        cap = Math.min(cap, Math.mulDiv(budget, 1e8, price));
        if ((active && dir != mint) || Math.mulDiv(cap, price, 1e8) < _minOpUsdVal) cap = 0;
        buy = _terms(true, mint ? cap : 0, price);
        sell = _terms(false, mint ? 0 : Math.mulDiv(cap, ONE - _maxFlashRedeemFeePerc, ONE), price);
    }

    function _checkMarket(bool active) private returns (Oracle o) {
        if (active && !Venue(_dexStrategy).isHealthy()) revert OpUnavailable("strategy");
        if (_usdOracle != address(0)) {
            uint256 peg = Oracle(_usdOracle).getValidPrice();
            if (peg > ONE + _maxUsdDeviationPerc || peg < ONE - _maxUsdDeviationPerc) revert OpUnavailable("usd peg");
        }
        o = _oracle();
        o.cachePrice();
        uint256 p = o.getValidPrice();
        uint256 spot = Venue(_dexStrategy).referencePrice(address(_underlyingToken), address(_usdToken));
        uint256 delta = spot > p ? spot - p : p - spot;
        if (delta * ONE > p * _maxUnderlyingDeviationPerc) revert OpUnavailable("oracle divergence");
    }

    struct Order {
        uint256 cap;
        uint256 price;
        uint256 dr;
        bool mint;
        ReserveState sr;
    }

    function _open(bool direct, bool buy) private returns (Order memory x) {
        SystemState memory s;
        (x.cap, x.price, x.mint, x.dr, s) = rebalanceCapacity();
        x.sr = s.perpSr;
        if (_inBand(x.dr)) revert NoOp();
        if (x.cap == 0) revert OpUnavailable("no capacity");
        if (!direct && buy != x.mint) revert OpUnavailable("direction");
        (bool live, bool dir, uint256 left, uint256 start) = _sessionCapacity();
        if (live && x.mint != dir) revert OpUnavailable("direction");
        if (direct) {
            if (block.timestamp < start + _activeRebalanceDelaySec) revert OpUnavailable("active delayed");
            x.cap = Math.min(x.cap, Math.mulDiv(left, 1e8, x.price));
            if (x.cap == 0) revert OpUnavailable("no capacity");
        }
        if (!live) _setSessionState(x.mint, uint128(left), uint64(start));
    }

    function _finish(Order memory x, uint256 used, Oracle o) private {
        if (used < _minOpUsdVal) revert OpUnavailable("min size");
        if (used > _sessionBudgetUsdVal) revert OpUnavailable("capacity");
        _sessionBudgetUsdVal -= uint128(used);
        emit Rebalance(x.dr, x.price, used, x.mint);
        o.resetCache();
    }

    function _addSr(uint256 amount) private {
        (,, Controller.FeePerc memory fees,) = Controller(_perpController).flashMint2(amount, 0, 0, 0);
        if (fees.totalFeePerc > _maxFlashMintFeePerc) revert OpUnavailable("flash fee");
    }

    function _cashSr(ReserveState memory sr, uint256 amount) private returns (uint256 paid) {
        uint256 units = Math.mulDiv(amount, sr.totalSupply, sr.reserveValue, Math.Rounding.Ceil);
        Controller.FeePerc memory fees;
        (paid, fees,) = Controller(_perpController).flashRedeem2(units, 0, 0);
        if (fees.totalFeePerc > _maxFlashRedeemFeePerc) revert OpUnavailable("flash fee");
    }

    function _trade(SwapTerms memory t, uint256 spend) private returns (uint256 bought) {
        bought = Venue(_dexStrategy).trade(t.tokenOut, t.tokenIn, spend);
        if (spend == 0 || bought == 0 || bought * t.maxTokenOutAmt < spend * t.minTokenInAmt) revert SlippageTooHigh();
    }

    function _fillable(SwapTerms memory t, uint256 fraction) private view returns (uint256) {
        (uint256 available,) = Venue(_dexStrategy).maxFillable(t.tokenOut, t.tokenIn, t.maxTokenOutAmt, t.minTokenInAmt);
        uint256 piece = Math.mulDiv(available, fraction, ONE);
        if (piece == 0 && available != 0) revert OpUnavailable("min size");
        return piece;
    }

    function rebalance() external {
        _run(ONE);
    }

    function rebalance(uint256 fraction) external {
        if (fraction == 0 || fraction > ONE) revert InvalidPerc();
        _run(fraction);
    }

    function _run(uint256 fraction) private nonReentrant whenNotPaused {
        Oracle o = _checkMarket(true);
        Order memory x = _open(true, false);
        uint256 used;
        if (x.mint) {
            uint256 usdMax = _cash(x.cap, x.price);
            SwapTerms memory t =
                SwapTerms(address(_underlyingToken), address(_usdToken), _less(_sats(usdMax, x.price)), usdMax);
            uint256 spend = _fillable(t, fraction);
            _addSr(_trade(t, spend));
            used = spend * 1e12;
        } else {
            SwapTerms memory t = _terms(false, x.cap, x.price);
            uint256 redeemed = _cashSr(x.sr, _fillable(t, fraction));
            _trade(t, redeemed);
            used = Math.mulDiv(redeemed, x.price, 1e8);
        }
        _finish(x, used, o);
    }

    function upkeep() external nonReentrant whenNotPaused {
        Oracle o = _checkMarket(true);
        uint256 idle = underlyingBalance();
        (uint256 cap, uint256 price, bool mint,,) = rebalanceCapacity();
        if (idle == 0 || Math.mulDiv(idle, price, 1e8) < _minOpUsdVal) revert NoOp();
        if (mint) {
            uint256 add = Math.min(idle, cap);
            if (add != 0) _addSr(add);
            idle -= add;
        }
        if (idle != 0) {
            SwapTerms memory t = _terms(false, idle, price);
            _trade(t, _fillable(t, ONE));
        }
        o.resetCache();
    }

    function swap(address a, address b, uint256 take, uint256 give, bytes calldata ticket) external {
        _settle(a, b, take, give, ticket);
    }

    function _settle(address a, address b, uint256 take, uint256 give, bytes memory ticket) private {
        if (!_isSwapper[msg.sender]) revert UnauthorizedCall();
        bool buy = _direction(a, b);
        _fill(buy, a, b, take, give, ticket);
    }

    function _fill(bool buy, address a, address b, uint256 take, uint256 give, bytes memory ticket)
        private
        nonReentrant
        whenNotPaused
    {
        Oracle o = _checkMarket(false);
        if (!_fits(buy, take, give, o.getValidPrice())) revert OpUnavailable("price");
        Order memory x = _open(false, buy);
        uint256 amount = buy ? take : Math.mulDiv(give, ONE, ONE - _maxFlashRedeemFeePerc, Math.Rounding.Ceil);
        if (amount > x.cap) revert OpUnavailable("capacity");
        uint256 used = buy ? give * 1e12 : Math.mulDiv(_cashSr(x.sr, amount), x.price, 1e8);
        IERC20(b).safeTransfer(msg.sender, give);
        if (ticket.length != 0) ISessionMaker(msg.sender).onSwap(ticket);
        IERC20(a).safeTransferFrom(msg.sender, address(this), take);
        if (buy) _addSr(take);
        _finish(x, used, o);
    }
}
