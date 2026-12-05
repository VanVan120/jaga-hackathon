# Codex Prompt Pack

Prompts to paste into Codex on the day, in order. Text in `<angle brackets>` is for you to fill in.

## How to use this pack

- **The short way is one line.** Paste your start line from section 0. Codex finds your branch and your next task, and works through your list in lead mode.
- **Start a new chat after every checkpoint,** and whenever Codex loses track. Paste the same line again. Long chats get slow and forget rules.
- **Work in your own copy.** Start Codex with `codex --worktree`, or on your own branch.
- **Lead mode is the default.** One block per task starts a lead, a builder agent and a separate checker agent. Your day card has the block for each of your tasks, already filled in.
- **Plain mode is the fallback:** the opener, then "go", then the review. Use it if lead mode is slow or confused on your laptop, or if your credits are running low.
- **Read what the lead says before you say go.** One minute of reading saves ten of rework.
- **Watch the agents** with `/subagents` in the Codex CLI.
- **Model:** use `/model` to pick the model the organisers enabled. Medium reasoning for most tasks. High for B3 and C5.
- **After each task:** commit, and add one line to `docs/codex-log.md`.

---

## 0. The one-line start

Each person pastes one line into Codex. `docs/start.md` tells Codex that person's branch, their task order, and how to do each task in lead mode. Codex asks you to approve git commands and `npm install`. Approve them.

Coder 1 first, at 10:00, in a new empty folder named `jaga-hackathon`. Codex then creates the GitHub repository, invites the team, does Tasks K1 and K2, and writes the message for the team:

```
Read ~/Desktop/CodexHackathon/jaga-kit/15-kickoff.md and follow it.
```

Codex creates the repository with the GitHub tool `gh`, which is signed in on Coder 1's Mac. If you created the repository by hand instead, add this sentence to the line: `The repository address is` and the address.

Then everyone, each with their own line:

```
I am Coder 1. Read docs/start.md and follow it.
```

```
I am Coder 2. Read docs/start.md and follow it.
```

```
I am Person 3. Read docs/start.md and follow it.
```

Coder 1, at each checkpoint:

```
I am Coder 1. Read docs/start.md and run the merge for checkpoint <M1, M2, M3 or Freeze>.
```

**Checked on 2 December:** from this one line, Codex found the right branch, the finished tasks and the next task. The whole flow, with the approvals for git commands, was not run. If it gives trouble, use lead mode one block at a time (section 1.0 and your day card).

---

## 1. Lead mode, and the plain fallback

### 1.0 Lead mode. One block per task

The lead manages. A builder agent builds. A separate checker agent proves the result by running it. The day cards have this block filled in for every task.

```
You are the lead for Task <ID> in docs/plan.md. You manage. You do not write code yourself.

1. Read AGENTS.md, docs/brief.md, section 4 of docs/plan.md and the whole task.
2. Tell me in five lines what will be built, and anything in the task or the contract that is unclear or looks wrong. Then wait for me to say go.

After I say go:
3. Spawn one subagent as the builder. Give it the task ID and the notes below, and tell it to use the build-task skill.
4. When the builder reports, spawn a second, separate subagent as the checker. Give it only the task ID, not the builder's reasoning. Tell it to use the verify-task skill and to prove every "Done when" item by running it. The checker never edits files.
5. If the checker's verdict is FAIL, send its failure list to the builder, then check again with a fresh checker. Two rounds at most. If it still fails, stop and tell me exactly what fails.
6. Finish with the checker's table and a one-line commit message. Do not tell me the task is done unless the checker's verdict is PASS.

Notes for the builder:
<NOTES>
```

After the lead's five lines, type `go`.

**What lead mode costs.** It uses roughly two to three times the credits of plain mode, and each task takes longer. Check `/status` at every checkpoint. If you have used more than half your credits by 13:00, switch to plain mode.

**What it does not do.** The lead can be wrong too. The protection is the checker running real tests and real requests, and you reading the checker's table. Never skip step 4 of the task loop in the plan.

The three messages below are plain mode.

### 1.1 Opener. Paste first in every task chat

```
You are working on Jaga. Read AGENTS.md, then docs/brief.md, then section 4 of docs/plan.md.

Your task is Task <ID> in docs/plan.md. Read the whole task.
Edit only the folders named in the task's "Files" line. For lane D tasks that is dashboard/ only.

Before writing any code, show me:
1. The files you will create or change.
2. The tests you will write, one per "Done when" item.
3. Anything in the task or the contract that is unclear or looks wrong.

Keep it short. Wait for me to say go.
```

### 1.2 Go

```
Go. Tests first: write them from the "Done when" list, run them, and show me that they fail.
Then build until they pass. Do not change a test to make it pass.
Finish with a table: each "Done when" item, pass or fail, and how you checked it.
```

