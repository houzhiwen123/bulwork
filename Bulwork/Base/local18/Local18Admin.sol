// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.24;

import {BondIssuer} from "../src/bond/BondIssuer.sol";
import {BondsManager} from "../src/bond/BondsManager.sol";
import {PerpController} from "../src/controller/PerpController.sol";
import {BaseSessionUsd} from "./BaseSessionUsd.sol";
import {FeePolicy} from "../src/policy/FeePolicy.sol";

/// @dev Separate local implementations. No storage, no mode switch, no public network deployments.
abstract contract OnlyLocal18 {
    error LocalChainRequired();

    constructor() {
        if (block.chainid != 31337) revert LocalChainRequired();
    }
}

contract Local18Issuer is OnlyLocal18, BondIssuer {
    function init(address manager, address asset) external override initializer {
        __Ownable_init(msg.sender);
        __Ownable2Step_init();
        __ReentrancyGuard_init();
        bondsManager = manager;
        underlying = asset;
        minIssueTimeIntervalSec = 7 days;
    }
}

contract Local18Manager is OnlyLocal18, BondsManager {
    function init(address implementation) external override initializer {
        __Ownable_init(msg.sender);
        __Ownable2Step_init();
        __ReentrancyGuard_init();
        trancheImpl = implementation;
    }

    function addIssuer(address who) external override onlyOwner {
        if (_allowedIssuers[who]) revert DuplicateIssuer();
        _allowedIssuers[who] = true;
    }

    function addAsset(address token) external override onlyOwner {
        if (_assetExists[token]) revert DuplicateAsset();
        _assets.push(token);
        _assetExists[token] = true;
    }

    function removeAsset(address token) external override onlyOwner {
        if (!_assetExists[token]) revert UnexpectedAsset();
        for (uint256 i; i < _assets.length; ++i) {
            if (_assets[i] != token) continue;
            _assets[i] = _assets[_assets.length - 1];
            _assets.pop();
            delete _assetExists[token];
            return; // The price mapping has its own lifecycle.
        }
        revert UnexpectedAsset();
    }

    function updateOracle(address token, address source) external override onlyOwner {
        oracles[token] = source;
    }
}

contract Local18Controller is OnlyLocal18, PerpController {
    function init(address asset, address sr, address jr) external override initializer {
        __Ownable_init(msg.sender);
        __Ownable2Step_init();
        __ReentrancyGuard_init();
        underlying = asset;
        perpSr = sr;
        perpJr = jr;
        keeper = msg.sender;
        targetSystemRatio = 3e18;
        targetPerpJrVM = 133e16;
        valueCap = type(uint256).max;
        minMaturitySec = 1;
        rebalanceFreqSec = 1 days;
    }
}

contract Local18Usd is OnlyLocal18, BaseSessionUsd {}

contract Local18Fees is OnlyLocal18, FeePolicy {
    /// @dev Initial parameters observed on an empty proxy. Operating fees are applied
    /// separately by the deployment, before any customer operation or issuance.
    function init() external override initializer {
        __Ownable_init(msg.sender);
        __Ownable2Step_init();
        Fees memory factory = Fees({
            subDRUp: Curve(Point(0, 0), Point(95e16, 0), Point(12e17, 5e16), Point(2e18, 1e18)),
            subDRDown: Curve(Point(66e16, 1e18), Point(9e17, 5e16), Point(12e17, 0), Point(2e18, 0)),
            vmDRUp: Curve(Point(0, 0), Point(95e16, 0), Point(105e16, 5e16), Point(12e17, 1e18)),
            vmDRDown: Curve(Point(8e17, 1e18), Point(95e16, 5e16), Point(105e16, 0), Point(2e18, 0)),
            basePerc: 0,
            flashBasePerc: 5e15
        });
        perpSrFees = factory;
        perpJrFees = factory;
        perpSrDebasement = Debasement(30, Range(5e15, 25e15));
        perpJrDebasement = Debasement(30, Range(5e15, 25e15));
        protocolFeeCollector = msg.sender;
    }

    function updateFeeParams(Fees calldata sr, Fees calldata jr) external override onlyOwner {
        _checkSchedule(sr);
        _checkSchedule(jr);
        perpSrFees = sr;
        perpJrFees = jr;
    }

    function _checkSchedule(Fees calldata schedule) private pure {
        _checkShape(schedule.subDRUp);
        _checkShape(schedule.subDRDown);
        _checkShape(schedule.vmDRUp);
        _checkShape(schedule.vmDRDown);
        if (schedule.basePerc > 1e18 || schedule.flashBasePerc > 1e18) revert InvalidPerc();
    }

    function _checkShape(Curve calldata line) private pure {
        if (!(line.p1.x < line.p2.x && line.p2.x < line.p3.x && line.p3.x < line.p4.x)) revert InvalidParamDefn();
        // The first segment must have a nonnegative y-intercept. Its slope may be positive.
        if (line.p1.y * line.p2.x < line.p2.y * line.p1.x) revert InvalidParamDefn();
        if (line.p4.y < line.p3.y) revert InvalidParamDefn();
    }
}
