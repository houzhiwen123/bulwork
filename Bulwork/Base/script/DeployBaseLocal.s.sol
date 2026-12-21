// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {TransparentUpgradeableProxy} from "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";
import {Script} from "forge-std/Script.sol";
import {DeployGenesisLocal} from "./DeployGenesisLocal.s.sol";
import {IUsdVault} from "../src/interfaces/IUsdVault.sol";
import {IUnderlyingPerpVault} from "../src/interfaces/IUnderlyingPerpVault.sol";

import {UsdVault} from "../src/vault/UsdVault.sol";
import {BaseInventory, SessionInventory} from "../src/inventory/BaseInventory.sol";
import {UnderlyingPerpVault} from "../src/vault/UnderlyingPerpVault.sol";
import {BaseSessionVault} from "../local18/BaseSessionVault.sol";

import {BondIssuer} from "../src/bond/BondIssuer.sol";
import {BondsManager} from "../src/bond/BondsManager.sol";
import {PerpController} from "../src/controller/PerpController.sol";
import {FeePolicy} from "../src/policy/FeePolicy.sol";
import {
    Local18Issuer,
    Local18Manager,
    Local18Controller,
    Local18Fees,
    Local18Usd,
    OnlyLocal18
} from "../local18/Local18Admin.sol";
import {Local18Perp, Local18Junior} from "../local18/Local18Perps.sol";

contract BaseGenesisLocal is OnlyLocal18, DeployGenesisLocal {
    function _newBondIssuer() internal override returns (BondIssuer) {
        return new Local18Issuer();
    }

    function _newBondsManager() internal override returns (BondsManager) {
        return new Local18Manager();
    }

    function _newPerpController() internal override returns (PerpController) {
        return new Local18Controller();
    }

    function _newFeePolicy() internal override returns (FeePolicy) {
        return new Local18Fees();
    }

    function _newUnderlyingVault() internal override returns (UnderlyingPerpVault) {
        return new BaseSessionVault();
    }

    function _newUsdVault() internal override returns (UsdVault) {
        return UsdVault(address(new Local18Usd()));
    }

    function _deployUsdProxy(CoreDeployment memory core, PeripheryDeployment memory d)
        internal
        override
        returns (UsdVault vault)
    {
        bytes memory data = abi.encodeCall(
            UsdVault.init,
            (
                "Clean-room USD Senior Vault",
                "cr-USD-SR",
                address(d.usd),
                address(core.controller),
                address(d.dexStrategy)
            )
        );
        vault = UsdVault(address(new TransparentUpgradeableProxy(address(_newUsdVault()), LOCAL_ADMIN, data)));
        vault.updateHealthCheckParams(address(d.usdOracle), 5e15, 5e16);
        vault.updateSwapper(address(d.inventory), true);
    }

    function _deployPerps(CoreDeployment memory d) internal override {
        d.perpSr = new Local18Perp(address(d.underlying), address(d.manager), false, LOCAL_ADMIN);
        d.perpJr = new Local18Junior(address(d.underlying), address(d.manager), LOCAL_ADMIN);
    }

    // config/fee-policy-2factor-live-54990962.json, verified against both SR and JR on deployment.
    function _baseFees() private pure returns (FeePolicy.Fees memory live) {
        live.subDRUp = FeePolicy.Curve(
            FeePolicy.Point(0, 0),
            FeePolicy.Point(1_078_564_994_000_000_000, 0),
            FeePolicy.Point(1_105_439_994_000_000_000, 20_000_000_000_000_000),
            FeePolicy.Point(2_000_000_000_000_000_000, 50_000_000_000_000_000)
        );
        live.subDRDown = FeePolicy.Curve(
            FeePolicy.Point(0, 50_000_000_000_000_000),
            FeePolicy.Point(1_003_564_994_000_000_000, 20_000_000_000_000_000),
            FeePolicy.Point(1_028_564_994_000_000_000, 0),
            FeePolicy.Point(2_000_000_000_000_000_000, 0)
        );
        live.vmDRUp = FeePolicy.Curve(
            FeePolicy.Point(0, 0),
            FeePolicy.Point(1_000_000_000_000_000_000, 0),
            FeePolicy.Point(1_025_000_000_000_000_000, 50_000_000_000_000_000),
            FeePolicy.Point(1_076_250_000_000_000_000, 1_000_000_000_000_000_000)
        );
        live.vmDRDown = FeePolicy.Curve(
            FeePolicy.Point(928_571_429_000_000_000, 1_000_000_000_000_000_000),
            FeePolicy.Point(975_000_000_000_000_000, 50_000_000_000_000_000),
            FeePolicy.Point(1_000_000_000_000_000_000, 0),
            FeePolicy.Point(2_000_000_000_000_000_000, 0)
        );
        require(
            keccak256(abi.encode(live)) == 0xc7a784edb4669a4107c6f7110cb5504c4eecb13a75ec19af1c44a97396920b4a,
            "Base fees"
        );
    }

    function _configureCore(CoreDeployment memory d) internal override {
        // Explicit local operating configuration, applied before first issuance.
        // The Base snapshot configures the running vaults and the final cap.
        FeePolicy.Fees memory live = _baseFees();
        d.feePolicy.updateFeeParams(live, live);
        d.feePolicy
            .updateRebalanceParams(
                FeePolicy.Debasement(168, FeePolicy.Range(13_689_300_000_000, 1_642_710_500_000_000)),
                FeePolicy.Debasement(168, FeePolicy.Range(4_544_800_000_000, 547_570_200_000_000))
            );
        d.issuer.updateBondConfig(5e17, 28 days);
        d.issuer.updateIssuanceTimingConfig(7 days, 19 hours);
        d.controller.pauseUserOps(true);
        d.controller.updateDRTargets(2_847_475_019e9, 1_333_333_333_000_000_000);
        d.controller.updateValueCap(25e8);
        d.controller.updateMinCleanupVal(1_000_000);
        d.controller.updateRolloverEligibility(7 days);
        d.controller.updateLiquidityThresholds(1_000_000, 1e16);
        d.controller.updateRebalanceWindow(1 days, 18 hours, 1 days);
    }
}

