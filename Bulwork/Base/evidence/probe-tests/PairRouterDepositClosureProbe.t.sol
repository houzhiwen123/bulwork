// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockERC20} from "../../test/mocks/MockERC20.sol";

/// @notice Bounded, read-only public-Base probes for the three unresolved
/// PairRouter deposit questions.  The first two tests execute target bytecode
/// only at the original transaction pre-state.  The final test is explicitly
/// SYNTHETIC-FORK: it deploys the target USD Vault implementation locally with
/// local mocks solely to ask whether a nonzero direct deposit reads health.
contract PairRouterDepositClosureProbe is Test {
    bytes4 private constant DEPOSIT_SELECTOR = 0x0176cb45;
    bytes4 private constant INVALID_PARAM_DEFN = 0xd126d255;

    bytes32 private constant TX_HASH = 0x9332e8818524e3e791f77877df8e1bfca3017483af3aaeaf017ca12c641456f7;
    bytes32 private constant DUAL_INPUT_TX_HASH =
        0x32132f8b4bac7260ff0f7948c55b2eb6de167777b07ae946a7b2e8e466ced4ac;
    address private constant USER = 0xd7dAAA0648d72AFd2470e5B68B3Cf1c9Fd88c92b;
    address private constant DUAL_INPUT_USER = 0x5d13C850F3E8eB925B8aB73155b8d8b610e16E5a;
    address private constant ROUTER = 0x97c521D21468022E205d8A57b2fcaeE33d6714d6;
    address private constant USD_VAULT = 0xe356D1Ed9AD82cCc79E70F50aBCE08057e8d75F3;
    address private constant JR_VAULT = 0xebEe489B84C1b3408838A87A691A4370aED139DB;
    address private constant STRATEGY = 0xE0fC0566ADCD6b83149874619A1FAFdF3345144f;
    address private constant CONTROLLER = 0x682F3a053B0260daD4EbEee3924B1618B330A200;
    address private constant CBBTC = 0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf;
    address private constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address private constant PERP_SR = 0x4be28E7597A928835245a10E9161E0c44687b70b;
    address private constant PERP_JR = 0x8cd04668292dC32F519972495C179E4f02C0e8AB;
    address private constant TARGET_USD_VAULT_IMPLEMENTATION = 0xF85EE52a320F2B8CF4E670cd40D8218519FDaACF;

    struct DepositArgs {
        address usdVault;
        address underlyingVault;
        address strategy;
        uint256 usdIn;
        uint256 underlyingIn;
        uint256 usdToTrade;
        uint256 underlyingToTrade;
        uint256 srUnderlyingIn;
        uint256 jrUnderlyingIn;
        uint256 minUsdNotes;
        uint256 minUnderlyingNotes;
        uint256 minSubDr;
        uint256 maxSubDr;
        uint256 minVmDr;
        uint256 maxVmDr;
        bool healthCheck;
    }

    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_RPC_URL", string("https://mainnet.base.org")), TX_HASH);
    }

    /// @dev This is intentionally a small discriminating matrix, not a scan.
    /// Each attempt begins at the identical historical pre-state and no target
    /// balance, allowance, or storage word is manufactured.
    function testProbeUsdToTradeCannotExceedUsdInputAndIsAtomic() public {
        uint256[8] memory values = [uint256(0), 1, 5, 6, 3_671, 3_672, 4_059, 4_060];
        for (uint256 i; i < values.length; ++i) {
            uint256 snapshot = vm.snapshot();
            DepositArgs memory args = _historicalArgs();
            args.usdToTrade = values[i];
            bytes32 beforeState = _fingerprint();
            (bool ok, bytes memory ret) = _call(args);
            bytes4 selector = _selector(ret);
            emit log_named_uint("usdToTrade", values[i]);
            emit log_named_uint("ok", ok ? 1 : 0);
            emit log_named_bytes32("selector", bytes32(selector));
            if (!ok) assertEq(_fingerprint(), beforeState, "target failure must be atomic");
            vm.revertTo(snapshot);
        }
    }

    /// @dev Varies the trade amount as well as the candidate minimum. This
    /// separates a field-level validation rule from an output-comparison rule.
    function testProbeUsdToTradeAcrossUnderlyingTradeAmounts() public {
        uint256[3] memory tradeAmounts = [uint256(0), 1, 6];
        uint256[3] memory minimums = [uint256(1), 1, type(uint256).max];
        for (uint256 i; i < tradeAmounts.length; ++i) {
            uint256 snapshot = vm.snapshot();
            DepositArgs memory args = _historicalArgs();
            args.underlyingToTrade = tradeAmounts[i];
            args.usdToTrade = minimums[i];
            bytes32 beforeState = _fingerprint();
            (bool ok, bytes memory ret) = _call(args);
            emit log_named_uint("tradeAmount", tradeAmounts[i]);
            emit log_named_uint("usdToTrade", minimums[i]);
            emit log_named_uint("ok", ok ? 1 : 0);
            emit log_named_bytes32("selector", bytes32(_selector(ret)));
            if (!ok) assertEq(_fingerprint(), beforeState, "target failure must be atomic");
            vm.revertTo(snapshot);
        }
    }

    /// @dev Directly establishes whether a false health response is consumed
    /// by the Router when enabled and by a later dependency when disabled.
    /// mockCall changes only the local fork's call response; it does not alter
    /// target storage, balances, allowances, or a public chain.
    function testProbeRoutedHealthCheckPriority() public {
        vm.mockCall(STRATEGY, abi.encodeWithSignature("isHealthy()"), abi.encode(false));
        DepositArgs memory disabled = _historicalArgs();
        disabled.healthCheck = false;
        bytes32 beforeDisabled = _fingerprint();
        (bool disabledOk, bytes memory disabledRet) = _call(disabled);
        emit log_named_uint("healthCheck.false.ok", disabledOk ? 1 : 0);
        emit log_named_bytes32("healthCheck.false.selector", bytes32(_selector(disabledRet)));
        emit log_named_bytes("healthCheck.false.reason", disabledRet);
        assertFalse(disabledOk, "positive routed deposit reached a downstream health guard");
        assertEq(_fingerprint(), beforeDisabled, "downstream health failure must be atomic");

        uint256 snapshot = vm.snapshot();
        DepositArgs memory enabled = _historicalArgs();
        bytes32 beforeEnabled = _fingerprint();
        (bool enabledOk, bytes memory enabledRet) = _call(enabled);
        emit log_named_uint("healthCheck.true.ok", enabledOk ? 1 : 0);
        emit log_named_bytes32("healthCheck.true.selector", bytes32(_selector(enabledRet)));
        emit log_named_bytes("healthCheck.true.reason", enabledRet);
        assertFalse(enabledOk, "router health guard must reject false");
        assertEq(_fingerprint(), beforeEnabled, "router health failure must be atomic");
        vm.revertTo(snapshot);
    }

    /// @dev Natural successful target transaction at its exact pre-state. It
    /// proves word 3 is USD input, word 5 is USD sold for underlying, and the
    /// target settles both notes plus all refunds to msg.sender.
    function testReplayNaturalDualInputDepositLayoutAndSettlement() public {
        vm.createSelectFork(vm.envOr("BASE_RPC_URL", string("https://mainnet.base.org")), DUAL_INPUT_TX_HASH);
        DepositArgs memory args = DepositArgs({
            usdVault: USD_VAULT,
            underlyingVault: JR_VAULT,
            strategy: STRATEGY,
            usdIn: 14_290_000,
            underlyingIn: 0,
            usdToTrade: 13_646_177,
            underlyingToTrade: 0,
            srUnderlyingIn: 3_631,
            jrUnderlyingIn: 16_189,
            minUsdNotes: 3_097_996_197_444_061_778,
            minUnderlyingNotes: 172_365_844_265_162,
            minSubDr: 1_043_777_906_469_404_499,
            maxSubDr: 1_054_268_136_685_177_408,
            minVmDr: 0,
            maxVmDr: type(uint256).max,
            healthCheck: true
        });
        address misdecodedRecipient = address(uint160(args.usdIn));
        uint256 userUsdBefore = IERC20(USDC).balanceOf(DUAL_INPUT_USER);
        uint256 userUnderlyingBefore = IERC20(CBBTC).balanceOf(DUAL_INPUT_USER);
        uint256 userUsdNotesBefore = IERC20(USD_VAULT).balanceOf(DUAL_INPUT_USER);
        uint256 userJrNotesBefore = IERC20(JR_VAULT).balanceOf(DUAL_INPUT_USER);
        uint256 candidateUsdNotesBefore = IERC20(USD_VAULT).balanceOf(misdecodedRecipient);
        uint256 candidateJrNotesBefore = IERC20(JR_VAULT).balanceOf(misdecodedRecipient);

        vm.prank(DUAL_INPUT_USER);
        (bool ok, bytes memory ret) = ROUTER.call(abi.encodePacked(DEPOSIT_SELECTOR, abi.encode(args)));
        assertTrue(ok, "natural dual-input replay must succeed");
        (
            uint256 usdNotes,
            uint256 jrNotes,
            uint256 underlyingRefund,
            uint256 usdRefund,
            uint256 srRefund,
            uint256 jrRefund
        ) = abi.decode(ret, (uint256, uint256, uint256, uint256, uint256, uint256));
        assertEq(usdNotes, 3_115_505_797_682_734_554);
        assertEq(jrNotes, 173_340_040_757_196);
        assertEq(underlyingRefund, 1);
        assertEq(usdRefund, 370);
        assertEq(srRefund, 0);
        assertEq(jrRefund, 0);
        assertEq(IERC20(USDC).balanceOf(DUAL_INPUT_USER), userUsdBefore - args.usdIn + usdRefund);
        assertEq(IERC20(CBBTC).balanceOf(DUAL_INPUT_USER), userUnderlyingBefore + underlyingRefund);
        assertEq(IERC20(USD_VAULT).balanceOf(DUAL_INPUT_USER), userUsdNotesBefore + usdNotes);
        assertEq(IERC20(JR_VAULT).balanceOf(DUAL_INPUT_USER), userJrNotesBefore + jrNotes);
        assertEq(IERC20(USD_VAULT).balanceOf(misdecodedRecipient), candidateUsdNotesBefore);
        assertEq(IERC20(JR_VAULT).balanceOf(misdecodedRecipient), candidateJrNotesBefore);
        assertEq(IERC20(USDC).balanceOf(ROUTER), 0);
        assertEq(IERC20(CBBTC).balanceOf(ROUTER), 0);
    }

    /// @dev SYNTHETIC-FORK only. The proxy uses public target implementation
    /// bytecode with local USD, SR, Controller and Strategy mocks. It does not
    /// represent a natural user vector; it only discriminates direct deposit's
    /// health-read ordering without needing to manufacture target assets.
    function testProbeSyntheticDirectUsdVaultHealthRead() public {
        MockERC20 usd = new MockERC20("Probe USD", "PUSD", 6);
        MockERC20 perpSr = new MockERC20("Probe SR", "PSR", 8);
        MockERC20 underlying = new MockERC20("Probe BTC", "PBTC", 8);
        SyntheticController controller = new SyntheticController(address(perpSr), address(underlying));
        SyntheticStrategy strategy = new SyntheticStrategy(address(usd), address(underlying), true);
        bytes memory initData = abi.encodeWithSignature(
            "init(string,string,address,address,address)",
            "Synthetic target USD vault",
            "STUSD",
            address(usd),
            address(controller),
            address(strategy)
        );
        ITargetUsdVault vault = ITargetUsdVault(address(new ERC1967Proxy(TARGET_USD_VAULT_IMPLEMENTATION, initData)));

        usd.mint(address(this), 100_001);
        usd.approve(address(vault), type(uint256).max);
        vault.initDeposit(100_001);
        usd.mint(address(this), 1_000_000);
        perpSr.mint(address(this), 1_000_000_000);
        perpSr.approve(address(vault), type(uint256).max);
        strategy.setHealthy(false);

        (bool zeroOk, bytes memory zeroRet) = address(vault).call(abi.encodeCall(ITargetUsdVault.deposit, (0, 0)));
        emit log_named_uint("synthetic.direct.zero.healthFalse.ok", zeroOk ? 1 : 0);
        emit log_named_bytes("synthetic.direct.zero.healthFalse.reason", zeroRet);

        uint256 usdBefore = usd.balanceOf(address(this));
        uint256 srBefore = perpSr.balanceOf(address(this));
        uint256 notesBefore = vault.balanceOf(address(this));
        (bool ok, bytes memory ret) = address(vault).call(abi.encodeCall(ITargetUsdVault.deposit, (1, 1)));
        emit log_named_uint("synthetic.direct.healthFalse.ok", ok ? 1 : 0);
        emit log_named_bytes32("synthetic.direct.healthFalse.selector", bytes32(_selector(ret)));
        emit log_named_bytes("synthetic.direct.healthFalse.reason", ret);
        assertFalse(ok, "nonzero direct deposit must reject unhealthy strategy");
        assertEq(usd.balanceOf(address(this)), usdBefore, "USD must roll back");
        assertEq(perpSr.balanceOf(address(this)), srBefore, "SR must roll back");
        assertEq(vault.balanceOf(address(this)), notesBefore, "notes must roll back");
    }

    function _historicalArgs() private pure returns (DepositArgs memory args) {
        args = DepositArgs({
            usdVault: USD_VAULT,
            underlyingVault: JR_VAULT,
            strategy: STRATEGY,
            usdIn: 0,
            underlyingIn: 60_000,
            usdToTrade: 0,
            underlyingToTrade: 6,
            srUnderlyingIn: 13_194,
            jrUnderlyingIn: 46_799,
            minUsdNotes: 10_619_045_561_354_692_565,
            minUnderlyingNotes: 471_900_479_989_825,
            minSubDr: 1_034_888_163_474_438_450,
            maxSubDr: 1_045_289_049_539_508_183,
            minVmDr: 0,
            maxVmDr: type(uint256).max,
            healthCheck: true
        });
    }

    function _call(DepositArgs memory args) private returns (bool ok, bytes memory ret) {
        vm.prank(USER);
        (ok, ret) = ROUTER.call(abi.encodePacked(DEPOSIT_SELECTOR, abi.encode(args)));
    }

    function _fingerprint() private view returns (bytes32) {
        return keccak256(
            abi.encode(
                IERC20(CBBTC).balanceOf(USER),
                IERC20(USDC).balanceOf(USER),
                IERC20(USD_VAULT).balanceOf(USER),
                IERC20(JR_VAULT).balanceOf(USER),
                IERC20(PERP_SR).balanceOf(ROUTER),
                IERC20(PERP_JR).balanceOf(ROUTER)
            )
        );
    }

    function _selector(bytes memory reason) private pure returns (bytes4 selector) {
        if (reason.length < 4) return bytes4(0);
        assembly ("memory-safe") {
            selector := mload(add(reason, 0x20))
        }
    }
}

interface ITargetUsdVault {
    function initDeposit(uint256 usdAmt) external returns (uint256 notesMinted);
    function deposit(uint256 usdMax, uint256 perpSrMax) external returns (uint256 notesMinted);
    function balanceOf(address account) external view returns (uint256);
}

contract SyntheticController {
    address public immutable perpSr;
    address public immutable underlying;

    constructor(address perpSr_, address underlying_) {
        perpSr = perpSr_;
        underlying = underlying_;
    }
}

contract SyntheticStrategy {
    address public immutable usd;
    address public immutable underlying;
    bool private _healthy;

    constructor(address usd_, address underlying_, bool healthy_) {
        usd = usd_;
        underlying = underlying_;
        _healthy = healthy_;
    }

    function isHealthy() external view returns (bool) {
        return _healthy;
    }

    function setHealthy(bool healthy_) external {
        _healthy = healthy_;
    }
}
