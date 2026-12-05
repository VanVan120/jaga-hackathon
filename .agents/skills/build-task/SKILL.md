---
name: build-task
description: Use when asked to do, build, continue or fix a task from docs/plan.md, such as Task K2, A1 to A4, B1 to B4, C1 to C6 or D1 to D3. Enforces tests first, the contract names and the Done-when table.
---

# Build one plan task

## Before writing code

1. Read `AGENTS.md`.
2. Read `docs/brief.md` sections 10 (hard limits) and 11 (anti-goals).
3. Read `docs/plan.md` section 4 (contracts) and the whole task.
4. Read `shared/src/contracts.ts`. Every name you need should already be there.
5. State a short plan: the files you will touch, and one test per "Done when" item.

## Build

1. Write the tests. Each test carries the exact numbers from the task, for example "within 10 seconds".
2. Run the tests. They must fail for the right reason.
3. Write the smallest code that makes them pass.
4. Run the whole workspace's tests, not only the new ones.
5. Run the "Done when" items that say "by hand" for real, and say what you saw.

## Rules

- Edit only the folders in the task's "Files" line.
- A missing contract name is a stop. Report it. Do not invent a local one.
- Do not add a dependency without asking. Nothing that needs native compilation.
- Code must run on macOS and Windows: Node APIs for files and processes, `path.join` for paths, no shell-only commands, no symbolic links.
- Never change a test so that it passes. Never skip a test.
- Never hard-code a result to make a demo step look right.

## Finish

Report a table with one row per "Done when" item: the item, pass or fail, and how it was checked (test name, or what you ran and saw). List anything you noticed that is outside this task under "Later". Suggest a commit message in the form `<task>: <what now works>`.
