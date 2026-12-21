// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Round18StaleOrderProbe} from "./Round18StaleOrderProbe.t.sol";
import {PerpBalancer} from "../../src/policy/PerpBalancer.sol";

contract Round18LocalVariant is Round18StaleOrderProbe {
    address private local;

    function setUp() public override {
        local = address(new PerpBalancer());
    }

    function balancerUnderTest() internal view override returns (address) {
        return local;
    }
}
