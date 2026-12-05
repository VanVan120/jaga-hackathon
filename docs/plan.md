# Jaga Build Plan

> **How this plan is executed.** On Saturday 5 December 2026, 10:00 AM to 4:30 PM, by 3 to 4 people. Each person drives Codex in their own lane. Every task uses the same loop (section 5). Tick the boxes as you go.
>
> **Why there is no code in this plan.** The organisers' rule is that all building takes place on the day and only code written during the hackathon is assessed. So this plan fixes the decisions Codex cannot make alone: folders, names, ports, message shapes, exact values, and the check that proves each task. Codex writes the tests and the code from these on the day.

**Goal:** A working Jaga that a judge can break in four ways, in any order, and watch repair itself, faster the second time.

**Architecture:** Three long-running parts on one laptop. The *world* hosts the shop, a small hosting platform and the break panel. *Jaga* watches the shop, collects evidence, asks a sandboxed Codex investigator for a recommendation, and acts only through a guard. The *dashboard* shows everything live. Jaga never talks to the break panel.

**Tech stack:** TypeScript on Node 22.13 or newer. npm workspaces. Vitest for tests. React with Vite for the dashboard. SQLite through Node's built-in `node:sqlite` for the shop's orders. Server-sent events for live updates. Codex CLI 0.173.0 or newer, used headless through `codex exec`.

**Spec:** `01-project-brief.md` in this kit. On the day it is copied to `docs/brief.md` in the new repository. Read both.

## Global constraints

- Feature freeze 3:45 PM. Submit by 4:15 PM.
- The demo runs on Coder 1's Apple Silicon Mac with 16 GB. No Docker. No cloud service except Codex.
- Two teammates build on Windows. All code must run on macOS and on Windows: Node APIs for files and processes, `path.join` for paths, no shell-only commands in scripts, no symbolic links, and line endings fixed to LF by `.gitattributes`.
- Jaga's working folder for incidents, evidence, reports and runbooks is outside the repository. The default is `../jaga-ops`, set by `JAGA_OPS_DIR`. Codex workers run there, so they do not load this repository's build rules and build skills. Tests use a temporary folder instead.
- No dependency that needs native compilation.
- One command starts everything: `npm run dev`. One command tests everything: `npm test`.
- Jaga code must never import from, call, or name anything in the break panel. A test enforces this.
- Every change to the live shop goes through the guard. No other code path in Jaga may call a platform write endpoint, with two exceptions: the drill runner in `jaga/src/brain/drills`, which writes to staging only, and `POST /api/reset`, which calls the platform reset.
- Whatever starts `codex exec` must close its standard input. Each run has a 60 second limit.
- Secrets never enter an evidence folder. Configuration values whose key contains `SECRET`, `KEY`, `TOKEN` or `PASSWORD` are masked as `***`.
- The investigator runs with `-s read-only`. Say "cannot write, cannot reach the network". Never say "can only see the evidence folder".
- Owner-facing text exists in English, Malay and Chinese. Use the copy in section 4.6 exactly.
- Any API key is read from an environment variable. It is never committed, logged, or written to evidence.
- Commit after every passed task. Merge to `main` only at the four checkpoints.

## Review focus

Five situations the brief implies and a judge is likely to cause. Each has a check in the task that owns the code.

| # | Situation | Expected behaviour | Owning task |
|---|---|---|---|
| 1 | Two failures are active at once | No runbook matches. Slow path runs. At most two fix attempts, then escalate. Never loops | B3 |
| 2 | A break button is pressed while an incident is still open | The open incident continues. No second action starts until the first is verified or undone | B1 |
| 3 | Codex is unreachable, slow, or returns an invalid answer | Run is stopped at 60 seconds. One retry. Then escalate with the evidence. Known incidents are still fixed | C1 |
| 4 | The owner never answers an approval | No action is taken. A reminder is sent after 30 seconds. "No" escalates the incident | B4 |
| 5 | A journey fails once during the hold period | The hold restarts. Verification fails only after 45 seconds without stable health | B3 |

---

## 1. The day at a glance

| Time | What | Who |
|---|---|---|
| 7:45 to 8:45 | Registration. It closes at 8:45 sharp. A team that is not fully checked in is disqualified | All |
| 8:15 | Wi-Fi setup. Run the venue checks in `07-preflight-checklist.md` | All |
| 9:00 to 10:00 | Opening ceremony. Listen for the extra context on the build directions | All |
| 10:00 to 10:25 | **Kickoff.** Tasks K1 and K2 on one laptop, everyone watching | All |
| 10:25 to 11:30 | First block. Each person follows their column in section 2 | All |
| 11:30 to 11:45 | **Checkpoint M1:** one real incident, end to end, no AI yet | All |
| 11:45 to 13:15 | Second block. Working lunch at 12:00: start a long Codex task before you eat | Lanes |
| 13:15 to 13:30 | **Checkpoint M2:** the investigator decides. All four failures are real | All |
| 13:30 to 14:45 | Third block | Lanes |
| 14:45 to 15:00 | **Checkpoint M3:** it learns. Second time is faster | All |
| 15:00 to 15:45 | One stretch item, chosen by vote at 15:00. Only if M3 passed | Lanes |
| 15:45 | **Feature freeze.** Demo-path bug fixes only | All |
| 15:45 to 16:15 | Three full rehearsals from "Reset demo". Backup video at 16:00. README | All |
| 16:15 | **Submit.** Fifteen minutes of buffer | Demo owner |
| 16:35 | Round one judging | All |

**Cut lines. Decide at the time shown, without debate.**

