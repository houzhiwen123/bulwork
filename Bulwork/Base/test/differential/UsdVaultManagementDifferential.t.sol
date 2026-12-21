// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IUsdVault} from "../../src/interfaces/IUsdVault.sol";
import {UsdVault} from "../../src/vault/UsdVault.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {MockPriceOracle} from "../mocks/MockPriceOracle.sol";

interface ITargetRatioController {
    function targetSystemRatio() external view returns (uint256);
}

contract ManagementDiffController {
    address public immutable underlying;
    address public immutable perpSr;
    address public immutable underlyingOracle;
    uint256 public targetSystemRatio;
    IUsdVault.SystemState private _state;
    uint256 private _subDR;
    uint256 private _vmDR;

    constructor(address underlying_, address perpSr_, address oracle_) {
        underlying = underlying_;
        perpSr = perpSr_;
        underlyingOracle = oracle_;
    }

    function setState(IUsdVault.SystemState memory state_, uint256 subDR_, uint256 vmDR_, uint256 ratio_) external {
        _state = state_;
        _subDR = subDR_;
        _vmDR = vmDR_;
        targetSystemRatio = ratio_;
    }

    function systemReserveState() external view returns (IUsdVault.SystemState memory) {
        return _state;
    }

    function systemDeviations() external view returns (uint256, uint256) {
        return (_subDR, _vmDR);
    }
}

contract ManagementDiffDex {
    function isHealthy() external pure returns (bool) {
        return true;
    }
}

contract UsdVaultManagementHarness is UsdVault {
    function setSessionState(uint128 budget, uint64 openedAt, bool minting) external {
        _sessionBudgetUsdVal = budget;
        _sessionOpenedAtSec = openedAt;
        _sessionIsMintingPerp = minting;
    }
}

