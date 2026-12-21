"""Compare compiled entry points with dated public ABI projections. No RPC needed."""
import json
from pathlib import Path
import sys


def canonical(param):
    if not param["type"].startswith("tuple"):
        return param["type"]
    return "(" + ",".join(map(canonical, param["components"])) + ")" + param["type"][5:]


def projection(abi):
    functions = {}
    for item in abi:
        if item["type"] != "function":
            continue
        signature = item["name"] + "(" + ",".join(map(canonical, item["inputs"])) + ")"
        functions[signature] = [item["stateMutability"], list(map(canonical, item["outputs"]))]
    return functions


def without_internal_names(value):
    if isinstance(value, list):
        return [without_internal_names(v) for v in value]
    if isinstance(value, dict):
        return {k: without_internal_names(v) for k, v in value.items() if k != "internalType"}
    return value


def check():
    root = Path(__file__).resolve().parents[1]
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else root / "out"
    ev = root / "evidence"
    reference = json.loads((ev / "base-public-abi-20261217.json").read_text())
    total = 0
    for name, target in reference["modules"].items():
        artifact = json.loads((out / (name + ".sol") / (name + ".json")).read_text())
        functions = projection(artifact["abi"])
        for signature, expected in target["functions"].items():
            if functions.get(signature) != expected:
                raise ValueError(f"{name}: mismatch in {signature}")
            total += 1
        if "named" in target:
            public = target["named"]
            selected = [f for f in artifact["abi"] if f["type"] == "function" and
                        any(x["name"] == f["name"] and len(x["inputs"]) == len(f["inputs"]) for x in public)]
            if without_internal_names(selected) != public:
                raise ValueError(f"{name}: tuple names or order changed")
        for selector in target.get("selectors", []):
            if selector not in artifact["methodIdentifiers"].values():
                raise ValueError(f"{name}: missing selector {selector}")
        print(name, len(target["functions"]), "public shapes matched")
    pair = reference["modules"]["IBasePairRouter"]
    lock = json.loads((ev / "pair-router-redeem-entry-closure.json").read_text())["versionLock"]
    natural = json.loads((ev / "pair-router-natural-deposit-vectors.json").read_text())
    if not (lock["chainId"] == natural["chainId"] == 8453 and
            lock["targetRouter"].lower() == natural["router"].lower() == pair["address"].lower() and
            lock["runtimeCodehash"] == pair["runtimeCodehash"] and lock["selector"] == "0xb2a72016" and
            natural["depositSelector"] == "0x0176cb45" and len(natural["vectors"]) == 5 and
            all(x["status"] == 1 for x in natural["vectors"])):
        raise ValueError("Existing target evidence no longer matches the public pair interface")
    compiled = json.loads((out / "PairRouter.sol/PairRouter.json").read_text())
    if "be0dd909" not in compiled["methodIdentifiers"].values():
        raise ValueError("Missing local refund protection")
    print(total, "public functions checked. Interface checks only. Historical transactions were not replayed.")


if __name__ == "__main__":
    check()