| If this is true | Then |
|---|---|
| M1 has not passed by 12:15 | Drop failure S3 (disk full). Base set becomes S1, S2, S4 |
| M2 has not passed by 14:00 | No stretch item. Everyone works on M3 |
| Fire drills do not work by 14:45 | Remove drills from the demo. Promotion becomes 2 real verified successes. Staging is not shown |
| Headless Codex fails the 8:15 venue check, or fails more than 1 time in 5 at checkpoint M2 | Switch the investigator to the model API with the same prompt and the same answer structure, paid from the API credits (prompt in the prompt pack, section 7). Keep headless Codex for the background writers if it works. In the demo, say which one is running |
| The investigator fails more than 1 time in 5 at 15:00 | Raise its limit to 90 seconds, keep one retry. Never replace it with a fixed answer |
| Anything is unfinished at 15:45 | It is cut. Hide its button |

## 2. Roles

We are three people. Two build Jaga. One builds the screen, proves the work and presents.

| Person | Role | Tasks | Also |
|---|---|---|---|
| **Coder 1**, repository owner | Core and integration | B1, B2, B3, B4, C2, C4 | **Integrator:** creates the repository, runs every merge to `main`, fixes checkpoint failures. **Driver** in the demo, because the demo runs on this Mac. Records the backup video |
| **Coder 2** | World and learning | A1, A2, A3, A4, C1, C3, C5, C6 | Gives the technical answers in the demo. Watches every rehearsal for bugs |
| **Person 3** | Face, proof and pitch | D1, D2, D3, then the slides | **Demo owner and speaker:** keeps the clock, calls the four checkpoints, plays the judge at each one, keeps `docs/codex-log.md`, writes the README, runs rehearsals, submits |

**Why Person 3 also drives Codex.** The judges score the product, not the pitch, and five of the six criteria can only be earned by the product. Building the dashboard with Codex needs no deep coding: paste the prompt, look at the screen, say what is wrong. The person who presents the screen should be the person who built it. The slides take 45 minutes, after 15:00, when there are real screenshots.

**If Person 3 cannot drive Codex at all.** Coder 2 starts D1 and D2 as a back chat, and Person 3 reviews the screen and says what to change. Person 3 still does everything in the "Also" column. Take the first cut line early and drop failure S3.

### Who does what, block by block

"Front" is the Codex chat you watch. "Back" is a second chat in another working copy, given a task that needs little attention.

| Time | Coder 1 | Coder 2 | Person 3 |
|---|---|---|---|
| 10:00 to 10:25 | Drives K1 and K2 on their laptop. Invites both teammates to the repository | Watches K2. Reads A1. Accepts the invite and clones | Watches K2. Reads D1. Accepts the invite and clones. Starts the Codex log |
| 10:25 to 11:30 | Front: B1, B2, then B3 with `restore_config` only | Front: A1, A2, then A3 with bad config only. Back: C1 | D1, against the fake events |
| 11:30, M1 | Merges. Fixes what fails | Fixes what fails | Presses the break button and approves, as a judge would |
| 11:45 to 13:15 | Front: B3 all actions, B4, then C2. Back: C4 | Front: A3 other three failures, then A4. Back: C3 | D2. Checks the Malay and Chinese text on the real screen |
| 13:15, M2 | Merges. Fixes what fails | Fixes what fails | Breaks all four, in an order nobody planned |
| 13:30 to 14:45 | Review focus tests 1, 2, 4 and 5. Helps join C5 to the core | Finishes C3, then C5 | D3 |
| 14:45, M3 | Merges. Fixes what fails | Fixes what fails | Runs the full demo sequence once, timed |
| 15:00 to 15:45 | Hardening prompt: every order of two failures. Demo-path fixes | C6, or the one stretch item if M3 passed on time | Five slides with real screenshots. README. "How we built" content |
| 15:45 to 16:15 | Driver in three rehearsals. Backup video at 16:00 | Watches each rehearsal. Fixes only what a rehearsal breaks | Speaker in three rehearsals. Submits at 16:15 |
| 16:35 onwards | Driver | Technical answers. Fixes between judges only if something is broken | Speaker. If we reach the final, polishes the slides during dinner |

Rules for running two chats at once:

- Give the back chat only a task that stands alone. C1, C4, C3, A4 and C6 are suitable. Never two tasks that edit the same folder.
- Check the back chat while the front chat is running tests, not while you are reading a plan.
- If you fall behind, stop the back chat. One finished task is worth more than two half-finished.

### Working in one GitHub repository

- **Coder 1 creates the repository at 10:00** and invites the other two as collaborators. Have both GitHub usernames ready before Saturday.
- **One branch per person:** `core`, `world`, `face`. A back chat uses its own working copy made with `codex --worktree`. Its work is merged into that person's branch when the task passes.
- **Each task edits only the folders in its "Files" line.** Lane D tasks edit only `dashboard/`. Both coders work under `jaga/src/brain/`, but each task there has its own subfolder.
- **`shared/` changes only at checkpoints,** by Coder 1, with everyone told. If you need a new shared name in between, tell Coder 1 and keep working with a local placeholder.
- **Merges to `main` happen only at the four checkpoints,** done by Coder 1 on one screen. After each checkpoint everyone pulls `main` into their branch before the next block.
- **Push your branch after every passed task,** so no work lives on only one laptop.
- **When you need a teammate's finished task before the next checkpoint,** ask them to push, then merge their branch into yours. Never copy files by hand. Coder 1 needs C1 from Coder 2 before starting C2.

With three members, nobody may leave the hall during the day. Fewer than three present means disqualification.

## 3. Folders

