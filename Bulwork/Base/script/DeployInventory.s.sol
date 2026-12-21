// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {Inventory} from "../src/inventory/Inventory.sol";

contract DeployInventory is Script {
    address private constant BASE_VAULT = 0xe356D1Ed9AD82cCc79E70F50aBCE08057e8d75F3;
    address private constant BASE_USD = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address private constant BASE_UNDERLYING = 0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf;
    address private constant BASE_COW_ROUTER = 0x9da8B48441583a2b93e2eF8213aAD0EC0b392C69;
    address private constant BASE_SETTLEMENT = 0x9008D19f58AAbD9eD0D60971565AA8510560ab41;
    address private constant BASE_MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    address private constant BASE_HOOKS_TRAMPOLINE = 0x60Bf78233f48eC42eE3F101b9a05eC7878728006;
    address private constant BASE_COW_RELAYER = 0xC92E8bdf79f0507f65a392b0ab4667716BFE0110;
    address private constant BASE_COMPOSABLE_COW = 0xfdaFc9d1902f4e0b84f65F49f244b32b31013b74;

    function run() external returns (Inventory inventory) {
        address vault = vm.envOr("INVENTORY_VAULT", BASE_VAULT);
        address usd = vm.envOr("INVENTORY_USD", BASE_USD);
        address underlying = vm.envOr("INVENTORY_UNDERLYING", BASE_UNDERLYING);
        address cowRouter = vm.envOr("INVENTORY_COW_ROUTER", BASE_COW_ROUTER);
        address settlement = vm.envOr("INVENTORY_SETTLEMENT", BASE_SETTLEMENT);
        address lender = vm.envOr("INVENTORY_LENDER", BASE_MORPHO);
        address hooksTrampoline = vm.envOr("INVENTORY_HOOKS_TRAMPOLINE", BASE_HOOKS_TRAMPOLINE);
        address cowRelayer = vm.envOr("INVENTORY_COW_RELAYER", BASE_COW_RELAYER);
        address composableCow = vm.envOr("INVENTORY_COMPOSABLE_COW", BASE_COMPOSABLE_COW);

        vm.startBroadcast();
        inventory = new Inventory(
            vault, usd, underlying, cowRouter, settlement, lender, hooksTrampoline, cowRelayer, composableCow
        );
        vm.stopBroadcast();

        console2.log("Inventory", address(inventory));
        console2.log("Vault", vault);
        console2.log("USD", usd);
        console2.log("Underlying", underlying);
        console2.log("Governance authorization calldata (vault.updateSwapper(inventory,true)):");
        console2.logBytes(abi.encodeWithSignature("updateSwapper(address,bool)", address(inventory), true));
        console2.log("Execute the authorization through Vault governance after deployment.");
    }
}
