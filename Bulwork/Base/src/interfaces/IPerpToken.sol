// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {PerpBalancer} from "../policy/PerpBalancer.sol";

interface IPerpToken {
    struct BondDeposit {
        bytes32 bondID;
        uint256 underlyingAmt;
    }

    struct ReserveTokens {
        uint256 underlyingBal;
        PerpBalancer.TokenAmount[] trancheTokens;
    }

    function underlying() external view returns (address);
    function bondsManager() external view returns (address);
    function controller() external view returns (address);
    function totalSupply() external view returns (uint256);
    function balanceOf(address account) external view returns (uint256);
    function mintTo(address to, uint256 amount) external;
    function burnFrom(address from, uint256 amount) external;
    function registerTranche(address tranche) external returns (bool registered);
    function transferReservesTo(address to, PerpBalancer.ReserveAmounts calldata amounts) external;
    function handleTransferReservesIn(PerpBalancer.ReserveAmounts calldata amounts) external;
    function handleMint2TrancheIn(address tranche) external;
    function recover() external returns (bool recovered);
    function logBalance(address token) external returns (uint256 balance);
    function primeApproval(address spender) external;
    function revokeApproval(address spender) external;
    function bondDepositsForRollover(address manager, BondDeposit[] calldata deposits) external;
    function reserveData() external view returns (PerpBalancer.ReserveData memory);
    function reserves() external view returns (ReserveTokens memory);
}
