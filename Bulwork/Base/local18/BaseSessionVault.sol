// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {UnderlyingPerpVault, IUnderlyingPerpVaultController as Controller} from "../src/vault/UnderlyingPerpVault.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface IBTCDeviations {
    function targetPerpJrVM() external view returns (uint256);
    function computeDRs(Controller.SystemState calldata state, uint256 ratio, uint256 targetVM)
        external
        view
        returns (uint256, uint256);
}

/// @dev For fresh local deployments of the two BTC vaults. Append session state after the legacy layout.
contract BaseSessionVault is UnderlyingPerpVault {
    using SafeERC20 for IERC20;
    bool public sessionIsMintingPerp;
    uint128 public sessionBudgetUnderlying;

    constructor() {
        require(block.chainid == 31337, "local vault");
    }

    function _configureControllerAllowance() internal override {
        IERC20(underlying).forceApprove(perpController, type(uint256).max);
        IERC20(perp).forceApprove(perpController, type(uint256).max);
    }

    function _emptyRedemption() internal pure override {}

    function computeMintAmt(uint256 maxBtc, uint256 maxPerp)
        public
        view
        override
        returns (uint256 notes, uint256 btc, uint256 units)
    {
        uint256 supply = totalSupply();
        if (supply == 0 || (maxBtc == 0 && maxPerp == 0)) return (0, 0, 0);
        uint256 cash = underlyingBalance();
        uint256 inventory = perpBalance();
        if (cash == 0 && inventory != 0) {
            return (Math.mulDiv(maxPerp, supply, inventory), 0, maxPerp);
        }
        btc = maxBtc;
        units = Math.mulDiv(btc, inventory, cash);
        if (units > maxPerp) {
            units = maxPerp;
            btc = Math.mulDiv(units, cash, inventory);
        }
        notes = Math.mulDiv(btc, supply, cash);
    }

    function _reserves() private view returns (Controller.PerpState memory) {
        Controller.SystemState memory s = Controller(perpController).systemReserveState();
        return isPerpSrVault ? s.perpSr : s.perpJr;
    }

    function _value(Controller.PerpState memory s) private view returns (uint256) {
        return s.totalSupply == 0 ? 0 : Math.mulDiv(perpBalance(), s.reserveValue, s.totalSupply);
    }

    function getTVL() public view override returns (uint256) {
        uint256 cash = underlyingBalance();
        return perpBalance() == 0 ? cash : cash + _value(_reserves());
    }

    function sessionCapacity() public view returns (bool active, bool mint, uint256 remaining, uint256 start) {
        start = _phase2.lastRebalanceTimestampSec;
        uint256 freq = _phase2.rebalanceFreqSec;
        mint = sessionIsMintingPerp;
        if (block.timestamp < start + freq) return (true, mint, sessionBudgetUnderlying, start);
        start = block.timestamp / freq * freq + _phase2.rebalanceOffsetSec;
        if (start > block.timestamp) start -= freq;
        remaining = getTVL();
    }

    function _inside(uint256 dr) private view returns (bool) {
        return dr >= _phase2.eqDRLower && dr <= _phase2.eqDRUpper;
    }

    function _preview() private view returns (uint256 cap, bool mint, uint256 dr, Controller.PerpState memory s) {
        Controller ctrl = Controller(perpController);
        Controller.SystemState memory state = ctrl.systemReserveState();
        s = isPerpSrVault ? state.perpSr : state.perpJr;
        IBTCDeviations calc = IBTCDeviations(perpController);
        (dr,) = calc.computeDRs(state, ctrl.targetSystemRatio(), calc.targetPerpJrVM());
        uint256 target = _phase2.targetDR;
        mint = mintsAboveTarget ? dr > target : dr < target;
        uint256 divisor = isPerpSrVault ? target : dr;
        if (_inside(dr) || divisor == 0) return (0, mint, dr, s);
        uint256 gap = dr > target ? dr - target : target - dr;
        cap = Math.min(Math.mulDiv(s.reserveValue, gap, divisor), mint ? underlyingBalance() : _value(s));
        if (cap < _phase2.minRebalanceVal) cap = 0;
    }

    function rebalanceCapacity() public view returns (uint256 cap, bool mint, uint256 dr) {
        (cap, mint, dr,) = _preview();
    }

    function computeRebalanceAmount() public view override returns (uint256 cap, bool mint) {
        (cap, mint,) = rebalanceCapacity();
    }

    function rebalance() external override {
        _run(ONE);
    }

    function rebalance(uint256 fraction) external {
        if (fraction == 0 || fraction > ONE) revert InvalidPerc();
        _run(fraction);
    }

    function _run(uint256 fraction) private nonReentrant whenNotPaused {
        (bool active, bool direction, uint256 left, uint256 start) = sessionCapacity();
        if (active && left == 0) revert LastRebalanceTooRecent();
        (uint256 cap, bool mint, uint256 dr, Controller.PerpState memory s) = _preview();
        if (_inside(dr)) revert NoOp();
        if (cap == 0) revert OpUnavailable("no capacity");
        if (active && direction != mint) revert OpUnavailable("direction");
        if (!active) {
            _phase2.lastRebalanceTimestampSec = uint64(start);
            sessionBudgetUnderlying = SafeCast.toUint128(left);
            sessionIsMintingPerp = mint;
        }
        uint256 amount = Math.mulDiv(Math.min(cap, left), fraction, ONE);
        if (amount == 0 || amount < _phase2.minRebalanceVal) revert OpUnavailable("min size");
        Controller c = Controller(perpController);
        Controller.FeePerc memory senior;
        Controller.FeePerc memory junior;
        if (mint) {
            (,, senior, junior) = c.flashMint2(isPerpSrVault ? amount : 0, isPerpSrVault ? 0 : amount, 0, 0);
        } else {
            uint256 count = Math.mulDiv(amount, s.totalSupply, s.reserveValue);
            (, senior, junior) = c.flashRedeem2(isPerpSrVault ? count : 0, isPerpSrVault ? 0 : count, 0);
        }
        if ((isPerpSrVault ? senior : junior).totalFeePerc > _phase2.maxFlashFeePerc) revert SlippageTooHigh();
        sessionBudgetUnderlying -= uint128(amount);
        emit Rebalance(dr, amount, mint);
    }
}
