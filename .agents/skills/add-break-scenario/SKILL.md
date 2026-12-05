---
name: add-break-scenario
description: Use when asked to add a new failure to the break panel under world/src/chaos, or to change how an existing break works. Makes sure the failure is real and that Jaga is never told which scenario it is.
---

# Add a break scenario

1. Add one endpoint under `/chaos`, named in `shared/src/contracts.ts`.
2. Cause a real failure: deploy a faulty variant through the platform's normal deploy endpoint, change a setting through the platform, fill the disk allowance, or stop a dependency. Never set a flag that only pretends.
3. Record the change with actor `developer` or `unknown`. The change log, the logs and every file Jaga can read must never contain a scenario name.
4. A faulty code variant is a small overlay of one or two shop files in `world/src/chaos/variants/<name>/`, with a believable summary such as "add promo codes".
5. Add a test: after the request, the matching journey fails on the live shop within 5 seconds.
6. Add a test: the matching platform write (rollback, config restore, free-disk, or the flag) makes the journeys pass again.
7. Add the button to the dashboard's "Break it" drawer. The button says what breaks. It says nothing about what Jaga should do.
8. Never import anything from `jaga/`. Never write to anything Jaga owns.
