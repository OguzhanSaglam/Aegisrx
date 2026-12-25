# How evidence works

## One experiment

1. **Patch.** One hypothesis, committed on its own branch on top of the code accepted so far.
2. **Review.** Changed paths are checked again from git. A model reviews the diff if one is connected.
3. **Tests.** The test command must pass on the exact commit.
4. **Benchmark.** Original (A), accepted code (B) and candidate (C) run in two sessions: A B C, then C B A.
   Mirroring the order keeps slow changes of the host from favouring one variant.
5. **Verdict.** See below.
6. **Checkpoint.** Memory, code position and queue are saved with a digest.

## The verdict

Speedup is a ratio of means; above 1 is always better, whichever direction the metric has. Its 95% interval uses
Welch's degrees of freedom and the delta method on the logarithm of the ratio.

| Verdict | Condition |
|---|---|
| Accepted | Tests pass, environments match, and the interval over the accepted code is above 1 pooled and in each session |
| Rejected | An earlier gate failed, or the whole interval is below 1 |
| Inconclusive | Everything else, including a gain that appears in only one session |

The mission target compares with the *original* code and uses the lower end of the interval, not the average.

## What it does not tell you

- Results describe your benchmark on that machine, not production.
- Trials within a session are treated as independent. On a busy host they are not quite; the second session is the
  safeguard, not a proof.
- Many tested ideas mean more chances for a lucky one. Measure an important result again before you rely on it.
- Tests are the only correctness check.

## Protection against false numbers

- Agents cannot change protected paths; keep tests and benchmarks there.
- Repeated metric lines in one trial invalidate the run.
- Runs with a different image, runtime, CPU, limit or benchmark suite are not compared.
- Finished runs and their values are frozen by database triggers.

Code under test runs in the same process as many benchmarks, so a determined patch could still manipulate a timer.
Read the diff; that is what the final review is for.