/// @dev Historical Base settings for synthetic tests only. No production addresses or private keys.
library BaseSnapshot71454176 {
    function configure(DeployGenesisLocal.CoreDeployment memory core, DeployGenesisLocal.PeripheryDeployment memory p)
        internal
    {
        require(block.chainid == 31337, "Base profile requires a local chain");
        core.controller.updateValueCap(25e8);
        p.usdVault
            .updateTargetDR(
                1_053_564_994_000_000_000, IUsdVault.Range(1_047_835_644_900_000_000, 1_059_242_161_600_000_000)
            );
        p.usdVault.updateOpLimits(250e18, 5e15, 5e15);
        p.usdVault.updateSessionParams(8 hours, 1 hours, 30 minutes, 33e16);
        p.usdVault.updateOracleDeviationPerc(1e16);
        p.jrVault.updateRebalanceTimingParams(8 hours, 40 minutes);
        p.srVault.updateRebalanceTimingParams(8 hours, 50 minutes);
        p.srVault
            .updateTargetDR(
                1_053_564_994_000_000_000,
                IUnderlyingPerpVault.DRRange(1_050_706_901_900_000_000, 1_056_410_040_700_000_000)
            );
    }
}

contract DeployBaseLocal is Script {
    BaseInventory public baseInventory;

    function _genesisArtifact() internal pure virtual returns (string memory) {
        return "DeployBaseLocal.s.sol:BaseGenesisLocal";
    }

    function run()
        external
        returns (DeployGenesisLocal.CoreDeployment memory c, DeployGenesisLocal.PeripheryDeployment memory p)
    {
        require(block.chainid == 31337, "Base profile requires a local chain");
        DeployGenesisLocal local = DeployGenesisLocal(vm.deployCode(_genesisArtifact()));
        (c, p) = local.run();
        vm.startBroadcast(local.LOCAL_ADMIN());
        BaseSnapshot71454176.configure(c, p);
        BaseInventory inventory = new SessionInventory(p.usdVault, local.LOCAL_ADMIN());
        p.usdVault.updateSwapper(address(inventory), true);
        vm.stopBroadcast();
        baseInventory = inventory;
    }
}
