// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {BondIssuer} from "../src/bond/BondIssuer.sol";

contract BondIssuerAdminCompatibilityTest is Test {
    uint256 private constant WAD = 1e18;

    BondIssuer private issuer;

    function setUp() public {
        BondIssuer implementation = new BondIssuer();
        issuer = BondIssuer(
            address(
                new ERC1967Proxy(
                    address(implementation), abi.encodeCall(BondIssuer.init, (address(0xB0A0), address(0xCBB7)))
                )
            )
        );
    }

    function testBondConfigMatchesTargetExactBoundaries() public {
        issuer.updateBondConfig(uint64(WAD - 1), 1);
        assertEq(issuer.srTrancheRatio(), WAD - 1);
        assertEq(issuer.maxMaturitySec(), 1);

        vm.expectRevert(BondIssuer.InvalidPerc.selector);
        issuer.updateBondConfig(uint64(WAD), 1);
        assertEq(issuer.srTrancheRatio(), WAD - 1);
        assertEq(issuer.maxMaturitySec(), 1);

        issuer.updateBondConfig(uint64(WAD - 1), 0);
        assertEq(issuer.srTrancheRatio(), WAD - 1);
        assertEq(issuer.maxMaturitySec(), 0);
    }

    function testIssuanceTimingMatchesTargetExactBoundaries() public {
        issuer.updateIssuanceTimingConfig(2, 2);
        assertEq(issuer.minIssueTimeIntervalSec(), 2);
        assertEq(issuer.issueWindowOffsetSec(), 2);

        vm.expectRevert(BondIssuer.InvalidParamDefn.selector);
        issuer.updateIssuanceTimingConfig(2, 3);
        assertEq(issuer.minIssueTimeIntervalSec(), 2);
        assertEq(issuer.issueWindowOffsetSec(), 2);

        vm.expectRevert(BondIssuer.InvalidParamDefn.selector);
        issuer.updateIssuanceTimingConfig(0, 0);
        assertEq(issuer.minIssueTimeIntervalSec(), 2);
        assertEq(issuer.issueWindowOffsetSec(), 2);
    }
}