```
jaga-hackathon/                 new repository, created at 10:00
  AGENTS.md                     pasted from 04-AGENTS.md
  docs/brief.md                 copy of 01-project-brief.md
  docs/plan.md                  copy of this file
  docs/prompts.md               copy of 03-codex-prompts.md
  docs/codex-log.md             one line per Codex task, kept from 10:00
  shared/src/contracts.ts       every name in section 4, as types and constants
  patient/                      the shop: server, small web page, traffic generator
  world/src/platform/           hosting platform: releases, config, processes, logs, quota
  world/src/payment-mock/       fake payment provider
  world/src/chaos/              break panel. Jaga must never touch this
  world/src/chaos/variants/     three small faulty versions of shop files
  jaga/src/core/                watcher, evidence, guard, incidents, approvals, audit, API
  jaga/src/brain/               Codex workers, runbooks, matcher, ladder, drills
  jaga/prompts/                 prompt text and answer schema for each worker
  dashboard/                    the judge's screen
  runtime/                      created at run time, not committed
    prod/  staging/             releases/, config, data/, logs/, tmp/ for each
  .agents/skills/               five build skills, copied from the kit at 10:00
  .codex/agents/                builder and checker definitions, copied from the kit. Optional

../jaga-ops/                    Jaga's working folder. Outside the repository. Created at run time
  incidents/<id>/evidence/      what the investigator reads
  incidents/<id>/answer.json    what the investigator returned
  reports/  drafts/  state/     reports, runbook text drafts, Jaga's saved state
  .agents/skills/runbook-*/     runbooks that Jaga installed as Codex skills
```

## 4. Contracts

These names are fixed. Task K2 turns this section into `shared/src/contracts.ts`. Nobody invents a different name.

### 4.1 Ports and environments

| Name | Value |
|---|---|
| Shop, live (`prod`) | 4000 |
| Shop, staging (`staging`) | 4100 |
| Payment mock for `prod` | 4200 |
| Payment mock for `staging` | 4210 |
| Jaga API and event stream | 4300 |
| World: platform under `/platform`, break panel under `/chaos` | 4500 |
| Dashboard in development | 5173 |

### 4.2 The shop

| Request | Result |
|---|---|
| `GET /healthz` | `release`, `uptime_s` |
| `GET /api/menu` | list of items with `id`, `name`, `price` |
| `POST /api/cart` with `item_id`, `qty` | `cart_id` |
| `POST /api/checkout` with `cart_id`, `customer`, optional `promo_code` | `order_id`, `payment` (`card` or `pay_at_pickup`) |
| `GET /api/orders` | recent orders |
| `GET /` | the shop page |

Settings the shop reads: `PAYMENT_URL`, `DB_PATH`, `DATA_DIR`, `QUOTA_MB` (default 20), `LOG_LEVEL`, `PAYMENT_SECRET`, flag `pay_at_pickup`.
Logs are one JSON object per line in `runtime/<env>/logs/app.log`: `t`, `level`, `msg`, `route`, `status`, `err`, `stack`.
When `data/` plus `tmp/` is over `QUOTA_MB`, every write fails with a "no space left" error.
When `pay_at_pickup` is on, checkout does not call the payment provider.

### 4.3 The platform, under `/platform/:env`

| Read | Returns |
|---|---|
| `GET status` | `release`, `pid`, `uptime_s`, `restarts`, `healthy` |
| `GET releases` | list of `n`, `created_at`, `summary`, `files_changed`, and `current` |
| `GET release-diff?from=&to=` | text diff of two releases |
| `GET changes?minutes=30` | list of `t`, `type` (`release`, `config`, `flag`, `restart`), `actor`, `detail` |
| `GET config` | `version`, `values` with secrets masked |
| `GET logs?since=&limit=` | log lines |
| `GET resources` | `disk_used_pct`, `disk_used_mb`, `quota_mb`, `memory_mb`, `uptime_s`, `restarts_last_hour` |
| `GET dependencies` | `payment_provider` and `database`, each with `status` (`up` or `down`) and `p95_ms` |

| Write | Does |
|---|---|
| `POST deploy` with `source`, `summary` | Creates the next numbered release and makes it current |
| `POST rollback` with `to_release` | Makes that release current and restarts |
| `POST config` with `key`, `value` | New config version, restart |
| `POST config/restore` with `version` | Makes that version current, restart |
| `POST restart` | Restarts the shop process |
| `POST free-disk` | Empties `tmp/` and deletes rotated logs. Returns `freed_mb`. Never touches the database |
| `POST flags` with `flag`, `value` | Sets a feature flag |
| `POST drill/fill-disk` (staging only) | Fills `tmp/` to the quota |
| `POST drill/dependency` with `name`, `up` (staging only) | Stops or starts staging's payment mock |
| `POST drill/reset` (staging only) | Staging back to release 1, first config, empty data, payment mock up. The live shop is not touched |
| `POST /platform/reset` | Both environments back to release 1, first config, empty data. Providers up |

Every write records a line in the change log with `actor` (`jaga`, `developer`, `drill` or `unknown`). The break panel's writes are recorded as `developer` or `unknown`, never with a scenario name.

### 4.4 The break panel, under `/chaos`. Live shop only

| Request | What really happens |
|---|---|
| `POST /chaos/bad-release` | Deploys one of three faulty variants, picked at random, with an innocent summary |
| `POST /chaos/bad-config` | Sets `PAYMENT_URL` or `DB_PATH` to a wrong value, picked at random |
| `POST /chaos/disk-full` | A runaway job writes temporary files until the quota is reached |
| `POST /chaos/provider-down` and `provider-up` | Stops or starts the live payment mock |

The three faulty variants: checkout crashes on a missing promo code, the menu fails on an item with no price, checkout takes longer than 5 seconds.

### 4.5 Jaga

**API on port 4300**

