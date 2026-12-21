"""Read-only analysis of observed automatic quotes. Deliberately not an order builder."""
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WAD = 10**18


def estimate_jr_bps(row, system_ratio):
    """First-order mix to reach target DR, before fees, swaps and rounding."""
    raw, action = row["readings"], row["request"]
    expected = row["response"]["expected"]
    if "jrShare" in action or int(action["usdAmtIn"]) or int(raw["59356c5c"]):
        raise ValueError("model covers automatic cbBTC-only deposits in a fully deployed JR vault")
    total = int(action["underlyingAmtIn"])
    sr_supply, sr_value, _, _, jr_value, _ = map(int, raw["state"])
    senior = int(raw["77b2ad30"]) * sr_value // sr_supply
    exposure = senior * int(raw["spot"])
    full = exposure + int(raw["048e1399"]) * 10**20
    target = int(expected["targetSubDR"]) * system_ratio
    # (JR + x)/(SR + (total - x)*exposure/full) = target / WAD**2
    top = (sr_value*target - jr_value*WAD**2)*full + total*exposure*target
    bottom = total*(WAD**2*full + exposure*target)
    return min(10000,max(0,(top*10000 + bottom//2)//bottom))


def main():
    rows = json.loads((ROOT/"evidence/base-automatic-quoting.json").read_text())
    config = json.loads((ROOT/"config/base-71454176.json").read_text())
    ratio = int(config["markets"]["controller"]["targetSystemRatio"])
    assert len(rows) == 6
    # Independently solve the original quote from pool data and intermediate
    # public simulations. Compare final weights only after computing the order.
    replay = subprocess.check_output(["node", "tests/base-auto.mjs", "--report"],
                                     cwd=ROOT/"frontend", text=True)
    solved = json.loads(replay.splitlines()[0])
    automatic = 0
    for row in rows:
        r = row["response"]
        a = row["request"]
        assert row["readings"]["block"] == r["block"] and r["network"] == "base"
        assert all(r["order"][k] == a[k] for k in ("usdAmtIn","underlyingAmtIn"))
        if "jrShare" in a:
            assert int(r["expected"]["usdVaultNotes"]) > 0 and int(r["expected"]["jrVaultNotes"]) > 0
            print(r["block"],"manual split produces two positive note amounts")
            continue
        automatic += 1
        proposed = estimate_jr_bps(row,ratio)
        observed = (int(r["expected"]["jrShare"])*10000 + WAD//2)//WAD
        assert abs(proposed-observed) <= 5
        if int(a["underlyingAmtIn"]) == 100000:
            assert int(r["expected"]["usdVaultNotes"]) == 0 and observed == 10000
        final = int(solved[str(r["block"])])
        assert final == int(r["expected"]["jrShare"])
        print(r["block"],"first estimate (bp)",proposed,"final (bp)",(final*10000+WAD//2)//WAD,
              "published (bp)",observed,"final delta (raw)",final-int(r["expected"]["jrShare"]))
    assert automatic==5
    print("Historical only. Exact final share checked separately from first-order estimate.")


if __name__ == "__main__":
    main()
