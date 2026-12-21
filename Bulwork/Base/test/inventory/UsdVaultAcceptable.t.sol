// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {IUsdVault} from "../../src/interfaces/IUsdVault.sol";
import {UsdVault} from "../../src/vault/UsdVault.sol";

contract InventoryQuoteOracle {
    uint256 public price;

    constructor(uint256 price_) {
        price = price_;
    }

    function setPrice(uint256 price_) external {
        price = price_;
    }

    function getValidPrice() external view returns (uint256) {
        return price;
    }
}

contract InventoryQuoteController {
    address public immutable underlyingOracle;

    constructor(address oracle_) {
        underlyingOracle = oracle_;
    }
}

contract UsdVaultAcceptableTest is Test {
    MockERC20 private usd;
    MockERC20 private perp;
    MockERC20 private underlying;
    InventoryQuoteOracle private oracle;
    UsdVault private vault;

    function setUp() public {
        usd = new MockERC20("USD", "USD", 6);
        perp = new MockERC20("Perp", "PERP", 18);
        underlying = new MockERC20("Underlying", "UND", 8);
        oracle = new InventoryQuoteOracle(77_368_295_716_660_000_000_000);
        InventoryQuoteController controller = new InventoryQuoteController(address(oracle));
        UsdVault implementation = new UsdVault();
        ERC1967Proxy proxy = new ERC1967Proxy(
            address(implementation),
            abi.encodeCall(
                UsdVault.initLocal,
                ("USD Vault", "USDV", address(usd), address(perp), address(underlying), address(controller))
            )
        );
        vault = UsdVault(address(proxy));
    }

    function testObservedQuoteEdgeCasesAndUnsupportedTokens() public {
        assertFalse(_acceptable(address(usd), address(underlying), 0, 1));
        assertTrue(_acceptable(address(usd), address(underlying), 1, 0));
        assertTrue(_acceptable(address(underlying), address(usd), 1, 1));
        vm.expectRevert(UsdVault.UnrecognizedAsset.selector);
        _acceptable(address(perp), address(usd), 1, 1);
    }

    function testRedeemBoundaryMatchesTargetOutputSideValuation() public view {
        assertTrue(_acceptable(address(usd), address(underlying), 731_851_567, 955_486));
        assertTrue(_acceptable(address(usd), address(underlying), 731_851_567, 955_487));
        assertFalse(_acceptable(address(usd), address(underlying), 731_851_567, 955_488));
        assertTrue(_acceptable(address(usd), address(underlying), 123_457, 161));
        assertFalse(_acceptable(address(usd), address(underlying), 123_457, 162));
    }

    function testMintQuoteAppliesMarginAfterRawUsdConversion() public {
        oracle.setPrice(77_759_215_172_770_000_000_000);
        assertTrue(_acceptable(address(underlying), address(usd), 2_158_294, 1_695_055_199));
        assertFalse(_acceptable(address(underlying), address(usd), 2_158_294, 1_695_055_200));
        assertTrue(_acceptable(address(underlying), address(usd), 1, 784));
        assertFalse(_acceptable(address(underlying), address(usd), 1, 785));
    }

    function _acceptable(address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut)
        private
        view
        returns (bool)
    {
        return vault.isAcceptable(IUsdVault.SwapParams(tokenIn, tokenOut, amountIn, amountOut));
    }
}
