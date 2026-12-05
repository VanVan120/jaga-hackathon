# AGENTS.md

## What this project is

Jaga is an on-call engineer for apps whose owners cannot fix them. It watches a small web shop, collects evidence when the shop breaks, asks a sandboxed Codex investigator for a recommendation, and acts only through a guard with a fixed action catalog. Each kind of fix earns its autonomy: ask first, then automatic after repeated verified success.

We are building it in one day at a hackathon. Working and demoable beats complete.

## Read these before any task

1. `docs/brief.md`: what we build and why. Sections 10 and 11 are hard limits and anti-goals.
2. `docs/plan.md`: section 4 is the contract. Every name, port, field and value there is fixed.
3. The task you were given, in `docs/plan.md`. Its "Done when" list is your definition of done.

## Commands

- Install: `npm install`
- Run everything: `npm run dev`
- Test everything: `npm test`
- Test one workspace: `npm test -w <workspace>`

## How to work

- Start by stating a short plan. Then write tests from the task's "Done when" list. Run them and see them fail. Then write the code.
- Use the exact names in `shared/src/contracts.ts`. If you need a new shared name, stop and say so. Do not invent it locally.
- Edit only the folders named in your task's "Files" line. Never edit `shared/` unless the task says so.
- Keep files small and single-purpose. Prefer plain functions and plain data.
- The code must run on macOS and on Windows. Use Node APIs for files and processes, `path.join` for paths, and no shell-only commands in scripts. No symbolic links. Stop child processes before deleting their folders.
- No dependency that needs native compilation. Ask before adding any dependency.
- When a check in "Done when" says a time limit, write the test with that number.
- When you finish, list which "Done when" items pass and which do not. Do not say done if one fails.

## Rules that must never be broken

- Code under `jaga/` must never import from, call, or mention anything under `world/src/chaos/`. Jaga sees symptoms only. There is a test for this. Do not weaken it.
- No code path may check which break scenario was triggered.
- Every change to the shop goes through the guard in `jaga/src/core/guard`. Nothing else in Jaga may call a platform write endpoint.
- The guard accepts only actions in the catalog. No free shell commands against the shop.
- Secrets never go into an evidence folder. Mask values whose key contains `SECRET`, `KEY`, `TOKEN` or `PASSWORD`.
- Never delete or change customer data. `free_disk_space` touches only `tmp/` and rotated logs.
- At most two fix attempts per incident. Then undo and escalate.
- Whatever starts `codex exec` must close its standard input and enforce a 60 second limit.
- The investigator runs with `-s read-only`. Never start a Codex worker with a wider sandbox than the plan gives it.
- Jaga's working folder is outside this repository (`JAGA_OPS_DIR`, default `../jaga-ops`). Jaga never writes inside the repository at run time, and never touches `.agents/` or `.codex/` here.
- Never fake a result. If something cannot be done, escalate and say why.

## Tests

- Vitest. Tests live next to the code as `*.test.ts`.
- Test behaviour through the public function or the HTTP endpoint, not private details.
- Tests that need the shop start it on a random free port, not on the ports in the contract, and use a temporary ops folder.
- A test must not depend on Codex being reachable. Use a recorded answer for the investigator in tests.

## Owner-facing text

- Use the copy table in `docs/plan.md` section 4.6 exactly, in English, Malay and Chinese.
- Plain words. No technical terms in owner messages. Say "the last version of your shop", not "release 6".

## Skills and agents

- Use the `build-task` skill to build a task, and the `verify-task` skill to check one.
- Use `run-checkpoint` to drive the running system at a checkpoint or a rehearsal.
- Use `add-break-scenario` and `add-catalog-action` for those two jobs, every time.
- When you lead a task, give the building to one subagent and the checking to a separate subagent that has not seen the builder's reasoning. The checker never edits files.

## When you are stuck

- After two failed attempts at the same problem, stop. Say what you tried, what you observed, and the smallest next step you suggest.
- Do not make a test pass by weakening the test.
- Do not widen the scope of a task. If you see something else that needs doing, list it at the end.

## Commits

- One commit per passed task. Message: `<lane><task>: <what now works>`, for example `B2: evidence folder and signature`.
- Do not commit `runtime/` or `node_modules/`.

## Code review rules

When reviewing, check in this order:

1. Does any rule in "Rules that must never be broken" fail?
2. Does every "Done when" item of the task have a test that would fail if the behaviour broke?
3. Are contract names used exactly?
4. Can an error leave an incident stuck with no owner message?
5. Is anything hard-coded to make a demo step look right?
