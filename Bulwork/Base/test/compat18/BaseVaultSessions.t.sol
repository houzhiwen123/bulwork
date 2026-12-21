// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

import {PerpBalancer as PB} from "../../src/policy/PerpBalancer.sol";

interface C {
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
}

contract UnitReserve is MockERC20 {
    constructor(string memory name_, uint8 n) MockERC20(name_, name_, n) {}

    function burn(address from, uint256 amt) external {
        _burn(from, amt);
    }

    function reserveData() external view returns (PB.ReserveData memory r) {
        r.underlyingBal = totalSupply();
    }
}

// All tokens and dependencies are synthetic. The two vaults see the same market and wallets.
contract SessionMarket {
    UnitReserve public underlying = new UnitReserve("BTC", 8);
    UnitReserve public usd = new UnitReserve("USD", 6);
    UnitReserve public perpJr = new UnitReserve("JR", 8);
    UnitReserve public perpSr = new UnitReserve("SR", 8);
    uint256 public constant targetPerpJrVM = 1333333333000000000;
    uint256 public constant targetSystemRatio = 3e18;
    uint256 public dr = 11e17;
    uint256 public price = 80000e18;
    uint256 public fee;
    uint256 public fill = 1e18;
    uint256 public cached;

    function params(uint256 d, uint256 p, uint256 f, uint256 part) external {
        dr = d;
        price = p;
        fee = f;
        fill = part;
    }

    bool public noState;
    bool public noDr;

    function breakState(bool flag) external {
        noState = flag;
    }

    function breakDr(bool flag) external {
        noDr = flag;
    }

    function systemReserveState()
        external
        view
        returns (C.SystemState memory s, PB.ReserveData memory, PB.ReserveData memory)
    {
        require(!noState, "system state unavailable");
        s = C.SystemState(C.PerpState(1e8, 1e8, 1e18), C.PerpState(3e8, 3e8, targetPerpJrVM));
        return
            (
                s,
                PB.ReserveData(1e8, new PB.ReserveTrancheData[](0)),
                PB.ReserveData(3e8, new PB.ReserveTrancheData[](0))
            );
    }

    function systemDeviations() external view returns (uint256, uint256) {
        require(!noDr, "system deviations unavailable");
        return (dr, 1e18);
    }

    function computeDRs(C.SystemState memory, uint256, uint256) external view returns (uint256, uint256) {
        return (dr, 1e18);
    }

    function underlyingOracle() external view returns (address) {
        return address(this);
    }

    function getValidPrice() external view returns (uint256) {
        return price;
    }

    function cachePrice() external {
        cached++;
    }

    function resetCache() external {
        cached--;
    }

    function referencePrice(address, address) external view returns (uint256) {
        return price;
    }

    function isHealthy() external pure returns (bool) {
        return true;
    }

    function maxFillable(address, address, uint256 n, uint256) external view returns (uint256, uint256) {
        return (n * fill / 1e18, 0);
    }

    function trade(address sell, address buy, uint256 n) external returns (uint256 out) {
        UnitReserve(sell).transferFrom(msg.sender, address(this), n);
        out = sell == address(usd) ? n * 1e20 / price : n * price / 1e20;
        UnitReserve(buy).mint(msg.sender, out);
    }

    function flashMint2(uint256 a, uint256 b, uint256, uint256)
        external
        returns (uint256, uint256, C.FeePerc memory, C.FeePerc memory)
    {
        underlying.transferFrom(msg.sender, address(this), a + b);
        if (a > 0) perpSr.mint(msg.sender, a);
        if (b > 0) perpJr.mint(msg.sender, b);
        return (a, b, C.FeePerc(fee, 0), C.FeePerc(fee, 0));
    }

    function flashRedeem2(uint256 a, uint256 b, uint256)
        external
        returns (uint256, C.FeePerc memory, C.FeePerc memory)
    {
        if (a > 0) perpSr.burn(msg.sender, a);
        if (b > 0) perpJr.burn(msg.sender, b);
        underlying.mint(msg.sender, a + b);
        return (a + b, C.FeePerc(fee, 0), C.FeePerc(fee, 0));
    }
}

