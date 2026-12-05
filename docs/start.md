# Start

This file is for Codex. Coder 1 copies it into the repository as `docs/start.md`.

A team member starts a chat by saying who they are and asking you to follow this file. It tells you which branch is theirs, which tasks are theirs, in what order, and how to do each one.

- If the message asks you to **run the merge**, go to section 6.
- If the message names **one task only**, do section 2, then only that task, then stop.
- Otherwise do section 2, then work through the person's list.

## 1. Who is who

| Person | Branch | Their list, in this order |
|---|---|---|
| Coder 1 | `core` | B1, B2, B3 part 1, **stop M1**, B3 part 2, B4, C2, **stop M2**, C4, **stop M3** |
| Coder 2 | `world` | A1, A2, A3 part 1, **stop M1**, C1, A3 part 2, **stop M2**, A4, C3, C5, **stop M3**, C6 |
| Person 3 | `face` | D1, **stop M1**, D2, **stop M2**, D3, **stop M3** |

Coder 1 needs C1 from Coder 2 before C2 can start. If C1 is not in Coder 1's branch yet, say so and wait.

## 2. Set up. Do this first in every chat

1. Run `git status` and `git branch --show-current`. If there is work that is not committed, stop and show it to me.
2. Run `git fetch origin`. Switch to my branch. If it does not exist yet, create it from `main`. If the repository has no `origin`, it is a practice folder: skip the fetch, step 3, and every push. If the current branch name ends in `-back`, this folder is a second working copy: stay on that branch and skip step 3.
3. If `origin/main` has commits that my branch does not have, merge `origin/main` into my branch. If the merge has a conflict, stop and show it to me.
4. Run `npm install` if `node_modules` is missing or the package files changed.
5. Find where I am. Run `git log --all --oneline`. A task is finished when a commit message starts with its name, for example `B1:` or `B3 part 1:`. If a task of mine is finished on another branch, such as `world-back`, tell me to merge that branch. Do not build it again.
6. Tell me in three lines: my branch, which of my tasks are finished, and which one is next. Then start section 3 for that task.

**Your sandbox blocks commands that write to git or use the network.** That covers creating a branch, committing, merging, pushing, and `npm install`. Ask me to approve each of these. Do not look for a way around the sandbox. If I cannot approve, show me the exact command and I will run it myself.

## 3. How to do one task

You are the lead. You manage. You do not write code yourself.

1. Read `AGENTS.md`, `docs/brief.md`, section 4 of `docs/plan.md` and the whole task. In the same chat you do not need to read the brief again for later tasks.
2. Tell me in five lines what will be built, and anything in the task or the contract that is unclear or looks wrong. Then wait for me to say `go`.
3. After `go`, spawn one subagent as the builder. Give it the task ID and the notes for the task, and tell it to use the `build-task` skill. The notes are the paragraph that starts with "Extra for" and the task ID in `docs/prompts.md`, plus the part note in section 5 below if the task is split. If there is no such paragraph, there are no notes.
4. When the builder reports, spawn a second, separate subagent as the checker. Give it only the task ID, and the part note if there is one. Do not give it the builder's reasoning. Tell it to use the `verify-task` skill and to prove every "Done when" item by running it. The checker never edits files.
5. If the checker's verdict is FAIL, send its failure list to the builder, then check again with a fresh checker. Two rounds at most. If it still fails, stop and tell me exactly what fails.
6. Do not tell me the task is done unless the checker's verdict is PASS. On PASS, do section 4.

## 4. After a PASS

1. Commit everything on my branch. The message starts with the task name, then what now works. Examples: `B1: watching and incidents`, `A3 part 1: bad config failure`.
2. Add one row to `docs/codex-log.md`: the time, who I am, the task, what was asked in a few words, the short commit hash, and anything the checker caught. Commit it with the message `log: ` and the task name.
3. Push my branch to `origin`.
4. Tell me in three lines: what works now, what the checker caught, and what is next.
5. If the next item in my list is a task, give me its five lines and wait for `go`.
6. If the next item is a **stop**, say "Ready for checkpoint" with its name, and wait. Coder 1 merges everyone's work at the checkpoint. Afterwards I start a new chat with the same message, and section 2 brings my branch up to date. If I say `keep going` before the checkpoint has happened, start the next task after the stop.

## 5. Part notes for the two split tasks

| Task | Note for the builder and the checker |
|---|---|
| B3 part 1 | For now, build only the guard, the audit log, verification, and the single action `restore_config`, with every action treated as ask. Then add the temporary wiring that checkpoint M1 needs. For this you may also edit `jaga/src/core/api`, `jaga/src/core/incidents` and `jaga/src/core/approvals`. When an incident opens, propose `restore_config` to the config version from before the last config change, send `approval.requested`, and run the action when `POST /api/approvals/:id` gets `approve`. B4 and C2 replace this wiring later. Stop there. The other actions come after checkpoint M1. The checker checks only this part, with one test for the wiring |
| B3 part 2 | The guard and `restore_config` already exist. Now add the remaining catalog actions, undo, the two-attempt limit, and every remaining "Done when" item, including review focus 1 and 5 |
| A3 part 1 | For now, build only the bad-config failure and prove by hand that a config restore fixes it. Stop there. The other three failures come after checkpoint M1. The checker checks only this part |
| A3 part 2 | bad-config already exists. Now add bad-release with its three variants, disk-full, provider-down and provider-up, and every remaining "Done when" item |

## 6. The merge. Coder 1 only, at a checkpoint

Coder 1 names the checkpoint: M1, M2, M3 or Freeze. The checks for each one are in section 11 of `docs/plan.md`.

1. Run `git status`. If there is work that is not committed, stop and show it to me.
2. Run `git fetch origin`. Show me the last commit on `core`, `origin/world` and `origin/face`, so I can see that everyone has pushed.
3. Switch to `main`. Merge `core`, then `origin/world`, then `origin/face`, one at a time.
4. If a merge has a conflict, resolve it with these rules, and show me every file you resolved:
   - `shared/`: the names in section 4 of `docs/plan.md` win.
   - A folder that belongs to one person: take that person's version. `patient/` and `world/` belong to `world`. `jaga/src/core/` belongs to `core`. `dashboard/` belongs to `face`.
   - `docs/codex-log.md`: keep every row from both sides.
   - `package-lock.json`: take either side, then run `npm install`.
   - Anything else: stop and show me both sides.
5. Run `npm install`, then `npm test`. If a test fails, tell me which task it belongs to. Fix it yourself only when two parts disagree on a name, a port or a field, and fix it to match section 4 of the plan. Otherwise stop, and tell me who should fix it.
6. Use the `run-checkpoint` skill to run the named checkpoint against the running system. Give me the measured times, and which part is at fault if a step fails. For Freeze, also check that a fresh clone of `main` runs with `npm install` and `npm run dev`.
7. When the checkpoint passes: push `main`, switch back to `core`, merge `main` into it, and push `core`. Then tell me to say to the team: "Main is updated. Start a new chat."

## 7. Rules

- Never force a push. Never rewrite history. Never delete a branch.
- Never merge into `main` outside section 6.
- `shared/` changes only at a checkpoint, by Coder 1. If a task needs a new shared name, stop and tell me.
- One task at a time in one chat. A second chat in a second working copy may do one named task at the same time, if that task edits other folders.
- If you lose track, say so. I will start a new chat with the same message, and section 2 will find the place again.
