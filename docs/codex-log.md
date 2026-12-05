# Codex log

| Time | Who | Task | What was asked | Commit | Checker caught |
|---|---|---|---|---|---|
| 10:03 | Coder 1 | K1 | Set up the repository from the kickoff kit and invite both teammates. Coder 1 ran the Git and GitHub commands locally. | `b2b44e5` | — |
| 10:21 | Coder 1 | K2 | Build the contracts and walking skeleton with the build-task and verify-task skills. | `K2: contracts and walking skeleton` | Initial checkout lacked dependencies. Coder 1 ran the Mac checks locally. |
| 10:46 | Coder 1 | B1 | Implement the watcher, incident state, and API using build-task and verify-task. | `8e7fbe4` | Caught out-of-order incident events, premature platform reset, and a stale incident opening during reset. |
| 11:24 | Coder 1 | B2 | Capture incident evidence and compute signatures using build-task and verify-task. | `5155dd0` | Caught a digit-only secret echoed as a number in resource evidence. Fixed by masking both forms. |
| 11:45 | Coder 1 | B3 part 1 | Build the approved settings restore, verification, audit log, and M1 wiring. | `2c4472e` | Caught a skipped proposal, a proposal lost during failed reset, a skipped undo after audit failure, and a stalled incident after a history read failed. |
| 10:43 | Coder 2 | A1 | Build the shop, payment mock and demo traffic. | `4a89504` | No issues found. Checked 23 orders and 7 promo orders in one minute. |
| 11:20 | Coder 2 | C1 | Build and verify the read-only investigator. | `f665fef` | All six checks passed, including a 12.25-second live rollback recommendation and progress reaching the B1 event stream. |
| 11:44 | Coder 2 | A2 | Build the local platform and verify all six acceptance criteria. | `10b6f4e` | Replaced 12 K2 placeholder tests with five live HTTP scenarios. All six A2 checks and the seven-port startup smoke test passed. |
| 11:52 | Coder 2 | A3 part 1 | Break live checkout with a config change and prove that restoring it works. | `c7ffc08` | Both bad settings broke checkout in 149–172 ms. Restoring config recovered checkout in 157–173 ms and preserved existing orders. |
| 11:11 | Person 3 | D1 | Build the Baiki dashboard shell with the build-task and verify-task skills. | `7da8195` | Fixed the fixed-alone denominator, snapshot and stream overlap, stale incident status, and distinct steps sharing a timestamp. Independent check passed 71 tests. K2 still supplies checkout-only samples in batches. |
| 11:42 | Person 3 | D2 | Build the owner phone, approvals, break and recovery controls, reset, and investigator progress using the build-task and verify-task skills. | `fe9a0a1` | The checker reproduced stalled requests locking the controls. Added request deadlines and verified recovery. All 82 tests passed. Successful commands used a local contract fixture because the K2 write routes return 501. |
| 12:26 | Person 3 | D3 | Build and verify the dashboard tabs using the build-task and verify-task skills. | `0b900b8` | Fixed a metadata-only event hiding the empty Reports view. The fresh checker passed all five tabs and verified the live 501 drill error. All 138 tests passed. The checker also recorded two existing Core findings in demo reset and M1 escalation. |