contract BaseVaultSessionsTest is Test {
    address private constant V = address(0x12341111);
    address private constant OTHER = address(0x24682222);
    uint256 private constant START = 1800000000;
    SessionMarket private m;
    UnitReserve private btc;
    UnitReserve private usd;
    UnitReserve private sr;
    UnitReserve private jr;
    bytes32 private transcript;
    uint256 private callbacks;
    bool private isDollar;
    bool private report;

    function setUp() public {
        require(block.chainid == 31337);
        m = new SessionMarket();
        btc = m.underlying();
        usd = m.usd();
        sr = m.perpSr();
        jr = m.perpJr();
        btc.mint(address(this), 1e10);
        usd.mint(address(this), 1e14);
        sr.mint(address(this), 1e10);
        jr.mint(address(this), 1e10);
        btc.approve(V, type(uint256).max);
        usd.approve(V, type(uint256).max);
        sr.approve(V, type(uint256).max);
        jr.approve(V, type(uint256).max);
    }

    function _ref(bool dollar) private returns (bytes memory runtime) {
        string memory endpoint = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(endpoint).length == 0) vm.skip(true, "Read-only Base archive required");
        string memory addr =
            dollar ? "0x10bedf7a3093955e00a87472a1a6df691b797cd8" : "0x98e39b3c657eaa6a65973984378185482997da2e";
        string memory q = string.concat(
            '["', addr, '",{"blockHash":"0x7b8dbdff5b16e22921be2a6f40ea385d7eb0a003af2d0480196ff1a11770beaa"}]'
        );
        runtime = vm.rpc(endpoint, "eth_getCode", q);
        assertEq(
            keccak256(runtime),
            dollar
                ? bytes32(0xa29138d3869545768495255f1a0512b0da30cfbde3f733a60ce83dc188c0a1b4)
                : bytes32(0x7acd4af38903363e9ad2beb0840a11af885af9af4e33f8bb658438b8508eb931)
        );
    }

    function _check(bool dollar, uint256 scenario) private {
        bytes memory ref = _ref(dollar);
        bytes memory local =
            vm.getDeployedCode(dollar ? "Local18Admin.sol:Local18Usd" : "BaseSessionVault.sol:BaseSessionVault");
        uint256 snap = vm.snapshotState();
        vm.etch(V, ref);
        _drive(dollar, scenario);
        bytes32 baseline = transcript;
        assertTrue(vm.revertToState(snap));
        vm.etch(V, local);
        report = true;
        _drive(dollar, scenario);
        assertEq(transcript, baseline, "return data, revert data, transfers, events or balances differ");
    }

    function _record(bytes memory callData, bool success) private {
        vm.recordLogs();
        (bool ok, bytes memory out) = V.call(callData);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        if (ok != success) {
            emit log_bytes(callData);
            emit log_bytes(out);
        }
        assertEq(ok, success, "unexpected outcome");
        if (!ok) assertGt(out.length, 3);
        bytes32 events;
        if (ok) {
            for (uint256 j; j < logs.length; j++) {
                events = keccak256(abi.encode(events, logs[j].emitter, logs[j].topics, logs[j].data));
            }
        }
        transcript = keccak256(
            abi.encode(
                transcript,
                callData,
                ok,
                out,
                events,
                btc.balanceOf(V),
                usd.balanceOf(V),
                sr.balanceOf(V),
                jr.balanceOf(V),
                callbacks,
                m.cached()
            )
        );
        if (report && ok) emit log_named_bytes32(isDollar ? "USD_OK" : "JR_OK", bytes32(bytes4(callData)));
    }

    function _ok(bytes memory data) private {
        _record(data, true);
    }

    function _bad(bytes memory data) private {
        _record(data, false);
    }

    function _r(string memory sig) private {
        _ok(abi.encodeWithSignature(sig));
    }

    function _readAll() private {
        _r("MINIMUM_LIQUIDITY()");
        _r("ONE()");
        _r("decimals()");
        _r("eqDRRange()");
        _r("getTVL()");
        _r("keeper()");
        _r("name()");
        _r("owner()");
        _r("paused()");
        _r("perpController()");
        _r("rebalanceCapacity()");
        _r("rebalanceFreqSec()");
        _r("rebalanceOffsetSec()");
        _r("sessionCapacity()");
        _r("sessionIsMintingPerp()");
        _r("symbol()");
        _r("targetDR()");
        _r("totalSupply()");
        _r("underlying()");
        _r("underlyingBalance()");
        _r("underlyingUnitAmt()");
        if (isDollar) {
            _r("activeRebalanceDelaySec()");
            _r("dexStrategy()");
            _r("maxAcceptableTerms()");
            _r("maxDeploymentVelocityPerc()");
            _r("maxFlashMintFeePerc()");
            _r("maxFlashRedeemFeePerc()");
            _r("maxUnderlyingDeviationPerc()");
            _r("maxUsdDeviationPerc()");
            _r("minOpUsdVal()");
            _r("oracleDeviationPerc()");
            _r("perpSr()");
            _r("perpSrBalance()");
            _r("sessionBudgetUsdVal()");
            _r("sessionOpenedAtSec()");
            _r("usd()");
            _r("usdBalance()");
            _r("usdOracle()");
            _r("usdUnitAmt()");
        } else {
            _r("computeRebalanceAmount()");
            _r("isPerpSrVault()");
            _r("lastRebalanceTimestampSec()");
            _r("maxFlashFeePerc()");
            _r("minRebalanceVal()");
            _r("mintsAboveTarget()");
            _r("perp()");
            _r("perpBalance()");
            _r("sessionBudgetUnderlying()");
        }
        _ok(abi.encodeWithSignature("balanceOf(address)", address(this)));
        _ok(abi.encodeWithSignature("allowance(address,address)", address(this), OTHER));
        if (isDollar) _ok(abi.encodeWithSignature("isSwapper(address)", address(this)));
    }

    function _setup(bool dollar) private {
        isDollar = dollar;
        vm.warp(START);
        if (dollar) {
            _ok(abi.encodeWithSignature("init(string,string,address,address,address)", "USD", "D", usd, m, m));
            _ok(abi.encodeWithSignature("updateSwapper(address,bool)", address(this), true));
            _ok(abi.encodeWithSignature("updateSwapper(address,bool)", address(0), true));
            _ok(abi.encodeWithSignature("updateSwapper(address,bool)", address(0), false));
            _ok(abi.encodeWithSignature("updateDexStrategy(address)", m));
            _ok(abi.encodeWithSignature("updateOracleDeviationPerc(int64)", int64(1e16)));
            _ok(abi.encodeWithSignature("updateSessionParams(uint32,uint32,uint32,uint64)", 28800, 3600, 1800, 33e16));
            _ok(abi.encodeWithSignature("updateOpLimits(uint128,uint64,uint64)", 250e18, 5e15, 5e15));
            _ok(abi.encodeWithSignature("updateHealthCheckParams(address,uint64,uint64)", address(0), 5e15, 5e16));
        } else {
            _ok(
                abi.encodeWithSignature(
                    "init(string,string,address,address,bool,bool)", "BTC", "B", btc, m, false, false
                )
            );
            _ok(abi.encodeWithSignature("updateRebalanceTimingParams(uint32,uint32)", 28800, 2400));
            _ok(abi.encodeWithSignature("updateMinRebalanceAmt(uint128)", 100000));
            _ok(abi.encodeWithSignature("updateMaxFlashFeePerc(uint64)", 5e15));
        }
        _ok(abi.encodeWithSignature("updateKeeper(address)", address(this)));
        _ok(abi.encodeWithSignature("updateTargetDR(uint96,(uint96,uint96))", 1e18, 99e16, 101e16));
        _ok(abi.encodeWithSignature("initDeposit(uint256)", dollar ? uint256(80000e6) : uint256(1e8)));
        if (dollar) sr.mint(V, 5e7);
        else jr.mint(V, 5e7);
    }

    function _tokenCalls() private {
        _ok(abi.encodeWithSignature("computeMintAmt(uint256,uint256)", 93, 46));
        _ok(abi.encodeWithSignature("computeMintAmt(uint256,uint256)", 1, 0));
        _ok(abi.encodeWithSignature("deposit(uint256,uint256)", 1e7, 8e6));
        _ok(abi.encodeWithSignature("computeRedemptionAmts(uint256)", 1e14));
        _ok(abi.encodeWithSignature("redeem(uint256)", 1e14));
        _ok(abi.encodeWithSignature("redeem(uint256)", 1));
        _ok(abi.encodeWithSignature("approve(address,uint256)", address(this), 100));
        _ok(abi.encodeWithSignature("transfer(address,uint256)", OTHER, 11));
        _ok(abi.encodeWithSignature("transferFrom(address,address,uint256)", address(this), OTHER, 22));
        _ok(abi.encodeWithSignature("burnFrom(address,uint256)", address(this), 10));
        _ok(abi.encodeWithSignature("burn(uint256)", 11));
        _r("pause()");
        _bad(abi.encodeWithSignature("rebalance(uint256)", uint256(5e17)));
        _r("unpause()");
        _ok(abi.encodeWithSignature("transferOwnership(address)", address(this)));
        _r("renounceOwnership()");
    }

    function _set(uint256 dr, uint256 fee, uint256 fill) private {
        m.params(dr, 80000e18, fee, fill);
    }

    function _piece(uint256 f) private pure returns (bytes memory) {
        return abi.encodeWithSignature("rebalance(uint256)", f);
    }

    function _ticket(bool buy, uint256 sats, uint256 dollars, bytes memory data) private view returns (bytes memory) {
        return abi.encodeWithSignature(
            "swap(address,address,uint256,uint256,bytes)",
            buy ? btc : usd,
            buy ? usd : btc,
            buy ? sats : dollars,
            buy ? dollars : sats,
            data
        );
    }

    function onSwap(bytes calldata ticket) external {
        require(msg.sender == V && keccak256(ticket) == keccak256(bytes("settle")), "callback");
        callbacks++;
    }

    function _drive(bool dollar, uint256 scenario) private {
        _setup(dollar);
        if (scenario >= 30) {
            _moneyProbe(dollar, scenario);
        } else if (scenario == 0) {
            _readAll();
            _tokenCalls();
        } else if (scenario == 1 || scenario == 2) {
            _set(scenario == 1 ? 9e17 : 11e17, 0, 6e17);
            _ok(_piece(4e17));
            _readAll();
            _ok(_piece(5e17));
            _readAll();
            _set(scenario == 2 ? 9e17 : 11e17, 0, 1e18);
            _bad(_piece(5e17));
            _r("sessionCapacity()");
            vm.warp(START + 28800);
            _r("rebalance()");
            _readAll();
        } else if (scenario == 3) {
            _bad(_piece(0));
            _bad(_piece(1e18 + 1));
            _bad(_piece(1));
            _set(101e16, 0, 1e18);
            _bad(_piece(5e17));
            _set(99e16, 0, 1e18);
            _bad(_piece(5e17));
            _set(11e17, 5e15 + 1, 1e18);
            _bad(_piece(5e17));
            _set(11e17, 5e15, 1e18);
            _ok(_piece(5e17));
            _readAll();
        } else if (scenario == 4) {
            for (uint256 i; i < 3; i++) {
                int64 dev = i == 0 ? int64(1e16) : (i == 1 ? int64(0) : int64(-1e16));
                _ok(abi.encodeWithSignature("updateOracleDeviationPerc(int64)", dev));
                m.params(11e17, 45123_987654321012345678, 0, 1e18);
                for (uint256 j; j <= 5; j++) {
                    uint256 amt = j == 0 ? 0 : (j == 1 ? 1 : j * 100003);
                    _ok(abi.encodeWithSignature("buyUnderlyingTerms(uint256)", amt));
                    _ok(abi.encodeWithSignature("sellUnderlyingTerms(uint256)", amt));
                    _ok(
                        abi.encodeWithSignature(
                            "isAcceptable((address,address,uint256,uint256))", usd, btc, amt * 451, amt
                        )
                    );
                    _ok(
                        abi.encodeWithSignature(
                            "isAcceptable((address,address,uint256,uint256))", btc, usd, amt, amt * 451
                        )
                    );
                }
                _r("maxAcceptableTerms()");
            }
        } else if (scenario == 5 || scenario == 6) {
            bool buy = scenario == 5;
            _set(buy ? 11e17 : 9e17, 0, 1e18);
            _bad(_ticket(buy, 1e6, 800e6, bytes("fail")));
            _bad(_ticket(buy, 1e6, buy ? 808e6 + 1 : 792e6 - 1, bytes("settle")));
            _bad(_ticket(buy, 10000, 8e6, bytes("settle")));
            _ok(_ticket(buy, 1e6, buy ? 808e6 : 792e6, bytes("settle")));
            _ok(_ticket(buy, 1e6, 800e6, bytes("")));
            assertEq(callbacks, 1);
            _readAll();
        } else if (scenario == 7) {
            _set(1e18, 0, 1e18);
            btc.mint(V, 312499);
            _bad(abi.encodeWithSignature("upkeep()"));
            btc.mint(V, 1);
            _r("upkeep()");
            _readAll();
            _set(11e17, 0, 1e18);
            btc.mint(V, 5e5);
            _r("upkeep()");
            _readAll();
        } else if (scenario == 8) {
            uint256 start = START / 28800 * 28800 + 3600;
            vm.warp(start + 1799);
            _bad(_piece(1e18));
            vm.warp(start + 1800);
            _ok(_piece(1e18));
            _bad(abi.encodeWithSignature("updateSessionParams(uint32,uint32,uint32,uint64)", 10, 0, 10, 1e18));
            _readAll();
        } else if (scenario == 10) {
            btc.mint(V, 328961);
            uint256 before = btc.balanceOf(address(this));
            _r("getTVL()");
            _ok(abi.encodeWithSignature("computeRedemptionAmts(uint256)", 40000e18));
            _ok(abi.encodeWithSignature("redeem(uint256)", 40000e18));
            assertEq(btc.balanceOf(V), 328961);
            assertEq(btc.balanceOf(address(this)), before);
            _readAll();
        } else if (scenario == 11) {
            // Empty the window budget with the first fill. A new deposit cannot reopen it.
            jr.burn(V, jr.balanceOf(V));
            _set(5e17, 0, 1e18);
            _r("rebalance()");
            btc.mint(V, 2e7);
            _bad(_piece(1e18));
            vm.warp(START + 2399);
            _bad(_piece(1e18));
            vm.warp(START + 2400);
            _ok(_piece(1e18));
            _readAll();
        } else if (scenario == 12) {
            _ok(abi.encodeWithSignature("updateSessionParams(uint32,uint32,uint32,uint64)", 28800, 3600, 1800, 1e16));
            _ok(_ticket(true, 1e6, 800e6, bytes("settle")));
            _bad(_ticket(true, 1e6, 800e6, bytes("settle")));
            _r("sessionCapacity()");
            _ok(_ticket(true, 5e5, 400e6, bytes("settle")));
            _bad(_piece(1e18));
            _readAll();
        } else if (scenario == 13) {
            m.params(1059141948401751339, 45557897356270000000000, 0, 1e18);
            uint256[5] memory inputs = [uint256(0), 1, 100003, 10000000, 12345678];
            for (uint256 i; i < 5; i++) {
                _ok(abi.encodeWithSignature("buyUnderlyingTerms(uint256)", inputs[i]));
                _ok(abi.encodeWithSignature("sellUnderlyingTerms(uint256)", inputs[i]));
            }
        } else if (scenario == 9) {
            _set(5e17, 0, 1e18);
            _r("rebalance()");
            _readAll();
            _bad(_piece(1e18));
            vm.warp(START + 28800);
            _r("sessionCapacity()");
        }
        assertEq(m.cached(), 0);
    }

    function _moneyProbe(bool dollar, uint256 scenario) private {
        uint256 amount = UnitReserve(V).balanceOf(address(this));
        address cash = dollar ? address(usd) : address(btc);
        address part = dollar ? address(sr) : address(jr);
        if (scenario == 30) m.params(5e17, 800e18, 1e18, 0);
        if (scenario == 31) m.params(19e17, 800000e18, 1e18, 0);
        if (scenario == 32) m.params(1e18, 0, 1e18, 0);
        if (scenario == 33) {
            m.params(1e18, 8000e18, 1e18, 0);
            vm.warp(START + 28 days);
        }
        if (scenario == 34) UnitReserve(cash).burn(V, UnitReserve(cash).balanceOf(V));
        if (scenario == 35) UnitReserve(part).burn(V, UnitReserve(part).balanceOf(V));
        if (scenario == 36) {
            UnitReserve(part).burn(V, UnitReserve(part).balanceOf(V) - 1);
            UnitReserve(cash).burn(V, UnitReserve(cash).balanceOf(V) - 1);
        }
        if (scenario == 37) m.breakState(true);
        if (scenario == 38) {
            _r("pause()");
            _bad(abi.encodeWithSignature("redeem(uint256)", amount));
            assertEq(UnitReserve(V).balanceOf(address(this)), amount);
            _r("unpause()");
        }
        if (scenario == 39) {
            btc.mint(V, 328961);
            m.params(12e17, 800e18, 1e18, 0);
        }
        _ok(abi.encodeWithSignature("computeRedemptionAmts(uint256)", amount));
        _ok(abi.encodeWithSignature("redeem(uint256)", 1));
        assertEq(UnitReserve(V).balanceOf(address(this)), amount);
        _ok(abi.encodeWithSignature("redeem(uint256)", amount));
        assertEq(UnitReserve(V).balanceOf(address(this)), scenario == 36 ? amount : 0);
        transcript = keccak256(
            abi.encode(
                transcript,
                UnitReserve(V).totalSupply(),
                UnitReserve(V).balanceOf(address(this)),
                btc.balanceOf(address(this)),
                usd.balanceOf(address(this)),
                sr.balanceOf(address(this)),
                jr.balanceOf(address(this))
            )
        );
        if (report) emit log_named_uint("remaining user notes", UnitReserve(V).balanceOf(address(this)));
    }

    function testOnlyReferenceEntrypoints() public {
        vm.etch(V, vm.getDeployedCode("Local18Admin.sol:Local18Usd"));
        _setup(true);
        (bool ok, bytes memory reason) =
            V.call(abi.encodeWithSignature("redeemInKind(uint256,uint256,uint256,uint256)", 10, 0, 0, 0));
        assertFalse(ok);
        assertEq(reason.length, 0);
        (ok, reason) = V.call(abi.encodeWithSignature("swap(address,address,uint256,uint256)", usd, btc, 1, 1));
        assertFalse(ok);
        assertEq(reason.length, 0);
    }

    function _observe(bool dollar) private {
        _setup(dollar);
        assertEq(btc.allowance(V, address(m)), type(uint256).max);
        assertEq((dollar ? sr : jr).allowance(V, address(m)), type(uint256).max);
        emit log_named_uint("BTC allowance at setup", btc.allowance(V, address(m)));
        emit log_named_uint("perp allowance at setup", (dollar ? sr : jr).allowance(V, address(m)));
        _set(dollar ? 11e17 : 9e17, 0, 1e18);
        _ok(_piece(4e17));
        emit log_named_uint("BTC allowance after rebalance", btc.allowance(V, address(m)));
        emit log_named_uint("USD allowance after rebalance", usd.allowance(V, address(m)));
        assertEq(btc.allowance(V, address(m)), type(uint256).max);
        if (dollar) assertEq(usd.allowance(V, address(m)), type(uint256).max);
        m.breakState(true);
        _tryRead("controller unavailable TVL", abi.encodeWithSignature("getTVL()"));
        _tryRead("controller unavailable mint", abi.encodeWithSignature("computeMintAmt(uint256,uint256)", 1e7, 8e6));
        m.breakState(false);
        m.breakDr(true);
        _tryRead("alternative DR getter offline", abi.encodeWithSignature("rebalanceCapacity()"));
        m.breakDr(false);
        UnitReserve cash = dollar ? usd : btc;
        UnitReserve token = dollar ? sr : jr;
        cash.burn(V, cash.balanceOf(V));
        token.burn(V, token.balanceOf(V));
        _tryRead("no reserves mint", abi.encodeWithSignature("computeMintAmt(uint256,uint256)", 1e7, 8e6));
    }

    function _tryRead(string memory label, bytes memory data) private {
        (bool ok, bytes memory out) = V.staticcall(data);
        transcript = keccak256(abi.encode(transcript, data, ok, out));
        emit log_named_string(label, ok ? "OK" : "REVERT");
        if (ok && out.length >= 32) emit log_named_uint("first result", abi.decode(out, (uint256)));
        if (!ok) emit log_named_bytes("failure", out);
    }

    function _both(bool dollar) private {
        bytes memory ref = _ref(dollar);
        bytes memory local =
            vm.getDeployedCode(dollar ? "Local18Admin.sol:Local18Usd" : "BaseSessionVault.sol:BaseSessionVault");
        uint256 snap = vm.snapshotState();
        vm.etch(V, ref);
        emit log("2Factor");
        _observe(dollar);
        bytes32 expected = transcript;
        assertTrue(vm.revertToState(snap));
        vm.etch(V, local);
        emit log("local");
        _observe(dollar);
        assertEq(transcript, expected);
    }

    function testObserveUSD() public {
        _both(true);
    }

    function testObserveJR() public {
        _both(false);
    }

    function testExitUSDCrash99() public {
        _check(true, 30);
    }

    function testExitJRCrash99() public {
        _check(false, 30);
    }

    function testExitUSDRise900() public {
        _check(true, 31);
    }

    function testExitJRRise900() public {
        _check(false, 31);
    }

    function testExitUSDZeroPrice() public {
        _check(true, 32);
    }

    function testExitJRZeroPrice() public {
        _check(false, 32);
    }

    function testExitUSDDay28() public {
        _check(true, 33);
    }

    function testExitJRDay28() public {
        _check(false, 33);
    }

    function testExitUSDPerpOnly() public {
        _check(true, 34);
    }

    function testExitJRPerpOnly() public {
        _check(false, 34);
    }

    function testExitUSDCashOnly() public {
        _check(true, 35);
    }

    function testExitJRCashOnly() public {
        _check(false, 35);
    }

    function testExitUSDBothDust() public {
        _check(true, 36);
    }

    function testExitJRBothDust() public {
        _check(false, 36);
    }

    function testExitUSDUnavailableState() public {
        _check(true, 37);
    }

    function testExitJRUnavailableState() public {
        _check(false, 37);
    }

    function testExitUSDPauseUnpause() public {
        _check(true, 38);
    }

    function testExitJRPauseUnpause() public {
        _check(false, 38);
    }

    function testExitUSDExtraBtc() public {
        _check(true, 39);
    }

    function testExitJRExtraBtc() public {
        _check(false, 39);
    }

    function testJRPublicAndDeposits() public {
        _check(false, 0);
    }

    function testUSDPublicAndDeposits() public {
        _check(true, 0);
    }

    function testJRMintThenReverse() public {
        _check(false, 1);
    }

    function testJRRedeemThenReverse() public {
        _check(false, 2);
    }

    function testUSDRedeemThenReverse() public {
        _check(true, 1);
    }

    function testUSDMintThenReverse() public {
        _check(true, 2);
    }

    function testJRBoundsAndRollback() public {
        _check(false, 3);
    }

    function testUSDBoundsAndRollback() public {
        _check(true, 3);
    }

    function testUSDQuotes() public {
        _check(true, 4);
    }

    function testUSDCallbackBuy() public {
        _check(true, 5);
    }

    function testUSDCallbackSell() public {
        _check(true, 6);
    }

    function testUSDUpkeep() public {
        _check(true, 7);
    }

    function testUSDDelay() public {
        _check(true, 8);
    }

    function testJRCashCap() public {
        _check(false, 9);
    }

    function testUSDIdleLeftByTwoAssetRedemption() public {
        _check(true, 10);
    }

    function testJRWindowExhaustionAndReset() public {
        _check(false, 11);
    }

    function testUSDSessionBudgetBoundary() public {
        _check(true, 12);
    }

    function testUSDObservedQuoteAmounts() public {
        _check(true, 13);
    }

    function testLocalThreeAssetExitProtectsMinimum() public {
        // Extension remains available only on the generic experimental vault.
        vm.etch(V, vm.getDeployedCode("UsdVault.sol:UsdVault"));
        _ok(abi.encodeWithSignature("init(string,string,address,address,address)", "USD", "D", usd, m, m));
        _ok(abi.encodeWithSignature("initDeposit(uint256)", 80000e6));
        sr.mint(V, 5e7);
        btc.mint(V, 328961);
        uint256 before = btc.balanceOf(address(this));
        _bad(abi.encodeWithSignature("redeemInKind(uint256,uint256,uint256,uint256)", 40000e18, 40000e6, 25e6, 164481));
        assertEq(btc.balanceOf(V), 328961);
        _ok(abi.encodeWithSignature("redeemInKind(uint256,uint256,uint256,uint256)", 40000e18, 40000e6, 25e6, 164480));
        assertEq(btc.balanceOf(V), 164481);
        assertEq(btc.balanceOf(address(this)) - before, 164480);
    }
}
