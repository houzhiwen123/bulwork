// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IUsdVault} from "../../src/interfaces/IUsdVault.sol";
import {IUnderlyingPerpVault} from "../../src/interfaces/IUnderlyingPerpVault.sol";
import {BondsManager} from "../../src/bond/BondsManager.sol";
import {BondIssuer} from "../../src/bond/BondIssuer.sol";
import {PerpController} from "../../src/controller/PerpController.sol";
import {PerpToken} from "../../src/perp/PerpToken.sol";
import {PerpBalancer} from "../../src/policy/PerpBalancer.sol";
import {FeePolicy} from "../../src/policy/FeePolicy.sol";
import {IPerpToken} from "../../src/interfaces/IPerpToken.sol";
import {IBondsManager} from "../../src/interfaces/IBondsManager.sol";
import {Local18Perp} from "../../local18/Local18Perps.sol";
import {DiffFeePolicy} from "../differential/DiffFeePolicy.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

import {BaseBehavior} from "./Base18.t.sol";

contract FixtureDex {
    address public immutable usd;
    address public immutable underlying;

    constructor(address usd_, address underlying_) {
        usd = usd_;
        underlying = underlying_;
    }

    function isHealthy() external pure returns (bool) {
        return true;
    }
}

/// Read only pinned bytecode. Run it on empty local instances with synthetic inputs.
/// This suite inherits the very same assertions as the Base entry point.
contract ReferenceBehaviorTest is BaseBehavior {
    string private archive;

    function _read(string memory origin, bytes32 digest, bytes memory init) private returns (address) {
        string memory params = string.concat(
            '["', origin, '",{"blockHash":"0xdb9bad3afb92be495040283f6a955d58f28507f7f2dd994f4fe4341bc3a84d93"}]'
        );
        bytes memory runtime = vm.rpc(archive, "eth_getCode", params);
        assertEq(keccak256(runtime), digest, "reference runtime mismatch");
        address target = address(uint160(uint256(keccak256(abi.encode(digest, "synthetic local implementation")))));
        vm.etch(target, runtime);
        vm.prank(ADMIN);
        return address(new ERC1967Proxy(target, init));
    }

    function setUp() public {
        require(block.chainid == 31337);
        archive = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(archive).length == 0) vm.skip(true, "historical read endpoint required");
        core.underlying = new MockERC20("Testing", "TEST", 8);
        core.manager = BondsManager(
            _read(
                "0x427758ed7ba97d3602125f957cd9e6716fddaac2",
                0xb2318665f51d6ea433c3f7ac358765d48a4dace3da3e708bdaa94f54ef6a16c6,
                abi.encodeCall(BondsManager.init, (address(0)))
            )
        );
        core.issuer = BondIssuer(
            _read(
                "0xe024bd4967185456df3de7d2365919b5fb89763b",
                0x2a5e0beeb8cdfd88b98395e5e11dccdb915a7be3f8e5e9502819aaa67864cbe8,
                abi.encodeCall(BondIssuer.init, (address(core.manager), address(core.underlying)))
            )
        );
        vm.startPrank(ADMIN);
        core.issuer.updateBondConfig(5e17, 28 days);
        core.issuer.updateIssuanceTimingConfig(7 days, 19 hours);
        vm.stopPrank();
        core.feePolicy = FeePolicy(
            _read(
                "0x9cefc3cf756c6b2a7568b0539c956f1dd5691900",
                0x2147e3a9366e8e48e04b2827d3e646c80c4adbe14cac06f490f9dc057ec4a755,
                abi.encodeCall(FeePolicy.init, ())
            )
        );
        core.controller = PerpController(
            _read(
                "0x16e324bae2098317477129a5e71f770bff51f02a",
                0xc18d3bcb6fb9e0f54b93f7d431901e13ee879a86502da786841e2f12d9606e31,
                abi.encodeCall(PerpController.init, (address(core.underlying), address(0), address(0)))
            )
        );
        core.perpSr = PerpToken(
            _read(
                "0x96fc14b136300f9136c0d589ed7a787b66571574",
                0x1d57fb7d55c334bb60b1a6cf666790a5e3e95d24ea6044a1a70a5e5762ce1a53,
                abi.encodeCall(PerpToken.init, ("Senior", "SR", address(core.underlying), address(core.controller)))
            )
        );
        core.perpJr = PerpToken(
            _read(
                "0x8e9ed1138060434e56a5f7965017391c93631529",
                0xa34e6fcb0bf4e6b4ad9978a870df69fd9adb607f572e2cfad291c12c093d0ebb,
                abi.encodeCall(PerpToken.init, ("Junior", "JR", address(core.underlying), address(core.controller)))
            )
        );
        ext.usd = address(new MockERC20("Test USD", "USD", 6));
        ext.dexStrategy = address(new FixtureDex(ext.usd, address(core.underlying)));
        FixtureController deps = new FixtureController(address(core.underlying), address(core.perpSr));
        ext.usdVault = IUsdVault(
            _read(
                "0x10bedf7a3093955e00a87472a1a6df691b797cd8",
                0xa29138d3869545768495255f1a0512b0da30cfbde3f733a60ce83dc188c0a1b4,
                abi.encodeWithSignature(
                    "init(string,string,address,address,address)", "USD", "USD", ext.usd, address(deps), ext.dexStrategy
                )
            )
        );
    }
}

contract FixtureController {
    address public immutable underlying;
    address public immutable perpSr;

    constructor(address asset, address sr) {
        underlying = asset;
        perpSr = sr;
    }
}
