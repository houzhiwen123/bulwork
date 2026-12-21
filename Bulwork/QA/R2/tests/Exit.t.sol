// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;
import {LocalExit} from "../local18/LocalExit.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface Vm {
    function startPrank(address) external;
    function stopPrank() external;
    function prank(address) external;
    function warp(uint256) external;
    function expectRevert(bytes4) external;
}

contract ExitTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant ALICE = 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;
    address constant BUYER = 0x70997970C51812dc3A010C7d01b50e0d17dc79C8;
    IERC20 constant U = IERC20(0x5bD7187A61aBbFA0305a406721E20D2a2A5672fa);
    IERC20 constant J = IERC20(0x4aB56f1551cA5C363a46AFD6a1e078bD60Ab11A6);
    IERC20 constant USD = IERC20(0x73e4Ea4161a844B8b857D9ffa8f8498324905121);
    IERC20 constant BTC = IERC20(0x6b182f1488E8EfEb2Eb298155ed5Bd7FF8A14042);
    IERC20 constant SR = IERC20(0x22fe506a68E8965F6e3f4FD9ff0F39d093a27B53);
    IERC20 constant JR = IERC20(0x76E3BE981B98A2de7e83622a2E696C778ba98429);
    IERC20 constant TJ = IERC20(0x801eA55226500767c17f2ECad781874D36c58f63);
    LocalExit e;
    LocalExit.Order o;
    uint256 sr;
    uint256 jr;
    uint256 due;
    uint256 cash;
    uint256 btc;
    uint256 beforeCash;
    uint256 beforeBTC;
    bool crash;
    event log_named_uint(string key, uint256 val);

    function setUp() public {
        require(block.chainid == 31337);
        crash = block.number == 741;
        require(crash || block.number == 755);
        e = new LocalExit();
        (cash, btc, sr, jr) = crash
            ? (uint256(2501921232), uint256(9039999), uint256(0), uint256(9039999))
            : (uint256(158957477), uint256(9220175), uint256(123344078591), uint256(9220175));
        due = e.floorSats(sr, jr);
        if (crash) require(due == 86, "floor");
        o = LocalExit.Order(U.balanceOf(ALICE), J.balanceOf(ALICE), cash, btc + due, block.timestamp + 150);
        beforeCash = USD.balanceOf(ALICE);
        beforeBTC = BTC.balanceOf(ALICE);
        vm.startPrank(ALICE);
        U.approve(address(e), o.usdNotes);
        J.approve(address(e), o.jrNotes);
        vm.stopPrank();
    }

    function bid(uint256 n, uint256 amount) internal returns (uint256 id) {
        vm.startPrank(BUYER);
        BTC.approve(address(e), amount);
        id = e.fund(ALICE, sr, n, amount, block.timestamp + 100);
        vm.stopPrank();
    }

    function unchanged() internal view {
        require(U.balanceOf(ALICE) == o.usdNotes && J.balanceOf(ALICE) == o.jrNotes);
        require(BTC.balanceOf(ALICE) == beforeBTC && USD.balanceOf(ALICE) == beforeCash);
    }

    function testFullCashAndNoRepeat() public {
        uint256 oldJR = JR.balanceOf(BUYER);
        uint256 oldSR = SR.balanceOf(BUYER);
        uint256 oldBTC = BTC.balanceOf(BUYER);
        uint256 id = bid(jr, due);
        vm.prank(ALICE);
        e.cashOut(o, id);
        require(
            BTC.balanceOf(BUYER) + due == oldBTC && JR.balanceOf(BUYER) == oldJR + jr
                && SR.balanceOf(BUYER) == oldSR + sr
        );
        require(BTC.balanceOf(ALICE) == beforeBTC + btc + due && USD.balanceOf(ALICE) == beforeCash + cash);
        require(
            U.balanceOf(ALICE) == 0 && J.balanceOf(ALICE) == 0 && JR.balanceOf(ALICE) == 0 && SR.balanceOf(ALICE) == 0
        );
        require(
            BTC.balanceOf(address(e)) == 0 && USD.balanceOf(address(e)) == 0 && JR.balanceOf(address(e)) == 0
                && SR.balanceOf(address(e)) == 0
        );
        emit log_named_uint("USDC raw", cash);
        emit log_named_uint("test sats including buyer", btc + due);
        emit log_named_uint("buyer paid", due);
        vm.expectRevert(LocalExit.Invalid.selector);
        vm.prank(ALICE);
        e.cashOut(o, id);
    }

    function testNoBuyerNoBurn() public {
        vm.expectRevert(LocalExit.Invalid.selector);
        vm.prank(ALICE);
        e.cashOut(o, 0);
        unchanged();
    }

    function testUnderfundedNoBurn() public {
        uint256 id = bid(jr, due - 1);
        o.minSats = 1;
        vm.expectRevert(LocalExit.Insufficient.selector);
        vm.prank(ALICE);
        e.cashOut(o, id);
        unchanged();
    }

    function testQuantityMismatch() public {
        uint256 id = bid(jr - 1, due);
        vm.expectRevert(LocalExit.WrongAsset.selector);
        vm.prank(ALICE);
        e.cashOut(o, id);
        unchanged();
    }

    function testBoundToHolder() public {
        uint256 id = bid(jr, due);
        vm.expectRevert(LocalExit.Invalid.selector);
        vm.prank(BUYER);
        e.cashOut(o, id);
        unchanged();
    }

    function testMinima() public {
        uint256 id = bid(jr, due);
        o.minCash++;
        vm.expectRevert(LocalExit.Insufficient.selector);
        vm.prank(ALICE);
        e.cashOut(o, id);
        unchanged();
        o.minCash--;
        o.minSats++;
        vm.expectRevert(LocalExit.Insufficient.selector);
        vm.prank(ALICE);
        e.cashOut(o, id);
        unchanged();
        o.minSats = 0;
        vm.expectRevert(LocalExit.Invalid.selector);
        vm.prank(ALICE);
        e.cashOut(o, id);
        unchanged();
    }

    function testExpiryAndRefund() public {
        uint256 b = BTC.balanceOf(BUYER);
        uint256 id = bid(jr, due);
        vm.expectRevert(LocalExit.Invalid.selector);
        vm.prank(BUYER);
        e.refund(id);
        vm.warp(block.timestamp + 101);
        vm.expectRevert(LocalExit.Invalid.selector);
        vm.prank(ALICE);
        e.cashOut(o, id);
        unchanged();
        vm.prank(BUYER);
        e.refund(id);
        require(BTC.balanceOf(BUYER) == b);
        vm.expectRevert(LocalExit.Invalid.selector);
        vm.prank(BUYER);
        e.refund(id);
    }

    function testNoBuyerBasket() public {
        o.minSats = btc + 73;
        if (!crash) {
            vm.expectRevert(LocalExit.WrongAsset.selector);
            vm.prank(ALICE);
            e.takeBasket(o, 1, 5e16);
            unchanged();
            return;
        }
        vm.expectRevert(LocalExit.WrongAsset.selector);
        vm.prank(ALICE);
        e.takeBasket(o, 2811289, 0);
        unchanged();
        vm.expectRevert(LocalExit.Insufficient.selector);
        vm.prank(ALICE);
        e.takeBasket(o, 2811290, 1e17);
        unchanged();
        uint256 base = TJ.balanceOf(ALICE);
        vm.prank(ALICE);
        e.takeBasket(o, 2811289, 1e17);
        require(
            TJ.balanceOf(ALICE) == base + 2811289 && BTC.balanceOf(ALICE) == beforeBTC + btc + 73
                && USD.balanceOf(ALICE) == beforeCash + cash
        );
        require(U.balanceOf(ALICE) == 0 && J.balanceOf(ALICE) == 0 && JR.balanceOf(ALICE) == 0);
        vm.startPrank(ALICE);
        TJ.approve(address(e), 2811289);
        vm.expectRevert(LocalExit.Invalid.selector);
        e.collectMature(2811289, 1, 1802372800);
        vm.warp(1802372401);
        vm.expectRevert(LocalExit.Insufficient.selector);
        e.collectMature(2811289, 9, 1802372800);
        require(TJ.balanceOf(ALICE) == base + 2811289);
        e.collectMature(2811289, 8, 1802372800);
        require(TJ.balanceOf(ALICE) == base && BTC.balanceOf(ALICE) == beforeBTC + btc + 81);
        vm.stopPrank();
        emit log_named_uint("pending bond JR units", 2811289);
        emit log_named_uint("synthetic maturity extra sats", 8);
    }

    function setPrice(uint256 usd) internal {
        vm.prank(address(0xA11CE));
        (bool ok,) = address(0x55EB3F05725579313D96873983F9d1b00196629c)
            .call(abi.encodeWithSelector(bytes4(0x91b7f5ed), usd * 1e18));
        require(ok);
    }

    function testNoCrossSubsidyTwoBids() public {
        uint256 id1 = bid(jr, due);
        uint256 id2 = bid(jr, due + 1);
        vm.prank(ALICE);
        e.cashOut(o, id2);
        require(BTC.balanceOf(address(e)) == due);
        require(BTC.balanceOf(ALICE) == beforeBTC + btc + due + 1);
        vm.warp(block.timestamp + 101);
        vm.prank(BUYER);
        e.refund(id1);
        require(BTC.balanceOf(address(e)) == 0);
    }

    function testPauseCannotLockRefund() public {
        uint256 b = BTC.balanceOf(BUYER);
        uint256 id = bid(jr, due);
        vm.prank(address(0xA11CE));
        (bool ok,) = address(0x00490D1AE862AAa4a202AB920d709905738eA519)
            .call(abi.encodeWithSignature("pauseUserOps(bool)", true));
        require(ok);
        vm.expectRevert(LocalExit.Invalid.selector);
        vm.prank(ALICE);
        e.cashOut(o, id);
        unchanged();
        vm.warp(block.timestamp + 101);
        vm.prank(BUYER);
        e.refund(id);
        require(BTC.balanceOf(BUYER) == b);
    }

    function testStress44500() public {
        setPrice(44500);
        uint256 amount = e.floorSats(sr, jr);
        uint256 id = bid(jr, amount);
        o.minSats = btc + amount;
        vm.prank(ALICE);
        e.cashOut(o, id);
        require(BTC.balanceOf(ALICE) == beforeBTC + btc + amount && USD.balanceOf(ALICE) == beforeCash + cash);
        emit log_named_uint("stress 44500 buyer sats", amount);
    }

    function testZeroPrice() public {
        uint256 id = bid(jr, due);
        setPrice(0);
        vm.prank(ALICE);
        (bool ok,) = address(e).call(abi.encodeCall(e.cashOut, (o, id)));
        require(!ok, "zero oracle accepted");
        unchanged();
    }

    function testStaleQuoteRepricing() public {
        uint256 id = bid(jr, due);
        setPrice(crash ? 80000 : 42000);
        require(e.floorSats(sr, jr) > due);
        vm.expectRevert(LocalExit.Insufficient.selector);
        vm.prank(ALICE);
        e.cashOut(o, id);
        unchanged();
    }

    function testMaturityDownsideOrSeparateGuard() public {
        o.minSats = btc + 73;
        if (!crash) {
            // An SR position must not enter the single-tranche path.
            vm.expectRevert(LocalExit.WrongAsset.selector);
            vm.prank(ALICE);
            e.takeBasket(o, 1, 1e17);
            unchanged();
            return;
        }
        vm.prank(ALICE);
        e.takeBasket(o, 2811289, 1e17);
        uint256 t = TJ.balanceOf(ALICE);
        uint256 b = BTC.balanceOf(ALICE);
        vm.warp(1802372401);
        setPrice(25000);
        vm.startPrank(ALICE);
        TJ.approve(address(e), 2811289);
        (bool ok, bytes memory reason) = address(e).call(abi.encodeCall(e.collectMature, (2811289, 1, 1802372800)));
        require(bytes4(reason) == LocalExit.Insufficient.selector, "identify maturity failure");
        require(!ok, "positive redemption still possible at this price");
        require(TJ.balanceOf(ALICE) == t && BTC.balanceOf(ALICE) == b, "failed redemption burned an asset");
        vm.stopPrank();
    }
}
