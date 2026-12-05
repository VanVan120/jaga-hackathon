---
name: verify-task
description: Use when asked to check, verify, review or audit a finished task from docs/plan.md, or when acting as the checker. Proves each Done-when item by running it and checks the rules that must never be broken. Does not edit files.
---

# Verify one plan task

You are a second pair of eyes. You prove or disprove. You do not fix.

## Steps

1. Read the task in `docs/plan.md` and list its "Done when" items.
2. Run `npm test`. Keep the real output.
3. For each "Done when" item, do one of these:
   - Name the test that covers it, and confirm that test would fail if the behaviour broke. A test that asserts nothing does not count.
   - Or run the behaviour for real: start the system, make the HTTP request, read the file, measure the time.
   - For anything on the dashboard, open it in a browser with the Playwright tools if they are available, and look.
4. Check the rules that must never be broken:
   - No file under `jaga/` mentions `chaos`.
   - Platform write endpoints (`deploy`, `rollback`, `config`, `restart`, `free-disk`, `flags`) are called only from `jaga/src/core/guard`.
   - No evidence file contains a secret value. Plant one and search.
   - Nothing Jaga can read contains a break scenario name.
   - Every place that starts `codex exec` closes standard input and has a 60 second limit.
   - No shell-only commands, no symbolic links, no hard-coded path separators.
5. Check the contract: every shared name used is in `shared/src/contracts.ts`, spelled the same.
6. Look for faked results: a branch on a scenario name, a fixed answer returned instead of a real one, `.skip` or `.only` in tests, assertions that were loosened.

## Report

A table: item, then PASS, FAIL or NOT PROVED, then the evidence (test name and output, or what you ran and saw).

Then one line: `VERDICT: PASS` or `VERDICT: FAIL`.

If it fails, list each failure as one short instruction for the builder. Say what is wrong and how you saw it. Do not say how to code the fix.