| Request | Does |
|---|---|
| `GET /api/state` | Full snapshot: journeys, incidents, runbooks with trust levels, metrics, owner messages, last 50 audit lines |
| `GET /api/stream` | Live events, listed below |
| `GET /api/incidents/:id` | One incident in full |
| `POST /api/approvals/:id` with `decision` (`approve` or `deny`) | Owner's answer |
| `POST /api/undo/:incident_id` | Owner undoes the last action |
| `POST /api/drills` with `runbook_id` | Starts a fire drill |
| `POST /api/settings` with `language`, `background_workers` | Owner language, and the switch for background Codex workers |
| `POST /api/reset` | Clears Jaga's state and installed runbooks, then calls the platform reset |

**Live events.** Each has `type`, `t`, `payload`.
`journey.sample`, `incident.opened`, `incident.step`, `investigator.progress`, `approval.requested`, `approval.decided`, `action.started`, `action.finished`, `verify.passed`, `verify.failed`, `incident.resolved`, `incident.escalated`, `runbook.created`, `drill.started`, `drill.finished`, `ladder.changed`, `owner.message`, `report.ready`, `state.reset`.

**Incident.** `id`, `env`, `opened_at`, `status` (`open`, `investigating`, `awaiting_approval`, `acting`, `verifying`, `resolved`, `escalated`), `signature`, `path` (`fast` or `slow`), `runbook_id`, `steps`, `attempts`, `time_to_repair_s`, `affected_orders`, `human_needed`.

`time_to_repair_s` runs from `opened_at` to the first passing journey check of the hold that verified the fix. The hold itself is not counted. The incident becomes `resolved` only when the hold has passed.

**Signature.** Three fields, computed by plain code from the evidence. Two incidents match when all three are equal.

| Field | Values |
|---|---|
| `change_correlation` | `release`, `config` or `none`. A change counts when it happened in the 10 minutes before the first error |
| `resource_flags` | list, for example `disk_full` when disk is at 95% or more |
| `dependency_down` | list, for example `payment_provider` |

**Timings**

| | Live shop | Staging |
|---|---|---|
| Journey check every | 2 seconds | 1 second |
| Incident opens after | 3 failures in a row of any journey | 2 failures in a row |
| Fix is verified after all journeys pass for | 15 seconds | 5 seconds |
| Verification gives up after | 45 seconds | 20 seconds |

**Evidence folder.** `incidents/<id>/evidence/` under the ops folder holds `README.md`, `journeys.json`, `errors.txt` (errors grouped and counted, with first seen time), `changes.json`, `release_diff.patch` when a release changed, `config_diff.txt` with secrets masked, `resources.json`, `dependencies.json`, `actions.json` (the catalog), `runbooks_index.md` (known runbooks).

**Investigator answer.** Fixed structure: `summary`, `causes` (each with `cause`, `likelihood` of `high`, `medium` or `low`, and `evidence`), `recommended_action`, `action_params`, `confidence`, `why_reversible`, `owner_message` with `en`, `ms`, `zh`, `need_more_evidence`, `runbook_title`, `runbook_when`.

**Action catalog.** The guard accepts only these.

| Action | Parameters | Undo |
|---|---|---|
| `rollback_release` | `to_release` | Roll forward to the release that was live |
| `restore_config` | `version` | Re-apply the version that was live |
| `restart_service` | none | None needed |
| `free_disk_space` | none | None needed. Only re-creatable files are removed |
| `set_flag` | `flag`, `value` | Set the old value |
| `escalate_to_human` | none | None |

**Runbook.** `id`, `title`, `when`, `signature`, `confirm` (checks that must be true before acting), `action`, `action_params_rule`, `recreate` (how a drill re-creates the conditions), `owner_message` templates in three languages, `level` (`shadow`, `ask`, `auto`), `cap`, `successes_in_a_row`, `real_successes`, `drills_passed`.

**Codex investigator command.** Fixed shape. The builder adds only paths.
`codex exec -s read-only --skip-git-repo-check --ignore-user-config -C <ops folder> -m gpt-6.2-sol -c model_reasoning_effort="low" --output-schema <schema file> -o <answer file> --json --ephemeral "<prompt>"`, with standard input closed. The prompt ends with the path of this incident's evidence folder. Before wiring it in, run it once by hand and look at what `--json` prints.

`--ignore-user-config` makes the worker ignore the personal Codex settings on the laptop, such as MCP servers, so it behaves the same on every machine. Sign-in still works. Tested on the Mac.

Without `--skip-git-repo-check`, Codex refuses to run in a folder it does not trust and exits in one second with "Not inside a trusted directory". Use the model name the organisers enable if `gpt-6.2-sol` is not offered.

### 4.6 Owner copy. Use exactly

