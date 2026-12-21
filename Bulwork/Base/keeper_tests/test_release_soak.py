from __future__ import annotations

import unittest

from keeper.release_soak import _reused_forge_result, parse_invariant_stats


class ReleaseSoakUnitTests(unittest.TestCase):
    def test_invariant_call_table_is_summed_exactly(self) -> None:
        output = """
| Contract                    | Selector      | Calls | Reverts | Discards |
|-----------------------------+---------------+-------+---------+----------|
| FullProtocolStatefulHandler | pairDeposit   | 100   | 3       | 0        |
| FullProtocolStatefulHandler | pairRedeem    | 120   | 9       | 1        |
| AnotherHandler              | ignored       | 999   | 999     | 999      |
"""
        result = parse_invariant_stats(output)
        self.assertEqual(result["totalCalls"], 220)
        self.assertEqual(result["totalReverts"], 12)
        self.assertEqual(result["totalDiscards"], 1)
        self.assertEqual(set(result["actions"]), {"pairDeposit", "pairRedeem"})

    def test_missing_handler_rows_are_rejected(self) -> None:
        with self.assertRaisesRegex(AssertionError, "no invariant call rows"):
            parse_invariant_stats("Suite result: ok")

    def test_only_successful_forge_logs_can_be_reused(self) -> None:
        import tempfile
        from pathlib import Path

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "forge.log"
            path.write_text("Suite result: ok. 5 passed; 0 failed; 0 skipped;", encoding="utf-8")
            self.assertTrue(_reused_forge_result(path)["reused"])
            path.write_text("Suite result: FAILED. 4 passed; 1 failed;", encoding="utf-8")
            with self.assertRaisesRegex(AssertionError, "unsuccessful Forge log"):
                _reused_forge_result(path)


if __name__ == "__main__":
    unittest.main()