### 1.3 Review, before every commit

Type `/review` and choose uncommitted changes. Then:

```
Fix every finding that breaks a rule in AGENTS.md or a "Done when" item. List the rest and leave them.
Then give me a one-line commit message in the AGENTS.md format.
```

---

## 2. Kickoff prompts, 10:00 to 10:25

### K2. Contracts and walking skeleton

```
Read AGENTS.md, docs/brief.md and docs/plan.md fully.

Do Task K2 from docs/plan.md.

1. Set up npm workspaces: shared, patient, world, jaga, dashboard. TypeScript everywhere. Vitest. No dependency that needs native compilation.
2. Turn section 4 of the plan into shared/src/contracts.ts: every port, endpoint path, event type, field name, enum value, timing and action name, as exported types and constants. Put the owner copy table from 4.6 in shared/src/copy.ts with the exact text.
3. Create a stub server in patient, world and jaga that listens on its port from the contract and answers each endpoint with a correctly shaped placeholder.
4. In jaga, add a fake event generator, on by default until real events exist, that sends one example of every event type through /api/stream every few seconds.
5. Create a dashboard page that connects to the stream and lists the events it receives.
6. Root scripts: "npm run dev" starts everything with labelled output. "npm test" runs all workspaces.
7. Add a test that fails if any file under jaga/ contains the word "chaos".
8. Add .gitignore for node_modules, runtime and dist. Add .gitattributes that sets LF line endings for all text files. In .gitattributes also add the line "docs/codex-log.md merge=union", so that log rows added on different branches merge without a conflict.
9. Everything must run on macOS and on Windows: Node APIs for files and processes, no shell-only commands in npm scripts, no symbolic links.
10. Jaga's working folder is outside the repository: read JAGA_OPS_DIR, default ../jaga-ops, and create it at start.

Use parallel agents: one for shared and the root setup, then one each for patient, world, jaga and dashboard once the contract file exists.
Finish with the K2 "Done when" table.
```

### Skills. Already in the repository

Five project skills were copied into `.agents/skills/` in Task K1: `build-task`, `verify-task`, `run-checkpoint`, `add-break-scenario` and `add-catalog-action`. Codex finds them by itself. To call one by name, type `$` and the name.

Check once after K1:

```
Which project skills do you have in this repository? Names only.
```

If the organisers do not allow prepared skills, do not copy them in. Open each `SKILL.md` in the kit's `codex-setup/skills/` folder as your notes, and ask Codex to create the skill with `$skill-creator` and that description.

---

## 3. Lane A. World

Use the opener with the task ID. Add these lines to it.

**A1, shop and traffic**
```
Extra for A1: the shop is a small food pre-order site for a nasi lemak stall. Six menu items with Malaysian names and prices in RM. Keep checkout in its own file and promo code handling in its own file, so a later faulty release can change just one of them. Use node:sqlite for orders. The traffic generator is a separate script that the dev command starts.
```

**A2, platform**
```
Extra for A2: a release is a numbered folder under runtime/<env>/releases/ holding a full copy of the shop source. "Current" is a pointer file. The platform starts and restarts the shop process for each environment and passes it its settings. Keep every config version on disk. Record every write in an append-only change log with time, type, actor and detail. Measure disk use as the size of runtime/<env>/data plus tmp against QUOTA_MB.
```

**A3, break panel**
```
Extra for A3: use the add-break-scenario skill for each failure. Each faulty variant is a small overlay of one or two shop files in world/src/chaos/variants/<name>/, deployed through the platform's normal deploy endpoint with a believable summary such as "add promo codes". Before Jaga exists, prove by hand that each failure is fixed by the matching platform write.
```

**A4, staging and drills**
```
Extra for A4: staging is the same shop on port 4100 with its own runtime folder and its own payment mock on 4210. The two drill endpoints must refuse env "prod" with a clear error. Add a helper that copies a live release or a live config change to staging.
```

---

## 4. Lane B. Core

**B1, watching and incidents**
```
Extra for B1: a journey is a real sequence of HTTP requests against the shop, the same ones a customer makes. Keep the incident as a small state machine with the statuses in the contract, and refuse any transition that is not allowed. Persist state to the state folder under the ops folder after every change. Turn off the fake event generator for each event type as soon as the real one exists.
```

**B2, evidence and signature**
```
Extra for B2: write a README.md into each evidence folder that explains every file in one line, and lists the extra evidence an investigator may ask for by name. Compute the signature with plain code only. Add the test that plants a known secret value in the config and searches every evidence file for it.
```