| Key | English | Malay | Chinese |
|---|---|---|---|
| `detected` | Your shop has a problem: {what}. I am looking into it now. | Kedai anda ada masalah: {what}. Saya sedang menyiasat sekarang. | 您的商店出现问题：{what}。我正在处理。 |
| `ask` | I found the likely cause: {cause}. I want to {action}. {safety} | Saya jumpa punca yang mungkin: {cause}. Saya mahu {action}. {safety} | 我找到了可能的原因：{cause}。我想{action}。{safety} |
| `fixed` | Fixed in {seconds} seconds. {orders} orders failed during the problem. | Selesai dibaiki dalam {seconds} saat. {orders} pesanan gagal semasa masalah ini. | 已在 {seconds} 秒内修复。问题期间有 {orders} 个订单失败。 |
| `auto_fixed` | Your shop had a problem I have seen before. I fixed it in {seconds} seconds. Nothing for you to do. | Kedai anda ada masalah yang saya pernah lihat. Saya sudah baiki dalam {seconds} saat. Anda tidak perlu buat apa-apa. | 您的商店出现了我以前见过的问题。我已在 {seconds} 秒内修复，您无需做任何事。 |
| `not_ours` | The payment company is not answering. Your shop is fine. I switched on "pay at pickup" so customers can still order. | Syarikat pembayaran tidak memberi respons. Kedai anda tiada masalah. Saya hidupkan "bayar semasa ambil" supaya pelanggan masih boleh membuat pesanan. | 支付公司没有响应。您的商店本身没有问题。我已开启“到店付款”，顾客仍然可以下单。 |
| `back_to_normal` | The payment company is working again. I switched card payment back on. | Syarikat pembayaran sudah berfungsi semula. Saya hidupkan semula pembayaran kad. | 支付公司已恢复正常。我已重新开启刷卡付款。 |
| `escalate` | I could not find a safe fix. I have not changed anything. Please contact a developer and show them this report. | Saya tidak jumpa cara baiki yang selamat. Saya tidak mengubah apa-apa. Sila hubungi pembangun dan tunjukkan laporan ini. | 我没有找到安全的修复方法，也没有做任何更改。请联系开发人员并出示这份报告。 |
| `reminder` | I am still waiting for your answer. Your shop is still affected. | Saya masih menunggu jawapan anda. Kedai anda masih terjejas. | 我仍在等待您的答复。您的商店仍受影响。 |
| `promoted` | I have now fixed this kind of problem {n} times. Next time I will fix it at once and tell you after. | Saya sudah baiki masalah jenis ini {n} kali. Lain kali saya akan terus baiki dan maklumkan anda selepas itu. | 这类问题我已成功修复 {n} 次。下次我会直接修复，然后再通知您。 |

**What fills `{action}` and `{safety}`.** The owner never sees an action's code name.

| Action | `{action}` in English | Malay | Chinese |
|---|---|---|---|
| `rollback_release` | go back to the last version of your shop that worked | kembali kepada versi kedai anda yang terakhir berfungsi | 恢复到上一个正常运行的商店版本 |
| `restore_config` | put back the last settings that worked | mengembalikan tetapan terakhir yang berfungsi | 恢复上一次正常使用的设置 |
| `restart_service` | restart your shop | memulakan semula kedai anda | 重新启动您的商店 |
| `free_disk_space` | clear temporary files to free up space | memadam fail sementara untuk mengosongkan ruang | 清理临时文件以释放空间 |
| `set_flag` for `pay_at_pickup` | switch on "pay at pickup" so customers can still order | menghidupkan "bayar semasa ambil" supaya pelanggan masih boleh membuat pesanan | 开启“到店付款”，让顾客仍然可以下单 |

| Used for | `{safety}` in English | Malay | Chinese |
|---|---|---|---|
| `rollback_release`, `restore_config`, `set_flag` | This can be undone. | Tindakan ini boleh dibatalkan. | 此操作可以撤销。 |
| `restart_service` | Your shop will be back in a few seconds. Nothing is lost. | Kedai anda akan kembali dalam beberapa saat. Tiada apa yang hilang. | 您的商店几秒钟后就会恢复，不会丢失任何内容。 |
| `free_disk_space` | Only temporary files are removed. Your orders are not touched. | Hanya fail sementara dibuang. Pesanan anda tidak disentuh. | 只会删除临时文件，不会影响您的订单。 |

Buttons: Approve / Luluskan / 批准. No / Tidak / 不同意. Undo / Batalkan / 撤销.

Have a fluent Malay speaker and a fluent Chinese speaker on the team read this table once before Saturday.

## 5. The task loop

Every task below is done the same way.

- [ ] **1. Paste the task's block** from your day card into a new Codex chat. Codex acts as the lead. It reads the brief, this plan and the contracts, and tells you in five lines what will be built.
- [ ] **2. Say go.** The lead gives the task to a builder agent, which writes the tests first and then the code.
- [ ] **3. Independent check.** The lead gives the result to a separate checker agent, which proves each "Done when" item by running it. A failure goes back to the builder. Two rounds at most.
- [ ] **4. Look yourself.** Read the checker's table. Try the one or two items that matter most by hand.
- [ ] **5. Commit.** Commit, push, and add one line to `docs/codex-log.md`.

**The short way.** Each person pastes one start line (prompt pack, section 0). Codex finds that person's branch and next task in `docs/start.md`, runs this loop for each task, and commits and pushes after each PASS. You still read the five lines, say go, and read the checker's table.

If lead mode is slow or confused on your laptop, use the plain three-message loop in the prompt pack, section 1. Lead mode uses more credits than plain mode. Check `/status` at each checkpoint.

## 6. Kickoff, 10:00 to 10:25. Everyone, one laptop

### Task K1: Repository and rules

**The short way.** Coder 1 starts Codex in a new empty folder and asks it to follow `15-kickoff.md` in the kit. Codex then creates the GitHub repository with the `gh` tool, invites both teammates, and does this task and Task K2. The steps below are the same work by hand.

**Files:** `AGENTS.md`, `docs/brief.md`, `docs/plan.md`, `docs/prompts.md`, `docs/start.md`, `docs/codex-log.md`, `.gitignore`

- [ ] Create the empty repository `jaga-hackathon` on GitHub. Clone it.
- [ ] Copy in from the kit: the brief as `docs/brief.md`, this plan as `docs/plan.md`, the prompt pack as `docs/prompts.md`, the start file as `docs/start.md`, and `AGENTS.md`. Start `docs/codex-log.md`.
- [ ] Copy in from the kit's `codex-setup/` folder: the five skills to `.agents/skills/`, and the two agent files to `.codex/agents/`.
- [ ] Start Codex in the folder. Run `/status` and `/model`. Confirm the model the organisers enabled.

**Done when:** the first commit is pushed, Codex answers "summarise the rules in AGENTS.md" correctly, and Codex names the five skills when asked which project skills it has.

### Task K2: Contracts and a walking skeleton

