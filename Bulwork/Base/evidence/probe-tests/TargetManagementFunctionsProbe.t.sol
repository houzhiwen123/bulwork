// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockERC20} from "../../test/mocks/MockERC20.sol";
import {MockPriceOracle} from "../../test/mocks/MockPriceOracle.sol";

interface ITargetPerpInitProbe {
    function init(string calldata name_, string calldata symbol_, address underlying_, address controller_) external;
    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
    function underlying() external view returns (address);
    function controller() external view returns (address);
    function owner() external view returns (address);
}

interface ITargetUsdVaultManagementProbe {
    struct DRRange {
        uint96 lower;
        uint96 upper;
    }

    struct SwapTerms {
        address tokenIn;
        address tokenOut;
        uint256 minTokenInAmt;
        uint256 maxTokenOutAmt;
    }

    function init(string calldata, string calldata, address, address, address) external;
    function ONE() external view returns (uint256);
    function owner() external view returns (address);
    function keeper() external view returns (address);
    function paused() external view returns (bool);
    function usd() external view returns (address);
    function underlying() external view returns (address);
    function perpSr() external view returns (address);
    function perpController() external view returns (address);
    function dexStrategy() external view returns (address);
    function usdOracle() external view returns (address);
    function maxUsdDeviationPerc() external view returns (uint64);
    function maxUnderlyingDeviationPerc() external view returns (uint64);
    function maxFlashMintFeePerc() external view returns (uint64);
    function maxFlashRedeemFeePerc() external view returns (uint64);
    function minOpUsdVal() external view returns (uint128);
    function rebalanceFreqSec() external view returns (uint32);
    function rebalanceOffsetSec() external view returns (uint32);
    function activeRebalanceDelaySec() external view returns (uint32);
    function maxDeploymentVelocityPerc() external view returns (uint64);
    function targetDR() external view returns (uint96);
    function eqDRRange() external view returns (uint96 lower, uint96 upper);
    function oracleDeviationPerc() external view returns (int64);
    function maxAcceptableTerms() external view returns (SwapTerms memory underlyingIn, SwapTerms memory usdIn);
    function updateKeeper(address) external;
    function updateDexStrategy(address) external;
    function updateHealthCheckParams(address, uint64, uint64) external;
    function updateOpLimits(uint128, uint64, uint64) external;
    function updateSessionParams(uint32, uint32, uint32, uint64) external;
    function updateTargetDR(uint96, DRRange calldata) external;
    function updateOracleDeviationPerc(int64) external;
    function pause() external;
    function unpause() external;
    function initDeposit(uint256) external returns (uint256);
    function deposit(uint256, uint256) external returns (uint256);
    function redeem(uint256) external returns (uint256, uint256);
    function rebalance() external;
    function upkeep() external;
    function burn(uint256) external;
    function burnFrom(address, uint256) external;
    function approve(address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
    function balanceOf(address) external view returns (uint256);
    function totalSupply() external view returns (uint256);
}

contract ManagementProbeDex {
    address public immutable usd;
    address public immutable underlying;
    bool public healthy = true;

    constructor(address usd_, address underlying_) {
        usd = usd_;
        underlying = underlying_;
    }

    function setHealthy(bool healthy_) external {
        healthy = healthy_;
    }

    function isHealthy() external view returns (bool) {
        return healthy;
    }
}

contract TargetManagementFunctionsProbe is Test {
    address private constant USD_VAULT_IMPLEMENTATION = 0xF85EE52a320F2B8CF4E670cd40D8218519FDaACF;
    address private constant PERP_SR = 0x4be28E7597A928835245a10E9161E0c44687b70b;
    address private constant PERP_SR_RUNTIME = 0x96fC14b136300f9136C0d589Ed7a787B66571574;
    address private constant PERP_JR_RUNTIME = 0x8e9ED1138060434E56A5f7965017391C93631529;
    address private constant CONTROLLER = 0x682F3a053B0260daD4EbEee3924B1618B330A200;
    address private constant CBBTC = 0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf;
    uint256 private constant FORK_BLOCK = 54_990_962;
    address private constant RANDOM = address(0xBEEF);
    address private constant NEW_KEEPER = address(0xCA11);

    function setUp() public {
        string memory rpc = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpc).length == 0) vm.skip(true, "BASE_RPC_URL unset");
        vm.createSelectFork(rpc, FORK_BLOCK);
    }

    function testProbePerpSrAndJrFreshRuntimeInit() public {
        _probePerpInit(PERP_SR_RUNTIME, address(0x1001), "Probe SR", "PSR");
        _probePerpInit(PERP_JR_RUNTIME, address(0x1002), "Probe JR", "PJR");
    }

    function testProbeInitializerDependencyBoundaries() public {
        vm.etch(address(0x1011), PERP_SR_RUNTIME.code);
        ITargetPerpInitProbe sr = ITargetPerpInitProbe(address(0x1011));
        _probeCall(
            "perp.init.zero-underlying",
            address(sr),
            address(this),
            abi.encodeCall(sr.init, ("Zero Underlying", "ZU", address(0), CONTROLLER))
        );
        _probeCall(
            "perp.init.zero-controller",
            address(sr),
            address(this),
            abi.encodeCall(sr.init, ("Zero Controller", "ZC", CBBTC, address(0)))
        );

        (ITargetUsdVaultManagementProbe vault, MockERC20 usd, ManagementProbeDex dex) = _freshUninitializedVault();
        _probeCall(
            "vault.init.empty-metadata",
            address(vault),
            address(this),
            abi.encodeCall(vault.init, ("", "", address(usd), CONTROLLER, address(dex)))
        );
        _probeCall(
            "vault.init.zero-usd",
            address(vault),
            address(this),
            abi.encodeCall(vault.init, ("Zero USD", "ZU", address(0), CONTROLLER, address(dex)))
        );
        _probeCall(
            "vault.init.zero-controller",
            address(vault),
            address(this),
            abi.encodeCall(vault.init, ("Zero Controller", "ZC", address(usd), address(0), address(dex)))
        );
        _probeCall(
            "vault.init.zero-dex",
            address(vault),
            address(this),
            abi.encodeCall(vault.init, ("Zero DEX", "ZD", address(usd), CONTROLLER, address(0)))
        );
    }

    function testProbeUsdVaultDefaultsAndOwnerUpdates() public {
        (ITargetUsdVaultManagementProbe vault, MockERC20 usd, ManagementProbeDex dex) = _freshVault();
        emit log_named_uint("default.ONE", vault.ONE());
        emit log_named_address("default.owner", vault.owner());
        emit log_named_address("default.keeper", vault.keeper());
        emit log_named_uint("default.paused", vault.paused() ? 1 : 0);
        emit log_named_address("default.usd", vault.usd());
        emit log_named_address("default.underlying", vault.underlying());
        emit log_named_address("default.perpSr", vault.perpSr());
        emit log_named_address("default.controller", vault.perpController());
        emit log_named_address("default.dex", vault.dexStrategy());
        emit log_named_address("default.usdOracle", vault.usdOracle());
        emit log_named_uint("default.maxUsdDeviation", vault.maxUsdDeviationPerc());
        emit log_named_uint("default.maxUnderlyingDeviation", vault.maxUnderlyingDeviationPerc());
        emit log_named_uint("default.maxFlashMintFee", vault.maxFlashMintFeePerc());
        emit log_named_uint("default.maxFlashRedeemFee", vault.maxFlashRedeemFeePerc());
        emit log_named_uint("default.minOpUsdVal", vault.minOpUsdVal());
        emit log_named_uint("default.freq", vault.rebalanceFreqSec());
        emit log_named_uint("default.offset", vault.rebalanceOffsetSec());
        emit log_named_uint("default.delay", vault.activeRebalanceDelaySec());
        emit log_named_uint("default.velocity", vault.maxDeploymentVelocityPerc());
        emit log_named_uint("default.targetDR", vault.targetDR());
        (uint96 lower, uint96 upper) = vault.eqDRRange();
        emit log_named_uint("default.range.lower", lower);
        emit log_named_uint("default.range.upper", upper);
        emit log_named_int("default.oracleDeviation", vault.oracleDeviationPerc());
        (
            ITargetUsdVaultManagementProbe.SwapTerms memory underlyingIn,
            ITargetUsdVaultManagementProbe.SwapTerms memory usdIn
        ) = vault.maxAcceptableTerms();
        _logTerms("default.underlyingIn", underlyingIn);
        _logTerms("default.usdIn", usdIn);
        assertEq(usd.allowance(address(vault), address(dex)), type(uint256).max);
        assertEq(IERC20(CBBTC).allowance(address(vault), address(dex)), type(uint256).max);
        assertEq(IERC20(CBBTC).allowance(address(vault), CONTROLLER), type(uint256).max);
        assertEq(IERC20(PERP_SR).allowance(address(vault), CONTROLLER), type(uint256).max);

        ManagementProbeDex replacementDex = new ManagementProbeDex(address(usd), CBBTC);
        MockPriceOracle replacementOracle = new MockPriceOracle(1e18);
        vault.updateKeeper(NEW_KEEPER);
        vault.updateDexStrategy(address(replacementDex));
        vault.updateHealthCheckParams(address(replacementOracle), 11, 22);
        vault.updateOpLimits(33, 44, 55);
        vault.updateSessionParams(100, 20, 30, 40);
        vault.updateTargetDR(100, ITargetUsdVaultManagementProbe.DRRange({lower: 90, upper: 110}));
        vault.updateOracleDeviationPerc(66);
        assertEq(usd.allowance(address(vault), address(dex)), 0);
        assertEq(IERC20(CBBTC).allowance(address(vault), address(dex)), 0);
        assertEq(usd.allowance(address(vault), address(replacementDex)), type(uint256).max);
        assertEq(IERC20(CBBTC).allowance(address(vault), address(replacementDex)), type(uint256).max);
        assertEq(vault.keeper(), NEW_KEEPER);
        assertEq(vault.dexStrategy(), address(replacementDex));
        assertEq(vault.usdOracle(), address(replacementOracle));
        assertEq(vault.maxUsdDeviationPerc(), 11);
        assertEq(vault.maxUnderlyingDeviationPerc(), 22);
        assertEq(vault.minOpUsdVal(), 33);
        assertEq(vault.maxFlashMintFeePerc(), 44);
        assertEq(vault.maxFlashRedeemFeePerc(), 55);
        assertEq(vault.rebalanceFreqSec(), 100);
        assertEq(vault.rebalanceOffsetSec(), 20);
        assertEq(vault.activeRebalanceDelaySec(), 30);
        assertEq(vault.maxDeploymentVelocityPerc(), 40);
        assertEq(vault.targetDR(), 100);
        (lower, upper) = vault.eqDRRange();
        assertEq(lower, 90);
        assertEq(upper, 110);
        assertEq(vault.oracleDeviationPerc(), 66);
        assertEq(address(dex).code.length > 0, true);
    }

    function testProbeUsdVaultAuthorizationAndInvalidParameters() public {
        (ITargetUsdVaultManagementProbe vault, MockERC20 usd,) = _freshVault();
        bytes[] memory adminCalls = new bytes[](9);
        adminCalls[0] = abi.encodeCall(vault.updateKeeper, (NEW_KEEPER));
        adminCalls[1] = abi.encodeCall(vault.updateDexStrategy, (address(0xD3A)));
        adminCalls[2] = abi.encodeCall(vault.updateHealthCheckParams, (address(0xA11CE), 11, 22));
        adminCalls[3] = abi.encodeCall(vault.updateOpLimits, (uint128(33), uint64(44), uint64(55)));
        adminCalls[4] = abi.encodeCall(vault.updateSessionParams, (uint32(100), uint32(20), uint32(30), uint64(40)));
        adminCalls[5] = abi.encodeCall(
            vault.updateTargetDR, (uint96(100), ITargetUsdVaultManagementProbe.DRRange({lower: 90, upper: 110}))
        );
        adminCalls[6] = abi.encodeCall(vault.updateOracleDeviationPerc, (int64(66)));
        adminCalls[7] = abi.encodeCall(vault.pause, ());
        adminCalls[8] = abi.encodeCall(vault.unpause, ());
        for (uint256 i; i < adminCalls.length; ++i) {
            _probeCall("random.admin", address(vault), RANDOM, adminCalls[i]);
        }

        _probeCall("keeper.pause", address(vault), vault.keeper(), abi.encodeCall(vault.pause, ()));
        vault.updateKeeper(NEW_KEEPER);
        _probeCall("owner.after-rotation.pause", address(vault), address(this), abi.encodeCall(vault.pause, ()));
        _probeCall(
            "keeper.after-rotation.admin",
            address(vault),
            NEW_KEEPER,
            abi.encodeCall(vault.updateOpLimits, (uint128(1), uint64(1), uint64(1)))
        );
        _probeCall("keeper.after-rotation.pause", address(vault), NEW_KEEPER, abi.encodeCall(vault.pause, ()));
        _probeCall(
            "invalid.keeper.zero", address(vault), address(this), abi.encodeCall(vault.updateKeeper, (address(0)))
        );
        _probeCall(
            "invalid.dex.zero", address(vault), address(this), abi.encodeCall(vault.updateDexStrategy, (address(0)))
        );
        ManagementProbeDex unhealthy = new ManagementProbeDex(address(usd), CBBTC);
        unhealthy.setHealthy(false);
        _probeCall(
            "invalid.dex.unhealthy",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateDexStrategy, (address(unhealthy)))
        );
        _probeCall(
            "invalid.health.oracle.zero",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateHealthCheckParams, (address(0), uint64(1), uint64(1)))
        );
        _probeCall(
            "health.exact",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateHealthCheckParams, (address(0), uint64(1e18), uint64(1e18)))
        );
        _probeCall(
            "invalid.health.usd.plus1",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateHealthCheckParams, (address(1), uint64(1e18 + 1), uint64(1)))
        );
        _probeCall(
            "invalid.health.underlying.plus1",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateHealthCheckParams, (address(1), uint64(1), uint64(1e18 + 1)))
        );
        _probeCall(
            "op.exact",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateOpLimits, (uint128(0), uint64(1e18), uint64(1e18)))
        );
        _probeCall(
            "invalid.op.mint.plus1",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateOpLimits, (uint128(0), uint64(1e18 + 1), uint64(0)))
        );
        _probeCall(
            "invalid.op.redeem.plus1",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateOpLimits, (uint128(0), uint64(0), uint64(1e18 + 1)))
        );
        _probeCall(
            "invalid.session.freq.zero",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateSessionParams, (uint32(0), uint32(0), uint32(0), uint64(0)))
        );
        _probeCall(
            "invalid.session.offset.eq.freq",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateSessionParams, (uint32(100), uint32(100), uint32(0), uint64(0)))
        );
        _probeCall(
            "session.velocity.exact",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateSessionParams, (uint32(100), uint32(20), uint32(30), uint64(1e18)))
        );
        _probeCall(
            "invalid.session.velocity.plus1",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateSessionParams, (uint32(100), uint32(20), uint32(30), uint64(1e18 + 1)))
        );
        _probeCall(
            "invalid.target.range",
            address(vault),
            address(this),
            abi.encodeCall(
                vault.updateTargetDR, (uint96(100), ITargetUsdVaultManagementProbe.DRRange({lower: 110, upper: 90}))
            )
        );
        _probeCall(
            "invalid.target.outside",
            address(vault),
            address(this),
            abi.encodeCall(
                vault.updateTargetDR, (uint96(120), ITargetUsdVaultManagementProbe.DRRange({lower: 90, upper: 110}))
            )
        );
        _probeCall(
            "oracleDeviation.zero",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateOracleDeviationPerc, (int64(0)))
        );
        _probeCall(
            "oracleDeviation.pos.last",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateOracleDeviationPerc, (int64(1e18 - 1)))
        );
        _probeCall(
            "oracleDeviation.pos.boundary",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateOracleDeviationPerc, (int64(1e18)))
        );
        _probeCall(
            "oracleDeviation.pos.plus1",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateOracleDeviationPerc, (int64(1e18 + 1)))
        );
        _probeCall(
            "oracleDeviation.neg.last",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateOracleDeviationPerc, (int64(-1e18 + 1)))
        );
        _probeCall(
            "oracleDeviation.neg.boundary",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateOracleDeviationPerc, (int64(-1e18)))
        );
        _probeCall(
            "oracleDeviation.neg.minus1",
            address(vault),
            address(this),
            abi.encodeCall(vault.updateOracleDeviationPerc, (int64(-1e18 - 1)))
        );
    }

    function testProbeUsdVaultPauseAndBurnMatrix() public {
        (ITargetUsdVaultManagementProbe vault, MockERC20 usd,) = _freshVault();
        usd.mint(address(this), 20_002);
        usd.approve(address(vault), 20_002);
        uint256 notes = vault.initDeposit(10_001);
        assertGt(notes, 0);

        uint256 beforeSupply = vault.totalSupply();
        vault.burn(1);
        assertEq(vault.totalSupply(), beforeSupply - 1);
        vault.approve(RANDOM, 2);
        vm.prank(RANDOM);
        vault.burnFrom(address(this), 2);
        assertEq(vault.totalSupply(), beforeSupply - 3);

        vault.pause();
        assertTrue(vault.paused());
        _probeCall("paused.initDeposit", address(vault), address(this), abi.encodeCall(vault.initDeposit, (10_001)));
        _probeCall(
            "paused.deposit", address(vault), address(this), abi.encodeCall(vault.deposit, (uint256(0), uint256(0)))
        );
        _probeCall("paused.redeem", address(vault), address(this), abi.encodeCall(vault.redeem, (uint256(0))));
        _probeCall("paused.rebalance", address(vault), address(this), abi.encodeCall(vault.rebalance, ()));
        _probeCall("paused.upkeep", address(vault), address(this), abi.encodeCall(vault.upkeep, ()));
        _probeCall("paused.burn", address(vault), address(this), abi.encodeCall(vault.burn, (uint256(0))));
        _probeCall(
            "paused.transfer", address(vault), address(this), abi.encodeCall(vault.transfer, (RANDOM, uint256(0)))
        );
        vault.unpause();
        assertFalse(vault.paused());
    }

    function _probePerpInit(address runtimeSource, address freshAddress, string memory name_, string memory symbol_)
        private
    {
        vm.etch(freshAddress, runtimeSource.code);
        ITargetPerpInitProbe token = ITargetPerpInitProbe(freshAddress);
        (bool ok, bytes memory result) =
            freshAddress.call(abi.encodeCall(token.init, (name_, symbol_, CBBTC, CONTROLLER)));
        emit log_named_uint("perp.init.ok", ok ? 1 : 0);
        emit log_named_bytes32("perp.init.selector", bytes32(_selector(result)));
        if (!ok) return;
        assertEq(token.name(), name_);
        assertEq(token.symbol(), symbol_);
        assertEq(token.decimals(), 8);
        assertEq(token.underlying(), CBBTC);
        assertEq(token.controller(), CONTROLLER);
        assertEq(token.owner(), address(this));
        _probeCall(
            "perp.init.replay",
            freshAddress,
            address(this),
            abi.encodeCall(token.init, (name_, symbol_, CBBTC, CONTROLLER))
        );
    }

    function _freshVault()
        private
        returns (ITargetUsdVaultManagementProbe vault, MockERC20 usd, ManagementProbeDex dex)
    {
        usd = new MockERC20("Management USD", "MUSD", 6);
        dex = new ManagementProbeDex(address(usd), CBBTC);
        bytes memory initData = abi.encodeWithSignature(
            "init(string,string,address,address,address)",
            "Management Vault",
            "MGMT",
            address(usd),
            CONTROLLER,
            address(dex)
        );
        vault = ITargetUsdVaultManagementProbe(address(new ERC1967Proxy(USD_VAULT_IMPLEMENTATION, initData)));
    }

    function _freshUninitializedVault()
        private
        returns (ITargetUsdVaultManagementProbe vault, MockERC20 usd, ManagementProbeDex dex)
    {
        usd = new MockERC20("Management USD", "MUSD", 6);
        dex = new ManagementProbeDex(address(usd), CBBTC);
        vault = ITargetUsdVaultManagementProbe(address(new ERC1967Proxy(USD_VAULT_IMPLEMENTATION, "")));
    }

    function _probeCall(string memory label, address target, address caller, bytes memory data) private {
        uint256 snapshotId = vm.snapshotState();
        vm.prank(caller);
        (bool ok, bytes memory result) = target.call(data);
        emit log_string(label);
        emit log_named_uint("ok", ok ? 1 : 0);
        emit log_named_bytes32("selector", bytes32(_selector(result)));
        emit log_named_bytes("returndata", result);
        assertTrue(vm.revertToState(snapshotId));
    }

    function _logTerms(string memory label, ITargetUsdVaultManagementProbe.SwapTerms memory terms) private {
        emit log_string(label);
        emit log_named_address("tokenIn", terms.tokenIn);
        emit log_named_address("tokenOut", terms.tokenOut);
        emit log_named_uint("minTokenInAmt", terms.minTokenInAmt);
        emit log_named_uint("maxTokenOutAmt", terms.maxTokenOutAmt);
    }

    function _selector(bytes memory data) private pure returns (bytes4 value) {
        if (data.length < 4) return bytes4(0);
        assembly {
            value := mload(add(data, 0x20))
        }
    }
}
