"""The trial reader's judgement calls, which decide whether a measurement counts.

`agent_finished` tells a run that stopped from a run that was stopped, per
harness, from the log each leaves behind; `canonical` maps the name a job
directory carries to the harness it measured; `usage` adds trials up the way
one trial reads itself. All are cheap to get wrong in a way no report would
notice — a renamed marker turns every trial into "cut off", and the numbers
quietly shrink.
"""

import sys
import tempfile
import unittest
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import providers  # noqa: E402
import trials  # noqa: E402

MODEL = "openrouter/anthropic/claude-opus-5"
CARD = providers.card(MODEL)


def trial_with_log(root: Path, name: str, text: str) -> Path:
    trial = root / "task__abc"
    (trial / "agent").mkdir(parents=True)
    (trial / "agent" / name).write_text(text)
    return trial


class Canonical(unittest.TestCase):
    def test_the_old_name_reads_as_bottega(self):
        self.assertEqual(trials.canonical("viewport"), "bottega")
        self.assertEqual(trials.canonical("blit"), "bottega")
        self.assertEqual(trials.canonical("pi-umwelt"), "pi-bottega")

    def test_current_names_are_themselves(self):
        for name in trials.AGENTS:
            self.assertEqual(trials.canonical(name), name)


class Harnesses(unittest.TestCase):
    """One table names the harnesses; everything keyed by harness must cover it."""

    def test_every_harness_has_a_reader_a_marker_and_a_harbor_id(self):
        for name in trials.AGENTS:
            self.assertIn(name, trials.READERS)
            self.assertIn(name, trials.FINISHED)
            self.assertIn(":", trials.HARBOR_AGENT[name])

    def test_the_old_name_is_read_like_bottega(self):
        self.assertIs(trials.READERS["viewport"], trials.READERS["bottega"])


class Usage(unittest.TestCase):
    def test_a_total_reads_like_one_trial(self):
        a = trials.Trial(
            "bottega",
            "t",
            "1",
            tokens=Counter(fresh=100, cache_read=300, cache_write=100, output=10),
            model=MODEL,
        )
        b = trials.Trial(
            "bottega",
            "t",
            "2",
            tokens=Counter(fresh=100, cache_read=100, cache_write=300, output=10),
            model=MODEL,
        )
        total = trials.usage([a, b])
        self.assertEqual(trials.prompt_of(total), a.prompt_tokens + b.prompt_tokens)
        self.assertAlmostEqual(trials.cache_hit_of(total), 400 / 1000)
        self.assertAlmostEqual(trials.cost_of(total, CARD), a.cost + b.cost)
        self.assertAlmostEqual(
            trials.cost_of(total, CARD, trials.PROMPT),
            trials.cost_of(total, CARD) - 20 * CARD["output"] / 1e6,
        )


class Finished(unittest.TestCase):
    def test_bottega_finished_when_it_printed_its_result(self):
        with tempfile.TemporaryDirectory() as tmp:
            trial = trial_with_log(Path(tmp), "bottega.log", 'step 3\nBOTTEGA_RESULT {"outcome":"done"}\n')
            self.assertTrue(trials.agent_finished(trial, "bottega"))

    def test_bottega_still_reads_the_older_markers(self):
        for marker in trials.FORMER_MARKERS:
            with tempfile.TemporaryDirectory() as tmp:
                trial = trial_with_log(Path(tmp), "bottega.log", f"{marker} {{}}\n")
                self.assertTrue(trials.agent_finished(trial, "bottega"), marker)

    def test_a_killed_bottega_run_did_not_finish(self):
        with tempfile.TemporaryDirectory() as tmp:
            trial = trial_with_log(Path(tmp), "bottega.log", "step 1\nstep 2\n")
            self.assertFalse(trials.agent_finished(trial, "bottega"))

    def test_pi_bottega_finished_when_pi_settled(self):
        with tempfile.TemporaryDirectory() as tmp:
            trial = trial_with_log(
                Path(tmp), "pi-bottega.log", '{"type":"turn_end"}\n{"type":"agent_settled"}\n'
            )
            self.assertTrue(trials.agent_finished(trial, "pi-bottega"))
        with tempfile.TemporaryDirectory() as tmp:
            trial = trial_with_log(Path(tmp), "pi-bottega.log", '{"type":"turn_end"}\n')
            self.assertFalse(trials.agent_finished(trial, "pi-bottega"))

    def test_an_unknown_harness_is_assumed_to_have_finished(self):
        with tempfile.TemporaryDirectory() as tmp:
            trial = trial_with_log(Path(tmp), "x.log", "")
            self.assertTrue(trials.agent_finished(trial, "something-else"))


if __name__ == "__main__":
    unittest.main()