**Files:** `package.json`, `shared/src/contracts.ts`, a stub in each of `patient/`, `world/`, `jaga/`, `dashboard/`

**Produces:** every name in section 4 as types and constants. A fake event generator in Jaga that emits one example of each live event every few seconds, so lane D can build at once.

**Done when:**
- [ ] `npm install` finishes with no native build step.
- [ ] `.gitattributes` sets LF line endings for all text files, marks `*.png` as binary, and sets `merge=union` for `docs/codex-log.md`.
- [ ] `npm run dev` starts all parts. Each port in 4.1 answers.
- [ ] `npm test` runs and passes, including one test that fails if any file under `jaga/` mentions `chaos`.
- [ ] The dashboard page shows the fake events arriving.
- [ ] On a Windows laptop, `npm install`, `npm run dev` and `npm test` all work. Check this at 10:25, when the first Windows teammate clones. Fix it before anything else.
- [ ] Pushed to `main`. Everyone pulls and starts their lane in a separate working copy (`codex --worktree`, or a branch each).

## 7. Lane A. World

### Task A1: The shop, payment mock and traffic. Target 11:00

**Files:** `patient/`, `world/src/payment-mock/`
**Consumes:** shop contract 4.2. **Produces:** a shop that takes orders, for B1 to watch.

**Done when:**
- [ ] An order placed through the four requests in 4.2 appears in `GET /api/orders` and in the SQLite file.
- [ ] With the payment mock stopped, checkout fails. With `pay_at_pickup` on, it succeeds and the order says `pay_at_pickup`.
- [ ] With `data/` plus `tmp/` over the quota, checkout fails with a "no space left" error in the log.
- [ ] The traffic generator places at least 20 orders a minute and uses a promo code on about one order in three.
- [ ] The shop page shows the menu and the last five orders.

### Task A2: The hosting platform. Target 11:30

**Files:** `world/src/platform/`
**Consumes:** A1. **Produces:** every request in 4.3 for `prod` and `staging`.

**Done when:**
- [ ] `deploy` then `rollback` changes what `GET /healthz` reports as `release`, within 3 seconds.
- [ ] `config` then `config/restore` changes the value the shop uses. `GET config` never shows `PAYMENT_SECRET`.
- [ ] `changes` lists each of those writes with the right `type` and `actor`.
- [ ] `resources` reports disk use against the quota. `free-disk` brings it under 50% and the orders database is unchanged.
- [ ] `dependencies` reports `down` within 4 seconds of the payment mock stopping.
- [ ] `reset` returns both environments to release 1 in under 5 seconds.

### Task A3: The break panel. One failure by 11:30, all four by 12:45

**Files:** `world/src/chaos/`, `world/src/chaos/variants/`
**Consumes:** A2. **Produces:** the four requests in 4.4.

**Done when:**
- [ ] Each request makes the checkout or menu journey fail on the live shop within 5 seconds.
- [ ] `bad-release` appears in the change log as an ordinary release with an innocent summary. Three variants exist and each fails differently.
- [ ] Nothing the break panel writes, in the change log or anywhere Jaga reads, contains a scenario name.
- [ ] After each failure, the matching platform write (rollback, restore, free-disk, or the flag) makes journeys pass again. Check this by hand before Jaga exists.

### Task A4: Staging and drill conditions. Target 13:45

**Files:** `world/src/platform/`
**Produces:** the three `drill/` requests in 4.3, and a staging shop with its own data and payment mock.

**Done when:**
- [ ] Deploying live release N to staging, or applying a live config change to staging, makes staging fail the same way.
- [ ] `drill/fill-disk`, `drill/dependency` and `drill/reset` work on staging and are refused on `prod`.
- [ ] Nothing done on staging changes the live shop's journeys.

Then: help lane D, and harden the break panel for any order of presses.

## 8. Lane B. Core

### Task B1: Watching and incidents. Target 11:15

**Files:** `jaga/src/core/watcher`, `jaga/src/core/incidents`, `jaga/src/core/api`
**Consumes:** the shop (4.2). **Produces:** `journey.sample`, `incident.opened`, the incident record, `/api/state`, `/api/stream`.

**Done when:**
- [ ] Jaga runs the three journeys (menu, cart, checkout) on the timings in 4.5.
- [ ] After a failure starts, an incident opens within 10 seconds. With a healthy shop for 5 minutes, no incident opens.
- [ ] **Review focus 2:** a second failure during an open incident does not open a second incident and does not start a second action.
- [ ] Jaga's state is saved to `state/` under the ops folder. After Jaga restarts, incidents and runbooks are still there.
- [ ] `POST /api/reset` clears Jaga's state, removes installed runbook skills, calls the platform reset, and sends `state.reset`.

### Task B2: Evidence and signature. Target 11:30

**Files:** `jaga/src/core/evidence`
**Consumes:** platform reads (4.3). **Produces:** the evidence folder and the signature (4.5).

**Done when:**
- [ ] Opening an incident writes every file listed in 4.5 within 3 seconds.
- [ ] No file contains the value of `PAYMENT_SECRET`. A test plants a known secret and searches the folder for it.
- [ ] The four base failures give four different signatures. The same failure twice gives the same signature.
- [ ] `errors.txt` groups repeated errors into one line with a count and a first seen time.

### Task B3: The guard, actions and verification. `restore_config` by 11:30, all by 13:00

**Files:** `jaga/src/core/guard`, `jaga/src/core/actions`, `jaga/src/core/audit`
**Consumes:** platform writes, the trust level of a runbook from C4 (until C4 exists, treat every action as `ask`).
**Produces:** `propose(incident, action, params)`, `execute`, `undo`, the audit log, the `action.*` and `verify.*` events, and `incident.resolved`.

