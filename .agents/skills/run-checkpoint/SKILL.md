---
name: run-checkpoint
description: Use when asked to run checkpoint M1, M2, M3 or the freeze check from docs/plan.md section 11, or to rehearse the demo sequence. Drives the real running system through its HTTP endpoints, measures the times and reports which part failed. Does not change code.
---

# Run a checkpoint

## Prepare

1. Read `docs/plan.md` section 11 for what this checkpoint must show, and section 4 for ports, endpoints and timings.
2. Make sure the system is running with `npm run dev`. If it is not, start it and wait until every port in section 4.1 answers.
3. Call `POST /api/reset` on Jaga. Wait until all three journeys pass.

## Drive it

Act as the judge and as the owner, through HTTP only:

- Cause a failure with a break panel request from section 4.4.
- Poll `GET /api/state` on Jaga. Record the seconds until an incident opens.
- When an approval is requested, send `approve`. Record the seconds from the break to the proposal.
- When the incident is resolved, record its `time_to_repair_s` and whether a human was needed. `time_to_repair_s` does not count the hold period (section 4.5).
- For M3 and demo rehearsals: wait for the two fire drills and the promotion, cause the same failure again, and record the repair time with no approval.

Run the sequence the checkpoint asks for. For "any order" checks, run the failures in an order you choose and say which.

## Compare with the targets

| Measure | Target |
|---|---|
| Incident opens after the break | within 10 seconds |
| First proposal for an unknown incident | within 45 seconds |
| Repair of a known incident at automatic | within 10 seconds |
| One fire drill | under 15 seconds |

## Report

A table of each step with the measured time and PASS or FAIL. If a step fails, say which part is at fault (world, core, brain or dashboard) and show the evidence: the response, the log line, or the state that was wrong. Do not edit code. Leave the system running.