**B3, guard and verification**
```
Extra for B3: use the add-catalog-action skill for each action. The guard is the only module allowed to call a platform write on the live shop. Add a test that searches jaga/ for platform write paths outside the guard. The test allows two exceptions: jaga/src/brain/drills, which writes to staging only, and the platform reset that POST /api/reset calls. Implement the hold period so that one failed check restarts it. Write the tests for review focus items 1 and 5 from docs/plan.md first.
```

**B4, approvals and owner messages**
```
Extra for B4: the temporary M1 wiring from B3 part 1 already answers POST /api/approvals/:id. Keep the endpoint and build the full approval flow around it. Build every owner message from shared/src/copy.ts. Fill {action} with a plain-words phrase in the owner's language, never the action's code name. Write the test for review focus item 4 first. The flag revert after the payment provider recovers goes through the guard like any other action.
```

---

## 5. Lane C. Brain

**C1, investigator worker**
```
Extra for C1: first run the command in section 4.5 of the plan by hand on a hand-made evidence folder and show me exactly what --json prints, before writing the wrapper. Start the process with standard input closed. Stop it at 60 seconds. Validate the answer against the schema and against the action catalog. In tests, use a recorded answer and a fake codex command, never the real one. Put the prompt text in jaga/prompts/investigator.md. Start from the text in section 8 of docs/prompts.md. The working folder for the run is the ops folder, outside the repository, and the prompt ends with the path of the incident's evidence folder. On Windows, close standard input through the spawn options, not through the shell.
```

**C2, slow path**
```
Extra for C2: this task joins B1, B2, B3, B4 and C1. Do not change their code, with one exception: remove the temporary M1 wiring from B3 part 1, which proposes restore_config for every incident. From now on the proposal comes from the slow path. If an interface does not fit, stop and tell me. Send each cause, its evidence and the proposal as incident.step events as soon as they are known.
```

**C3, runbooks and fast path**
```
Extra for C3: create the runbook with plain code from the investigator's answer and the action that passed verification. The "recreate" recipe comes from the signature: release means deploy that release to staging, config means apply that change to staging, disk_full means fill the staging disk, payment_provider means stop staging's payment mock. Install the skill by writing .agents/skills/runbook-<slug>/SKILL.md under the ops folder from plain code, with name and description in the header. Never write into the repository's own .agents folder.
```

**C4, trust ladder**
```
Extra for C4: pure functions and plain data, no I/O. One test per rule in section 5 of docs/brief.md, named after the rule.
```

**C5, fire drills**
```
Extra for C5: a drill uses the same detect, match, act and verify code as a live incident, pointed at staging with staging timings. Run two drills one after the other as soon as a runbook is created. Add the test that watches live journeys during a drill and fails if any live check fails. Then run the full demo sequence from the "Done when" list and give me the measured times.
```

**C6, background writers**
```
Extra for C6: two more Codex workers, both in the background, both skipped when background_workers is off. The report writer may write only to the reports folder under the ops folder. Use "codex exec -s workspace-write --skip-git-repo-check -C <ops folder>/reports". They must never delay or block the response to an incident.
```

---

## 6. Lane D. Face

**D1, dashboard shell**
```
Extra for D1: this screen is watched by judges standing two metres from a laptop. Large type, high contrast, calm. No decoration, no gradients, no animation except new lines appearing. Three panes as in the sketch in docs/brief.md section 7. Build against the fake event generator first. Status colours need a text label too, never colour alone. Follow "The name and the look" in docs/brief.md: the name on screen is Baiki, the logo files are in docs/brand/ (copy them into the dashboard's public folder), the three brand colours are CSS variables, and a toggle in the header switches light and dark mode.
```

**D2, owner's phone and controls**
```
Extra for D2: the owner's phone is a phone-shaped panel with chat bubbles. The EN, BM and 中文 buttons switch the language of all messages at once through /api/settings. The "Break it" drawer shows only what breaks, never what Jaga should do about it. Show investigator progress lines in the timeline as they arrive.
```

**D3, tabs**
```
Extra for D3: the Learning tab is the most important chart in the demo. Horizontal bars, one per incident, repair time in seconds written on each bar, a note on each saying "asked the owner" or "fixed alone". Above it, one large number: the share of incidents fixed alone. The Audit tab uses plain words, not field names.
```

---

## 7. Prompts for when things go wrong

**Run a checkpoint, or rehearse the demo**
```
Use the run-checkpoint skill. Run checkpoint <M1, M2 or M3> from docs/plan.md section 11 against the running system. Give me the measured times and which part is at fault if a step fails. Do not change any code.
```

**Checkpoint fails**
```
We are at checkpoint <M1, M2 or M3> in docs/plan.md section 11 and it fails at this step: <what you see>.
Do not change code yet. Reproduce it. Tell me which part is wrong: world, core, brain or dashboard, and show the evidence. Then propose the smallest fix.
```