/// @notice TARGET/LOCAL-CLEANROOM differential built only from public target state and local mocks.
/// @dev No target storage or account balance is modified. Local state is reconstructed at the same block timestamp.
contract UsdVaultManagementDifferentialTest is Test {
    address private constant TARGET_VAULT = 0xe356D1Ed9AD82cCc79E70F50aBCE08057e8d75F3;

    struct CapacitySnapshot {
        uint256 maxUnderlying;
        uint256 price;
        bool minting;
        uint256 currentDR;
        IUsdVault.SystemState state;
    }

    struct SessionSnapshot {
        bool active;
        bool minting;
        uint256 budget;
        uint256 openedAt;
    }

    function testHistoricalRedeemDirectionMaxAcceptableTermsMatchesTargetExactly() public {
        _assertHistoricalTermsMatch(53_480_533);
    }

    function testHistoricalMintDirectionMaxAcceptableTermsMatchesTargetExactly() public {
        _assertHistoricalTermsMatch(53_491_334);
    }

    function _assertHistoricalTermsMatch(uint256 blockNumber) private {
        string memory rpc = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpc).length == 0) vm.skip(true, "BASE_RPC_URL unset");
        vm.createSelectFork(rpc, blockNumber);
        UsdVault target = UsdVault(TARGET_VAULT);
        (IUsdVault.SwapTerms memory targetUnderlyingIn, IUsdVault.SwapTerms memory targetUsdIn) =
            target.maxAcceptableTerms();
        CapacitySnapshot memory capacity = _targetCapacity(target);
        SessionSnapshot memory session = _targetSession(target);

        MockERC20 localUsd = new MockERC20("USD", "USD", 6);
        MockERC20 localUnderlying = new MockERC20("BTC", "BTC", 8);
        MockERC20 localPerp = new MockERC20("Perp SR", "PSR", 8);
        MockPriceOracle localOracle = new MockPriceOracle(capacity.price);
        ManagementDiffController localController =
            new ManagementDiffController(address(localUnderlying), address(localPerp), address(localOracle));
        (bool deviationsOk, bytes memory deviationsData) =
            target.perpController().staticcall(abi.encodeWithSignature("systemDeviations()"));
        assertTrue(deviationsOk);
        (uint256 subDR, uint256 vmDR) = abi.decode(deviationsData, (uint256, uint256));
        uint256 ratio = ITargetRatioController(target.perpController()).targetSystemRatio();
        localController.setState(capacity.state, subDR, vmDR, ratio);

        UsdVaultManagementHarness implementation = new UsdVaultManagementHarness();
        UsdVaultManagementHarness local = UsdVaultManagementHarness(
            address(
                new ERC1967Proxy(
                    address(implementation),
                    abi.encodeCall(
                        UsdVault.init,
                        (
                            "Mirror USD Vault",
                            "mUSD",
                            address(localUsd),
                            address(localController),
                            address(new ManagementDiffDex())
                        )
                    )
                )
            )
        );

        local.updateSessionParams(
            target.rebalanceFreqSec(),
            target.rebalanceOffsetSec(),
            target.activeRebalanceDelaySec(),
            target.maxDeploymentVelocityPerc()
        );
        (uint96 targetLower, uint96 targetUpper) = target.eqDRRange();
        local.updateTargetDR(target.targetDR(), IUsdVault.Range({lower: targetLower, upper: targetUpper}));
        local.updateOpLimits(target.minOpUsdVal(), target.maxFlashMintFeePerc(), target.maxFlashRedeemFeePerc());
        local.updateOracleDeviationPerc(target.oracleDeviationPerc());
        local.setSessionState(
            uint128(session.active ? session.budget : 0), uint64(session.active ? session.openedAt : 0), session.minting
        );

        localUsd.mint(address(local), target.usdBalance());
        localUnderlying.mint(address(local), target.underlyingBalance());
        localPerp.mint(address(local), target.perpSrBalance());

        assertEq(local.getTVL(), target.getTVL(), "TVL reconstruction");
        (
            uint256 localMaxUnderlying,
            uint256 localPrice,
            bool localMinting,
            uint256 localCurrentDR,
            IUsdVault.SystemState memory localState
        ) = local.rebalanceCapacity();
        assertEq(localMaxUnderlying, capacity.maxUnderlying, "capacity");
        assertEq(localPrice, capacity.price, "price");
        assertEq(localMinting, capacity.minting, "direction");
        assertEq(localCurrentDR, capacity.currentDR, "DR");
        assertEq(keccak256(abi.encode(localState)), keccak256(abi.encode(capacity.state)), "system state");

        (IUsdVault.SwapTerms memory localUnderlyingIn, IUsdVault.SwapTerms memory localUsdIn) =
            local.maxAcceptableTerms();
        assertEq(localUnderlyingIn.minTokenInAmt, targetUnderlyingIn.minTokenInAmt);
        assertEq(localUnderlyingIn.maxTokenOutAmt, targetUnderlyingIn.maxTokenOutAmt);
        assertEq(localUsdIn.minTokenInAmt, targetUsdIn.minTokenInAmt);
        assertEq(localUsdIn.maxTokenOutAmt, targetUsdIn.maxTokenOutAmt);
        assertEq(localUnderlyingIn.tokenIn, address(localUnderlying));
        assertEq(localUnderlyingIn.tokenOut, address(localUsd));
        assertEq(localUsdIn.tokenIn, address(localUsd));
        assertEq(localUsdIn.tokenOut, address(localUnderlying));
    }

    function _targetCapacity(UsdVault target) private view returns (CapacitySnapshot memory snapshot) {
        (snapshot.maxUnderlying, snapshot.price, snapshot.minting, snapshot.currentDR, snapshot.state) =
            target.rebalanceCapacity();
    }

    function _targetSession(UsdVault target) private view returns (SessionSnapshot memory snapshot) {
        (snapshot.active, snapshot.minting, snapshot.budget, snapshot.openedAt) = target.sessionCapacity();
    }
}
