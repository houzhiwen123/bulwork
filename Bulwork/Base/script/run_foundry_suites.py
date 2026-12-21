#!/usr/bin/env python3
"""Run every discovered test file in a separate native Solidity compilation unit."""
import argparse
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--shards", type=int, default=1)
    parser.add_argument("--shard", type=int, default=0, help="Zero-based shard number")
    args = parser.parse_args()
    if args.shards < 1 or not 0 <= args.shard < args.shards:
        parser.error("shard must be between 0 and shards minus one")

    files = sorted(p.relative_to(ROOT).as_posix() for p in (ROOT / "test").rglob("*.t.sol"))
    selected = files[args.shard::args.shards]
    if not selected:
        parser.error("no test files selected")
    print(f"Running {len(selected)} of {len(files)} test files", flush=True)
    for path in selected:
        print(f"\nRunning {path}", flush=True)
        command = ["forge", "test", "--offline", "--no-dynamic-test-linking",
                   "--match-path", path, "--color", "never", "-v"]
        with subprocess.Popen(command, cwd=ROOT, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, text=True) as process:
            discovered = False
            for line in process.stdout:
                print(line, end="", flush=True)
                if line.startswith("Ran ") and f" for {path}:" in line:
                    discovered = True
            status = process.wait()
        if status:
            return status
        if not discovered:
            print(f"No runnable test suite found in {path}", file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