**Done when:**
- [ ] An action not in the catalog is refused and the refusal is in the audit log.
- [ ] At `ask` nothing happens until an approval arrives. At `auto` it acts at once. At `shadow` it never acts.
- [ ] After an action, verification passes only when all journeys pass for the hold time in 4.5.
- [ ] **Review focus 5:** one failed check during the hold restarts the hold. Verification fails only at the give-up time.
- [ ] A failed verification undoes the action, and the incident tries the next cause.
- [ ] **Review focus 1:** with two failures active, there are at most two attempts, both undone on failure, then `incident.escalated`. A third action is refused.
- [ ] Every proposal, approval, action, undo and verification is one line in the audit log, and lines are never edited.

### Task B4: Approvals, owner messages, escalation, recovery. Target 13:15

**Files:** `jaga/src/core/approvals`, `jaga/src/core/owner`
**Produces:** `approval.requested`, `approval.decided`, `owner.message`, `incident.escalated`.

**Done when:**
- [ ] Each owner message uses the copy in 4.6 in the language chosen in settings.
- [ ] **Review focus 4:** with no answer, nothing is done and one reminder is sent after 30 seconds. "No" escalates and sends the `escalate` message.
- [ ] `fixed` reports the repair time and the number of checkouts that failed during the incident.
- [ ] After `set_flag pay_at_pickup` was used and the provider has been up for 15 seconds, the flag is set back and `back_to_normal` is sent.
- [ ] Owner undo reverses the last action and counts as a failure for the trust ladder.
- [ ] `POST /api/settings` changes the owner language and the background worker switch, and both survive a restart.

## 9. Lane C. Brain

### Task C1: The investigator worker. Target 11:30

