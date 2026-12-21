// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {FeePolicy} from "../../src/policy/FeePolicy.sol";

library DiffFeePolicy {
    function readFees(FeePolicy policy, bool senior) internal view returns (FeePolicy.Fees memory fees) {
        if (senior) {
            (
                FeePolicy.Curve memory subDRUp,
                FeePolicy.Curve memory subDRDown,
                FeePolicy.Curve memory vmDRUp,
                FeePolicy.Curve memory vmDRDown,
                uint64 basePerc,
                uint64 flashBasePerc
            ) = policy.perpSrFees();
            return FeePolicy.Fees(subDRUp, subDRDown, vmDRUp, vmDRDown, basePerc, flashBasePerc);
        }

        (
            FeePolicy.Curve memory jrSubDRUp,
            FeePolicy.Curve memory jrSubDRDown,
            FeePolicy.Curve memory jrVmDRUp,
            FeePolicy.Curve memory jrVmDRDown,
            uint64 jrBasePerc,
            uint64 jrFlashBasePerc
        ) = policy.perpJrFees();
        return FeePolicy.Fees(jrSubDRUp, jrSubDRDown, jrVmDRUp, jrVmDRDown, jrBasePerc, jrFlashBasePerc);
    }

    function readDebasement(FeePolicy policy, bool senior)
        internal
        view
        returns (FeePolicy.Debasement memory debasement)
    {
        if (senior) {
            (uint64 lag, FeePolicy.Range memory limits) = policy.perpSrDebasement();
            return FeePolicy.Debasement(lag, limits);
        }
        (uint64 jrLag, FeePolicy.Range memory jrLimits) = policy.perpJrDebasement();
        return FeePolicy.Debasement(jrLag, jrLimits);
    }
}
