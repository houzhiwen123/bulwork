// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

contract MockPriceOracle {
    error InvalidPrice();

    uint256 public price;

    constructor(uint256 price_) {
        price = price_;
    }

    function setPrice(uint256 price_) external {
        price = price_;
    }

    function getValidPrice() public view returns (uint256) {
        if (price == 0) revert InvalidPrice();
        return price;
    }

    function cachePrice() external view {
        getValidPrice();
    }

    function resetCache() external {}
}
