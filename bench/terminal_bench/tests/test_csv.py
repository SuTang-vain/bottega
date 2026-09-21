"""A result file is read back by everything downstream, so a row is one row.

A provider's refusal is a JSON body — commas, quotes, a newline — and it lands
in a trial's `error` or `outcome`. Written by hand, one such field split a
record into three and put half an error message in the `agent` column.
"""

import csv
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import bench  # noqa: E402

REFUSAL = 'inference error: 400: {"error":{"message":"Provider returned error",\n"code":400}}'


class WriteCsv(unittest.TestCase):
    def test_a_field_with_commas_quotes_and_a_newline_is_still_one_row(self):
        run = bench.AgentRun(
            label="bottega",
            trials=[
                bench.Trial("bottega", "regex-chess", "regex-chess__a", False, outcome=REFUSAL),
                bench.Trial("bottega", "build-pov-ray", "build-pov-ray__b", True, steps=79),
            ],
        )
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "out.csv"
            bench.write_csv([run], path)
            with path.open(newline="") as file:
                rows = list(csv.DictReader(file))
        self.assertEqual([row["agent"] for row in rows], ["bottega", "bottega"])
        self.assertEqual(rows[0]["outcome"], REFUSAL)
        self.assertEqual([row["resolved"] for row in rows], ["fail", "pass"])
        self.assertEqual(rows[1]["steps"], "79")


if __name__ == "__main__":
    unittest.main()
