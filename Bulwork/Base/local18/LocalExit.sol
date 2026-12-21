// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

interface INotes is IERC20 {
    function redeem(uint256 amt) external returns (uint256, uint256);
}

interface ILocalCtrl {
    struct Tranche {
        address token;
        uint256 amount;
    }

    struct Basket {
        uint256 amount;
        Tranche[] tranches;
    }

    struct Fee {
        uint256 total;
        uint256 protocol;
    }
    function redeem2(uint256, uint256, uint256) external returns (Basket memory, Basket memory, Fee memory, Fee memory);
    function userOpsPaused() external view returns (bool);
    function systemOpsPaused() external view returns (bool);
}

interface IBondLocal {
    function redeemMature(bytes32 id, bool sr, uint256 n) external returns (uint256);
    function maturityDate(bytes32 id) external view returns (uint256);
}

/// Fixed to the R1/R2 mock deployments only. Not part of the protocol or its public routers.
/// A separate optional pre-funded bid purchases the exact residual tokens, never protocol reserves.
contract LocalExit is ReentrancyGuard {
    using SafeERC20 for IERC20;
    INotes constant U = INotes(0x5bD7187A61aBbFA0305a406721E20D2a2A5672fa);
    INotes constant J = INotes(0x4aB56f1551cA5C363a46AFD6a1e078bD60Ab11A6);
    IERC20 constant USD = IERC20(0x73e4Ea4161a844B8b857D9ffa8f8498324905121);
    IERC20 constant BTC = IERC20(0x6b182f1488E8EfEb2Eb298155ed5Bd7FF8A14042);
    IERC20 constant SR = IERC20(0x22fe506a68E8965F6e3f4FD9ff0F39d093a27B53);
    IERC20 constant JR = IERC20(0x76E3BE981B98A2de7e83622a2E696C778ba98429);
    IERC20 constant TJ = IERC20(0x801eA55226500767c17f2ECad781874D36c58f63);
    ILocalCtrl constant C = ILocalCtrl(0x00490D1AE862AAa4a202AB920d709905738eA519);
    IBondLocal constant M = IBondLocal(0x0C7F7040BBfc098538fF17E05c1863f213d11978);
    bytes32 constant ID = 0x2c7a20f8df29c58c87cf1328c3b2c419278b76f01c272c809514560a046158df;

    struct Bid {
        address buyer;
        address seller;
        uint256 sr;
        uint256 jr;
        uint256 sats;
        uint256 until;
    }

    struct Order {
        uint256 usdNotes;
        uint256 jrNotes;
        uint256 minCash;
        uint256 minSats;
        uint256 until;
    }

    struct Output {
        uint256 usd;
        uint256 btc;
        uint256 sr;
        uint256 jr;
    }
    mapping(uint256 => Bid) public bids;
    uint256 public serial;
    error Invalid();
    error Insufficient();
    error WrongAsset();
    event Funded(
        uint256 indexed id,
        address indexed buyer,
        address indexed seller,
        uint256 sr,
        uint256 jr,
        uint256 sats,
        uint256 until
    );
    event Refunded(uint256 indexed id);
    event Paid(address indexed seller, uint256 indexed id, uint256 usd, uint256 sats, uint256 lockedJr);

    constructor() {
        if (block.chainid != 31337) revert Invalid();
    }
    modifier allowed() {
        if (block.chainid != 31337 || C.userOpsPaused() || C.systemOpsPaused()) revert Invalid();
        _;
    }

    function _move(IERC20 t, address from, address to, uint256 n) private {
        if (n == 0) return;
        uint256 a = t.balanceOf(from);
        uint256 b = t.balanceOf(to);
        if (from == address(this)) t.safeTransfer(to, n);
        else t.safeTransferFrom(from, to, n);
        if (t.balanceOf(from) + n != a || t.balanceOf(to) != b + n) revert Insufficient();
    }

    function fund(address seller, uint256 sr, uint256 jr, uint256 sats, uint256 until)
        external
        nonReentrant
        allowed
        returns (uint256 id)
    {
        if (
            seller == address(0) || seller == msg.sender || seller == address(this) || (sr == 0 && jr == 0) || sats == 0
                || until <= block.timestamp || until > block.timestamp + 1 hours
        ) revert Invalid();
        _move(BTC, msg.sender, address(this), sats);
        id = ++serial;
        bids[id] = Bid(msg.sender, seller, sr, jr, sats, until);
        emit Funded(id, msg.sender, seller, sr, jr, sats, until);
    }

    // Never lock refunds behind a pause.
    function refund(uint256 id) external nonReentrant {
        Bid memory b = bids[id];
        if (msg.sender != b.buyer || block.timestamp <= b.until) revert Invalid();
        delete bids[id];
        _move(BTC, address(this), b.buyer, b.sats);
        emit Refunded(id);
    }

    function _pull(INotes token, uint256 n, IERC20 asset, IERC20 perp) private returns (uint256 a, uint256 p) {
        uint256 beforeN = token.balanceOf(address(this));
        uint256 beforeA = asset.balanceOf(address(this));
        uint256 beforeP = perp.balanceOf(address(this));
        _move(IERC20(address(token)), msg.sender, address(this), n);
        (a, p) = token.redeem(n);
        if (
            token.balanceOf(address(this)) != beforeN || asset.balanceOf(address(this)) != beforeA + a
                || perp.balanceOf(address(this)) != beforeP + p
        ) revert Insufficient();
    }

    function _split(Order calldata o) private returns (Output memory z) {
        if (block.timestamp > o.until || o.usdNotes == 0 || o.jrNotes == 0 || o.minCash == 0 || o.minSats == 0) {
            revert Invalid();
        }
        (z.usd, z.sr) = _pull(U, o.usdNotes, USD, SR);
        (z.btc, z.jr) = _pull(J, o.jrNotes, BTC, JR);
        if (z.usd < o.minCash) revert Insufficient();
    }

    /// Ceil the pro rata reserve value of each leg. This is NOT an external market price.
    function floorSats(uint256 sr, uint256 jr) public view returns (uint256 floor) {
        (bool ok, bytes memory blob) = address(C).staticcall(abi.encodeWithSignature("systemReserveState()"));
        if (!ok || blob.length < 192) revert Invalid();
        (uint256 ss, uint256 sv,, uint256 js, uint256 jv,) =
            abi.decode(blob, (uint256, uint256, uint256, uint256, uint256, uint256));
        if (sr > 0) {
            if (sv == 0 || ss < sr) revert Invalid();
            floor = Math.mulDiv(sr, sv, ss, Math.Rounding.Ceil);
        }
        if (jr > 0) {
            if (jv == 0 || js < jr) revert Invalid();
            floor += Math.mulDiv(jr, jv, js, Math.Rounding.Ceil);
        }
    }

    function cashOut(Order calldata o, uint256 id) external nonReentrant allowed {
        Bid memory b = bids[id];
        if (b.seller != msg.sender || block.timestamp > b.until) revert Invalid();
        delete bids[id];
        Output memory z = _split(o);
        if (z.jr != b.jr || z.sr != b.sr) revert WrongAsset();
        if (b.sats < floorSats(z.sr, z.jr) || z.btc + b.sats < o.minSats) revert Insufficient();
        _move(SR, address(this), b.buyer, z.sr);
        _move(JR, address(this), b.buyer, z.jr);
        _move(USD, address(this), msg.sender, z.usd);
        _move(BTC, address(this), msg.sender, z.btc + b.sats);
        emit Paid(msg.sender, id, z.usd, z.btc + b.sats, 0);
    }

    /// Explicit two-stage option for R1 crash inventory only. Unknown tranche sets revert.
    function takeBasket(Order calldata o, uint256 minLocked, uint256 maxFeeWad) external nonReentrant allowed {
        if (minLocked == 0 || maxFeeWad >= 1e18) revert Invalid();
        Output memory z = _split(o);
        if (z.sr != 0 || z.jr == 0) revert WrongAsset();
        uint256 p = JR.balanceOf(address(this));
        uint256 a = BTC.balanceOf(address(this));
        uint256 t = TJ.balanceOf(address(this));
        JR.forceApprove(address(C), z.jr);
        (ILocalCtrl.Basket memory s, ILocalCtrl.Basket memory j,, ILocalCtrl.Fee memory fee) = C.redeem2(0, z.jr, 1);
        JR.forceApprove(address(C), 0);
        if (
            fee.total > maxFeeWad || s.amount != 0 || s.tranches.length != 1 || s.tranches[0].amount != 0
                || s.tranches[0].token != 0xB3A67d91E4fc0f498AB220CE2dd33ef9c6fc9930 || j.tranches.length != 1
                || j.tranches[0].token != address(TJ)
        ) revert WrongAsset();
        uint256 locked = j.tranches[0].amount;
        if (
            locked < minLocked || z.btc + j.amount < o.minSats || p != JR.balanceOf(address(this)) + z.jr
                || a + j.amount != BTC.balanceOf(address(this)) || t + locked != TJ.balanceOf(address(this))
        ) revert Insufficient();
        _move(TJ, address(this), msg.sender, locked);
        _move(USD, address(this), msg.sender, z.usd);
        _move(BTC, address(this), msg.sender, z.btc + j.amount);
        emit Paid(msg.sender, 0, z.usd, z.btc + j.amount, locked);
    }

    function collectMature(uint256 n, uint256 minSats, uint256 until) external nonReentrant allowed {
        if (n == 0 || minSats == 0 || block.timestamp < M.maturityDate(ID) || block.timestamp > until) {
            revert Invalid();
        }
        uint256 t = TJ.balanceOf(address(this));
        uint256 a = BTC.balanceOf(address(this));
        _move(TJ, msg.sender, address(this), n);
        TJ.forceApprove(address(M), n);
        uint256 paid = M.redeemMature(ID, false, n);
        TJ.forceApprove(address(M), 0);
        if (paid < minSats || BTC.balanceOf(address(this)) != a + paid || TJ.balanceOf(address(this)) != t) {
            revert Insufficient();
        }
        _move(BTC, address(this), msg.sender, paid);
        emit Paid(msg.sender, 0, 0, paid, 0);
    }
}
