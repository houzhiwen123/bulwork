// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {DeployGenesisLocal} from "../script/DeployGenesisLocal.s.sol";
import {BaseSnapshot71454176, DeployBaseLocal} from "../script/DeployBaseLocal.s.sol";
import {IUsdVaultController, IUsdVaultPriceOracle} from "../src/vault/UsdVault.sol";

contract BaseSnapshotTest is Test {
    function testLocalOnlyProfile() public {
        DeployBaseLocal d = new DeployBaseLocal();
        vm.chainId(8453);
        vm.expectRevert("Base profile requires a local chain");
        d.run();
    }

    function testSnapshotSettingsOnFreshDeployment() public {
        DeployBaseLocal deployer = new DeployBaseLocal();
        (DeployGenesisLocal.CoreDeployment memory c, DeployGenesisLocal.PeripheryDeployment memory p) = deployer.run();
        assertTrue(p.usdVault.isSwapper(address(deployer.baseInventory())));
        assertEq(address(deployer.baseInventory().vault()), address(p.usdVault));
        assertEq(c.controller.valueCap(), 25e8);
        assertEq(c.controller.targetSystemRatio(), 2_847_475_019_000_000_000);
        assertEq(c.controller.targetPerpJrVM(), 1_333_333_333_000_000_000);
        assertEq(p.usdVault.targetDR(), 1_053_564_994_000_000_000);
        assertEq(p.usdVault.minOpUsdVal(), 250e18);
        assertEq(p.usdVault.activeRebalanceDelaySec(), 1800);
        assertEq(p.usdVault.rebalanceFreqSec(), 28800);
        assertEq(p.usdVault.rebalanceOffsetSec(), 3600);
        assertEq(p.usdVault.oracleDeviationPerc(), 1e16);
        assertEq(p.usdVault.maxDeploymentVelocityPerc(), 33e16);
        assertEq(p.usdVault.maxFlashMintFeePerc(), 5e15);
        assertEq(p.usdVault.maxFlashRedeemFeePerc(), 5e15);
        assertEq(p.jrVault.rebalanceOffsetSec(), 2400);
        assertEq(p.srVault.rebalanceOffsetSec(), 3000);
        (uint96 lower, uint96 upper) = p.usdVault.eqDRRange();
        assertEq(lower, 1_047_835_644_900_000_000);
        assertEq(upper, 1_059_242_161_600_000_000);
        (lower, upper) = p.srVault.eqDRRange();
        assertEq(lower, 1_050_706_901_900_000_000);
        assertEq(upper, 1_056_410_040_700_000_000);
    }

    function testCapacityBeforeAfterAndBandEdges() public {
        DeployGenesisLocal local = DeployGenesisLocal(vm.deployCode("DeployGenesisLocal.s.sol:DeployGenesisLocal"));
        (DeployGenesisLocal.CoreDeployment memory c, DeployGenesisLocal.PeripheryDeployment memory p) = local.run();
        address ctl = address(c.controller);
        IUsdVaultController.SystemState memory reserves = IUsdVaultController.SystemState(
            IUsdVaultController.PerpState(6287207900631, 142555379, 5747036735807773),
            IUsdVaultController.PerpState(44937622348471, 426838268, 1332060451524463594)
        );
        vm.mockCall(ctl, abi.encodeCall(IUsdVaultController.systemReserveState, ()), abi.encode(reserves));
        vm.mockCall(
            address(c.underlyingOracle),
            abi.encodeCall(IUsdVaultPriceOracle.getValidPrice, ()),
            abi.encode(uint256(44911069295640000000000))
        );
        p.usd.mint(address(p.usdVault), 73_386_034_582 - p.usd.balanceOf(address(p.usdVault)));
        _ratio(ctl, 1_051_525_519_936_916_674);
        (uint256 amount,, bool minting,,) = p.usdVault.rebalanceCapacity();
        assertEq(amount, 3_333_301);
        assertTrue(minting);
        vm.startPrank(local.LOCAL_ADMIN());
        BaseSnapshot71454176.configure(c, p);
        vm.stopPrank();
        (amount,, minting,,) = p.usdVault.rebalanceCapacity();
        assertEq(amount, 0);
        assertFalse(minting);
        (uint96 lo, uint96 hi) = p.usdVault.eqDRRange();
        _ratio(ctl, lo);
        (amount,,,,) = p.usdVault.rebalanceCapacity();
        assertEq(amount, 0);
        _ratio(ctl, hi);
        (amount,,,,) = p.usdVault.rebalanceCapacity();
        assertEq(amount, 0);
    }

    function _ratio(address ctl, uint256 dr) private {
        vm.mockCall(
            ctl, abi.encodeCall(IUsdVaultController.systemDeviations, ()), abi.encode(dr, uint256(999045338893109030))
        );
    }
}