**Files:** `jaga/src/brain/workers/investigator`, `jaga/prompts/investigator.md`, `jaga/prompts/answer.schema.json`
**Consumes:** an evidence folder (start with a hand-made sample, then B2's). **Produces:** `investigate(evidenceDir) -> answer or failure`, and `investigator.progress` events.

**Done when:**
- [ ] A hand-made evidence folder for a bad release returns a valid answer that recommends `rollback_release`, in under 40 seconds.
- [ ] The process is started with standard input closed. A test proves the run ends when Codex ends.
- [ ] Progress lines reach the event stream while the run is going.
- [ ] **Review focus 3:** a run past 60 seconds is stopped. An invalid answer is rejected. There is one retry. Then the function returns a failure.
- [ ] An answer that recommends an action outside the catalog is rejected.
- [ ] When `need_more_evidence` is not empty, one more run is made with that evidence added. Never a third.

### Task C2: The slow path, end to end. Target 13:00

**Files:** `jaga/src/brain/slow-path`
**Consumes:** B1, B2, B3, B4, C1. **Produces:** an unknown incident handled from detection to resolution.

**Done when:**
- [ ] For each of the four base failures, on a fresh reset, Jaga proposes the right action from 4.4's matching fix, and after approval the shop recovers.
- [ ] For provider down, the proposal is `set_flag`, never a rollback or config change.
- [ ] The timeline shows causes, evidence and the proposal as `incident.step` events.
- [ ] From the break to the first proposal is under 45 seconds, four times out of five.
- [ ] When `investigate` returns a failure, the incident escalates with the `escalate` message.
- [ ] The temporary M1 wiring from B3 part 1 is gone. No incident gets a hard-wired proposal.

### Task C3: Runbooks and the fast path. Target 13:45

**Files:** `jaga/src/brain/runbooks`, `jaga/src/brain/matcher`
**Produces:** `runbook.created`, a stored runbook, `match(signature) -> runbook or none`, an installed skill at `.agents/skills/runbook-<slug>/SKILL.md` under the ops folder, and a refreshed `runbooks_index.md`.

**Done when:**
- [ ] A resolved slow-path incident creates one runbook within 1 second, by plain code, with no Codex run.
- [ ] The next incident with the same signature takes the fast path and does not start Codex.
- [ ] A runbook's `confirm` checks are run before acting. If one fails, the incident goes to the slow path.
- [ ] The installed skill has a `name` and `description` in its header and reads sensibly to a human.
- [ ] A second resolved incident with the same signature updates the runbook. It does not create a duplicate.

### Task C4: The trust ladder. Target 14:15

**Files:** `jaga/src/brain/ladder`
**Produces:** `levelOf(runbook)`, `recordResult(runbook, kind, passed)`, `ladder.changed`.

**Done when:** every rule in section 5 of the brief has a test.
- [ ] A new runbook is at `ask`.
- [ ] Three successes in a row with at least one real incident promote it to `auto`. Three drills alone do not.
- [ ] A real failure or an owner undo drops one level and sets the count to zero.
- [ ] A failed drill sets the count to zero and does not change the level.
- [ ] Two passed drills in a row lift `shadow` to `ask`.
- [ ] A runbook whose `cap` is `ask` never reaches `auto`.
- [ ] On promotion the owner gets the `promoted` message.

### Task C5: Fire drills. Target 14:45

**Files:** `jaga/src/brain/drills`
**Consumes:** A4, C3, C4. **Produces:** `drill.started`, `drill.finished`.

**Done when:**
- [ ] After a runbook is created, two drills start by themselves, one after the other.
- [ ] A drill re-creates the conditions on staging from the runbook's `recreate` recipe, waits for staging's incident to open, runs the runbook, and verifies on staging's timings.
- [ ] One drill finishes in under 15 seconds.
- [ ] A drill never changes the live shop. A test watches live journeys during a drill.
- [ ] Staging is reset after each drill, with `drill/reset`. Never with `/platform/reset`, which also resets the live shop.
- [ ] `POST /api/drills` starts a drill for one runbook by hand.
- [ ] **The demo sequence works:** break, approve, two drills pass, promoted, break again, fixed with no human in under 10 seconds.

### Task C6: Background writers. Target 15:00, only if C5 passed

**Files:** `jaga/src/brain/workers/report`, `jaga/src/brain/workers/runbook-text`

**Done when:**
- [ ] After resolution an incident report appears in `reports/` under the ops folder in three languages and `report.ready` fires. It never delays the response.
- [ ] With `background_workers` off, no Codex run starts after resolution and everything else still works.

## 10. Lane D. Face

### Task D1: The dashboard shell. Target 11:15

**Files:** `dashboard/`
**Consumes:** `/api/state` and `/api/stream`, first from K2's fake generator. **Produces:** the three-pane screen in the brief's sketch.

**Done when:**
- [ ] The left pane shows the three journeys as percentages and two small charts, updated live.
- [ ] The middle pane shows the open incident as a timeline that grows line by line, with times.
- [ ] The header shows shop status, share fixed alone, and runbook count.
- [ ] It is readable from two metres away on a laptop screen.
- [ ] The header shows the Baiki robot from `docs/brand/` and the name Baiki. A toggle switches light and dark mode, and every pane is readable in both. Every colour comes from a CSS variable, as in "The name and the look" in the brief.

### Task D2: Owner's phone, break drawer, reset. Target 12:45

**Files:** `dashboard/`

**Done when:**
- [ ] The phone panel shows owner messages as chat bubbles in the chosen language, with EN, BM and 中文 buttons.
- [ ] Approve and No send the decision. The buttons disappear once answered.
- [ ] The "Break it" drawer has four buttons that call the break panel. It shows nothing about what Jaga should do.
- [ ] "Reset demo" asks once, then returns the whole screen to the start in under 5 seconds.
- [ ] Investigator progress appears as it happens, so a 20 second wait is watchable.

### Task D3: The tabs. Target 14:30

**Files:** `dashboard/`

**Done when:**
- [ ] **Trust ladder:** each runbook with its level, counts, and a short history of promotions and demotions. Each runbook has a "Run drill" button that calls `POST /api/drills`.
- [ ] **Learning:** repair time per incident as bars, and the share of incidents fixed with no human.
- [ ] **Audit log:** newest first, plain words.
- [ ] **Reports:** each incident report, with the language buttons.
- [ ] **How we built:** numbers from `docs/codex-log.md` and git, and the four Codex workers with their sandboxes.

### Task D4: Demo readiness. 15:45 to 16:15. Everyone

- [ ] Three full runs of `05-demo-script.md` from "Reset demo", timed. Under 3 minutes each.
- [ ] One run with the failures in a different order.
- [ ] One run with Wi-Fi off after promotion, to show the fast path works offline.
- [ ] Backup video recorded at 16:00 and saved in two places.
- [ ] README with: what it is, how to run it, the six criteria and where to see each.
- [ ] No secret in the repository. Search the files and the git history for the API key. If the submission needs a public link, make the repository public only after this check.
- [ ] Final commit tagged and pushed. Submission sent by 16:15.

## 11. The four checkpoints

All lanes stop. The integrator merges to `main`. Everyone watches one screen. If a check fails, fix it together before going back to lanes.

| Checkpoint | Passes when |
|---|---|
| **M1, 11:30** | Send `POST /chaos/bad-config`. An incident opens. Evidence is written. A hard-wired `restore_config` proposal is sent as `approval.requested`. Approve it with `POST /api/approvals/:id`. The shop recovers. The timeline shows it all. The phone and the break drawer come later, with D2. The hard-wired proposal is the temporary wiring from B3 part 1 |
| **M2, 13:15** | From a reset, each of the four failures is diagnosed by the investigator and fixed after approval. Provider down switches the flag and nothing else |
| **M3, 14:45** | From a reset: break, approve, two drills pass, promoted, break again, fixed alone with `time_to_repair_s` under 10 seconds. The Learning tab shows the drop |
| **Freeze, 15:45** | `main` runs from a clean clone with `npm install` and `npm run dev` |

## 12. Stretch. Pick one at 15:00

| Item | Value in the demo | Cost | Pick it when |
|---|---|---|---|
| **Judge's choice.** The judge types what to break. Codex writes and deploys that break | Highest. Proves Jaga handles what it has never seen | 30 to 40 minutes, lane A and C | M3 passed by 14:45 and the slow path is stable |
| **Patch engineer.** After a rollback, Codex fixes the bug in a separate working copy with a failing test first, and proposes the fixed release at `ask` | High for the Codex criterion | 40 minutes, lane C | The team is ahead and wants more Codex depth |
| **A real phone.** Owner messages also go to Telegram | Medium. A phone buzzing on the table | 15 minutes, lane B | Little time is left |
| **A voice for the owner.** Baiki reads each owner message aloud with OpenAI's voice model GPT-Live-1, and the owner can answer "approve" by voice | High if the hall is quiet enough to hear it. Low if it is not | 45 to 60 minutes, lane B. Needs the API key. Look up the current API with the OpenAI docs tools first | M3 passed by 14:45 and nothing on the demo path is broken. A spoken "approve" goes through the same approval request as the button |

## 13. Proof of Codex use. Keep it from 10:00

- [ ] One line in `docs/codex-log.md` per task: time, lane, what was asked, commit.
- [ ] `/review` at each checkpoint, on the merged code.
- [ ] Five project skills are copied in at kickoff. Use them, and note in the log when one is used.
- [ ] Every task runs with a lead, a builder agent and a separate checker agent. Note in the log each failure the checker caught. It is good evidence.
- [ ] Use parallel agents at least once per lane for independent parts, and note it in the log.
- [ ] At 15:45, ask Codex to turn the log and git history into the "How we built" tab.