**Stuck**
```
Stop. You have tried this more than twice. Tell me in five lines: what you tried, what you observed each time, what you now think is true, and the smallest next step. Do not write code.
```

**Scope is growing**
```
Stop. Compare what you are doing with the task's "Done when" list. List anything you built that is not needed for it. Remove it or move it to a "later" note.
```

**Merge conflict at a checkpoint**
```
We are merging lane <X> into main. Resolve the conflicts. The contract in shared/ wins. Where two lanes implemented the same thing, keep the one named in the plan's Roles table as the owner. Run npm test afterwards and show me the result.
```

**Headless Codex is unstable: switch the investigator to the API**
```
Headless Codex is failing too often at the venue. Add a second engine for the investigator that calls the OpenAI API directly, using the official SDK and its structured output feature. Same prompt text from jaga/prompts/investigator.md, same answer schema, same 60 second limit, same validation against the action catalog. The evidence files are read by our code and sent as the input. The API key comes from an environment variable and is never logged or written to evidence. One setting chooses the engine: "codex" or "api". Everything after the answer is unchanged. Check the current SDK documentation before writing the call. Show the chosen engine in the incident timeline.
```

**Hardening, 15:00 onwards**
```
Read the Review focus table in docs/plan.md. For each of the five situations, run it against the live system and tell me what really happens. Fix only what does not match the expected behaviour.
Then press the four break buttons in every order of two and report any order that leaves an incident stuck.
```

---

## 8. Jaga's own worker prompts. Starting versions

These go into `jaga/prompts/` on the day. Improve them after you see real answers.

### Investigator

```
You are the on-call investigator for a small online shop. The owner cannot read code.

The evidence for this incident is in the folder named on the last line of this message. Those files are the only evidence. Read its README.md first, then every file.

Work the way a site reliability engineer works, in this order:
1. What are customers experiencing? See journeys.json and errors.txt.
2. What changed shortly before it started? See changes.json, release_diff.patch and config_diff.txt.
3. Is a resource used up? See resources.json.
4. Is an outside service down? See dependencies.json.
5. Does this look like a known runbook? See runbooks_index.md.

Rank the likely causes. Tie each cause to evidence and name the file.

Recommend exactly one action from actions.json. Prefer the reversible action that stops customer harm fastest. The root cause can be fixed later.

If an outside service is down and our shop did not change, do not roll back and do not change settings. Use a feature flag so customers can still be served.

If no action is safe, or the evidence points in two directions, recommend escalate_to_human and say what a human should check first.

If you need evidence you do not have, list it in need_more_evidence, using the names in README.md.

Write owner_message in English, Malay and Chinese. Plain words, no technical terms, two sentences at most.

You cannot write files and you cannot use the network. Do not try.
```

### Report writer

```
Write an incident report for a shop owner who cannot read code. Read incident.json in this folder.

Sections: What happened. How many customers were affected. What Jaga did. What Jaga will do next time. What a developer should fix later.

Six short sentences in total. No technical terms. Write three files: report.en.md, report.ms.md, report.zh.md.
```

---

## 9. Closing prompts, 15:45 onwards

**How we built**
```
Read docs/codex-log.md and the git history. Write the content for the "How we built" tab: number of Codex tasks, commits, tests, skills created, times parallel agents were used, and reviews run. Then one short paragraph on how Codex runs inside Jaga: the workers and their sandboxes, from docs/brief.md section 9. Use only numbers you can count. Do not estimate.
```

**README**
```
Write README.md: what Jaga is in three sentences, how to run it in three commands, how to try each of the four failures, and a table of the six judging criteria with where to see each one in the product. No marketing words.
```

---

## 10. Stretch prompts. Only one, only after M3

**Judge's choice**
```
Add a fifth break: "judge's choice". The judge types one sentence saying what to break in the shop. A Codex worker with write access only to a scratch copy of the shop source makes the smallest code change that causes that break. The break panel then deploys it through the normal deploy endpoint with a believable summary. Refuse any request that is not about breaking this shop. 60 second limit. Jaga gets no information about the request. Use the add-break-scenario skill. Then test it with three different sentences and tell me how Jaga handled each.
```

**Patch engineer**
```
After a rollback is verified, start a background Codex worker in a separate git worktree of the shop source. It must write a test that fails because of the bug in the rolled-back release, fix the bug, and run the tests. When they pass, Jaga proposes "deploy the fixed version" through the guard. This action is capped at ask first and has undo by rollback. Add it with the add-catalog-action skill.
```

**A real phone**
```
Also send every owner.message to a Telegram chat through the Bot API. Token and chat id come from environment variables and are never logged or written to evidence. If sending fails, log it and continue. The Approve button stays on the dashboard.
```
