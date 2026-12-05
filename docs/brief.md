# Jaga: Project Brief

**Jaga** (Malay: to guard, to keep watch) is the on-call engineer for apps whose owners cannot fix them. It earns its autonomy one verified fix at a time.

| | |
|---|---|
| Event | Sea x OpenAI Regional Codex Hackathon, Malaysia. Saturday 5 December 2026 |
| Build window | 10:00 AM to 4:30 PM (6.5 hours). Round one judging at 4:35 PM. Top 5 final at 7:00 PM |
| Theme | Solving Unmet Needs with AI |
| Build directions | 01 Autonomous & Adaptive AI, and 03 Deep Domain AI |
| Team | 3 to 4 people, software and IT background |
| Rule, confirmed by the organisers on 14 November | "All building must take place on the day - only code written during the hackathon will be assessed. Pre-built code or existing projects will not be accepted. Come with ideas in mind." This kit holds documents and prompts only |
| Credits | Each participant gets USD 100 in Codex credits and USD 100 in API credits |
| Attendance | Every member is present for the full day. Fewer than 3 members present means disqualification |

This brief is the single source of truth for what we build. On the day it is pasted into the new repository and given to Codex as the specification.

---

## 1. The idea in 60 seconds

More and more apps are built by AI, or by a freelancer who has since left. The owner is a shopkeeper, not an engineer. When the app breaks at 3 AM, nobody can fix it, and orders are lost until someone notices.

Jaga watches the live app. When something breaks it works the way a site reliability engineer (SRE) works: find what changed, stop the damage first with a reversible action, check that customers are served again, then explain it to the owner in plain language.

Jaga is not trusted on day one. Every kind of fix starts at "ask first". A fix is promoted to "automatic" only after it has worked several times, including practice runs on a staging copy. One failed fix demotes it. This is how real teams onboard a new on-call engineer: shadow, then supervised, then holding the pager alone.

The two questions the judges ask for Direction 01 are answered on screen, with numbers:

- **Can you trust it to run alone?** Yes, because trust is earned per fix, is visible, and is taken away on failure.
- **Does it get better the more it runs?** Yes. The time to repair falls with each incident, and the share of incidents fixed with no human rises.

## 2. Why this, and why us

- **The unmet need is new and growing.** AI coding tools let anyone ship an app in an afternoon. They did not give those people an operations team. Existing AI on-call products are sold to companies that already have engineers.
- **It is our own domain.** Direction 03 asks "would a domain expert trust this to do their job?" We are the domain experts. Running software is our daily work, so we can answer any expert question from a judge.
- **It fits Direction 01 word for word.** The product is the trust question and the improvement question.
- **It uses Codex twice.** We build it with Codex, and Codex runs inside it as the investigator and repair engineer.

**What the evidence says.** Published research from 2025 and 2026 supports the trend. About one in three people who build software with AI tools at work has no programming background. 82% of companies had a major production failure caused by AI-written code in six months, and those companies have engineers. Only 6% of companies fully trust AI agents to run core processes alone, which is why Jaga earns its trust step by step. The sources and their limits are in the kit file `16-market-evidence.md`. That file is for the pitch, not for the build.

**One limit matters.** We found no number for small shops in Malaysia that run AI-built apps. So we say that this is where software is going. We do not say that Malaysian shops are full of AI-built apps.

## 3. Who it is for

**The owner.** A small business owner whose online shop, booking page or ordering app was built by AI or by a freelancer. They cannot read code. They want one thing: "is my shop working, and if not, is someone fixing it?" They speak Malay, English or Chinese.

**The demo owner.** A food stall owner with a small pre-order website. The site is built by Codex in the first 30 minutes of the hackathon. Nobody on the team reads its code. That is the point of the demo.

## 4. What Jaga does

One loop, six steps. Each step is visible on the dashboard.

1. **Detect.** Jaga acts as a customer every few seconds: open the menu, add to cart, place an order. If the success rate of these journeys drops below the target, an incident opens. It watches what customers experience, not CPU graphs.
2. **Collect evidence.** Jaga gathers facts into an evidence folder: the journey results over time, recent error logs grouped by type, everything that changed in the last 30 minutes (deployments, configuration), disk and memory, and the health of outside services such as the payment provider.
3. **Diagnose.** Jaga first checks whether the incident matches a runbook it already knows. If yes, it goes to step 4 at once. If no, the investigator (Codex, running headless with read-only access to the evidence folder and nothing else) produces a ranked list of likely causes, each tied to evidence, and recommends one action from a fixed catalog. If the evidence is not enough, it says what else it needs, and Jaga runs it once more with that added. Two runs at most per incident.
4. **Act, inside the rules.** Every change goes through one guarded door. The guard checks the trust level for this fix. "Ask first": the owner gets a message with one Approve button. "Automatic": Jaga acts and then tells the owner. Only actions from the catalog are possible, and each one can be undone.
5. **Verify.** Jaga keeps acting as a customer. The fix counts only if journeys succeed again and stay healthy for a hold period. If not, Jaga undoes its own action and tries the next cause, or stops and hands over to a human with the evidence.
6. **Learn.** Jaga writes a runbook for this kind of incident, practises it on a staging copy of the app (a fire drill), and updates the trust level. It writes an incident report for the owner: what happened, how many customers were affected, what was done, what happens next time.

**Speed targets for the demo**

| Step | Target |
|---|---|
| Incident opens after the break | within 10 seconds |
| First proposed fix for an unknown incident | within 45 seconds |
| Repair of a known incident at "automatic" | within 10 seconds |
| Hold period before a fix counts as verified | 15 seconds |

For reference: one investigator run took 19 seconds in our test on 2 December (section 20).

## 5. The trust ladder

Each runbook has one of three levels.

| Level | What Jaga does | How it gets there |
|---|---|---|
| **Shadow** | Says what it would do. Does nothing | A runbook drops here when it fails at "ask first" |
| **Ask first** | Proposes the fix. Owner taps Approve | Every new runbook starts here. A runbook in Shadow returns here after 2 passed fire drills in a row |
| **Automatic** | Fixes, then tells the owner | After 3 verified successes in a row. Fire drills count, but at least 1 must be a real incident |

Rules:

- **One failure demotes.** On a real incident, a fix that does not pass verification, or that the owner undoes, drops the runbook one level and resets its success count to zero.
- **A failed fire drill** resets the success count to zero. It does not demote.
- **Shadow is not a dead end.** Jaga keeps drilling a Shadow runbook on staging. Two passed drills in a row bring it back to "ask first".
- **Risky actions have a ceiling.** Deploying a code patch or changing the database structure never goes above "ask first".
- **Circuit breaker.** At most two actions per incident. If both fail, Jaga undoes them, stops, and escalates with the evidence.
- **Everything is recorded.** An append-only audit log holds every proposal, approval, action, undo and verification.

## 6. How it gets better

Three things improve, and all three are shown on the dashboard.

1. **Runbooks.** After each solved incident Jaga writes a runbook: how to recognise this incident, how to confirm it, which action to take, how to verify, how to undo. Runbooks are stored as Codex skills, so the investigator also reads them when a new incident is similar but not identical.
2. **Fire drills.** Jaga keeps a staging copy of the app. In a drill it re-creates the conditions it observed in a past incident, then runs the full response against staging: detect, match the runbook, act, verify. Passed drills count toward promotion. Jaga gets better even on days when nothing breaks.
3. **Trust.** Promotions move incidents from the slow path (investigate, ask, wait) to the fast path (recognise, fix, tell).

**How a drill re-creates a failure without being told the scenario**

Jaga never learns which break button was pressed. It does know what it observed, because that is in the evidence. Each runbook stores a "re-create" recipe built from that evidence, using four condition setters that work on staging only:

| Observed in the evidence | Re-created on staging by |
|---|---|
| Release N was deployed just before the errors | Deploying release N to staging |
| Setting K was changed to value V | Applying the same change to staging |
| The disk allowance was full | Filling the staging disk allowance |
| An outside service stopped answering | Cutting staging off from that service |

The break panel and the drills may share low-level helper code. The response path (detect, diagnose, act) is never given a scenario name by either of them.

**Drill timing.** Staging uses shorter timings than the live shop: a check every second and a 5 second hold. One drill takes about 10 seconds. Two run one after the other, about 20 to 30 seconds in total.

**Runbooks are created at once.** Plain code builds the runbook from the investigator's structured answer and the action that worked. No extra model run is needed before the drills start. A Codex worker improves the human-readable text later, in the background.

**The numbers on screen**

- Time to repair, per incident, as a chart that falls.
- Share of incidents fixed with no human.
- Runbooks known, drills passed, current level of each.

## The name and the look

**Name on screen: Baiki** (Malay: to repair). Tagline: "Detect. Repair. Restore." The dashboard, the owner's phone and every owner message show the name Baiki. In code, folder names, settings, the repository and these documents, the name stays `jaga` and Jaga. Do not rename anything in code.

**Logo.** Four image files are in `docs/brand/`. `baiki-mark-light.png` and `baiki-mark-dark.png` show the robot only, for the header. `baiki-logo-light.png` and `baiki-logo-dark.png` show the robot with the name and the tagline. The light files have a white background and the dark files have a black one. So the header behind the logo is white in light mode and black in dark mode. The files are binary: `.gitattributes` must mark `*.png` as binary.

**Colours.** Three brand colours. Define them once as CSS variables and use only the variables.

| | Light mode | Dark mode |
|---|---|---|
| Page and header background | `#ffffff` | `#000000` |
| Panels and cards | `#e8dcc4` | `#283b2f` |
| Text | `#283b2f` | `#e8dcc4` |
| Accent: buttons, selected tab, highlights | `#8b5cf6` | `#8b5cf6` |

- A toggle in the header switches between light and dark. The first view follows the laptop's setting. The choice is remembered.
- Violet is never used for small text. Text on a violet button is white and bold.
- Status colours are separate from the brand: green for healthy, amber for waiting, red for failing, each with a text label. They must be readable in both modes. Violet never means a status.
- Large type and high contrast still come first. The screen is read from two metres away.

## 7. What we build on the day

Six parts. All run on one laptop. No cloud account and no Docker is needed.

| Part | What it is |
|---|---|
| **The patient** | A small food pre-order website: menu, cart, checkout with a mock payment provider, order list. Runs as a real process with real releases, real configuration and a real database. A traffic generator places orders all the time so there is live activity |
| **The break panel** | Buttons that cause real failures in the patient (section 8). No scenario label is ever passed to Jaga. Jaga sees only symptoms |
| **Jaga core** | The watcher, the evidence collector, the guard with its action catalog, the trust ladder, the runbook matcher for the fast path, the fire drill runner, the audit log |
| **Jaga's Codex workers** | Headless Codex runs with strict sandboxes (section 9): investigator, runbook writer, report writer, and as a stretch, patch engineer |
| **The staging copy** | A second instance of the patient on another port with its own copy of the database. Used only for fire drills |
| **The dashboard** | One screen for judges (sketch below), with an owner's phone panel that shows the plain-language messages and the Approve button. It has a clearly labelled "Reset demo" control that clears incidents, runbooks and trust levels, so each new judge sees the story from the start |

**Screen sketch**

```
+----------------------------------------------------------------------------+
| BAIKI   Shop: Healthy    Fixed alone: 67%    Runbooks: 3    [ BREAK IT v ]  |
+----------------------+----------------------------------+------------------+
| THE SHOP             | INCIDENT #4   checkout failing   | OWNER'S PHONE    |
| (live view)          |                                  |  [EN] [BM] [中文] |
|                      | 15:02:11 Detected  checkout 12%  | +--------------+ |
| Journeys             | 15:02:14 Evidence collected      | | Your shop's  | |
|  menu      100%      | 15:02:15 Changed: release #7,    | | checkout is  | |
|  cart      100%      |          40 s before errors      | | failing. I   | |
|  checkout   12%      | 15:02:31 Cause 1 (high): bug in  | | want to go   | |
|                      |          release #7              | | back to the  | |
| Orders/min  ▁▂▅▂▁    |          Cause 2 (low): payment  | | last version.| |
| Errors/min  ▁▁▂█▇    | 15:02:33 Proposed: roll back     | | It can be    | |
|                      |          Level: ASK FIRST        | | undone.      | |
|                      | 15:02:41 Approved by owner       | | [ Approve ]  | |
|                      | 15:02:44 Rolled back to #6       | | [ No ]       | |
|                      | 15:02:59 Verified. Repair: 48 s  | +--------------+ |
+----------------------+----------------------------------+------------------+
| [Timeline] [Trust ladder] [Learning] [Audit log] [Reports] [How we built]  |
+----------------------------------------------------------------------------+

Trust ladder tab                        Learning tab
  Bad release -> roll back   AUTOMATIC    Repair time per incident
    3 of 3 verified, 2 drills               #1 ████████████ 48 s
  Bad config -> restore      ASK FIRST      #2 ███ 11 s
    1 of 3 verified, 1 drill                #3 █ 5 s
  Disk full -> free space    ASK FIRST      #4 █ 4 s
    0 of 3 verified
```

## 8. Failures the patient can suffer

Each one is caused for real. Each needs a different response, which shows judgement and not one trick.

**Base set (must work)**

| # | Failure | How it is caused | Right response |
|---|---|---|---|
| S1 | Bad release | A new release with a real bug in checkout is deployed | Roll back to the last good release |
| S2 | Bad configuration | A setting is changed to a wrong value | Restore the last known good configuration, restart |
| S3 | Disk full | A runaway job fills the disk allowance with temporary files | Free space from safe paths only. Customer data is never touched |
| S4 | Payment provider down | The mock payment provider stops answering | Do **not** touch our code or settings. Switch on "pay at pickup", tell the owner. Switch back when the provider returns |

S4 matters. It shows Jaga knows when the problem is not ours, and chooses to degrade gracefully.

**Stretch (only after the base set and the learning loop work)**

| # | Failure | Right response |
|---|---|---|
| S5 | Unknown problem with no safe action | Investigate, find no safe fix, escalate with clear evidence. Shows Jaga knows its limits |
| S6 | Judge's choice | The judge types what to break in plain words. Codex writes that break and deploys it. Jaga handles a failure it has never seen |
| S7 | Slow page after data growth | Add a database index. Stays at "ask first" forever |

## 9. How Codex runs inside Jaga

Codex is used headless (`codex exec`). Each worker gets the smallest sandbox that lets it do its job. Write access and network access are blocked by the operating system, not by a prompt.

| Worker | Job | Sandbox | Blocks the response? |
|---|---|---|---|
| **Investigator** | Reads the evidence folder. Returns causes, evidence and one recommended action in a fixed structure | Read-only. Cannot write anything. No network. Started inside the evidence folder | Yes. One run, 60 second limit |
| **Runbook writer** | Improves the human-readable text of a runbook that plain code already created | May write only to a drafts folder | No. Background |
| **Report writer** | Writes the owner's incident report in English, Malay and Chinese | May write only to a reports folder | No. Background |
| **Patch engineer** (stretch) | After a rollback, reproduces the bug with a failing test, fixes it, runs the tests | May write only inside a separate working copy of the app's code | No. Background |

Three design points to state in front of judges:

- **The model proposes, the guard decides.** No Codex worker can change the live app. Workers return a recommendation. Plain code checks it against the action catalog and the trust ladder, then acts.
- **Jaga cannot edit its own skills.** A runbook becomes active only after the plain-code side checks it and it passes a fire drill.
- **The fast path needs no model.** A known incident at "automatic" is matched and fixed by plain code in seconds. It works even if the network is down. The model is for the unknown.

**Be exact about what the sandbox does.** We tested it (section 20). The read-only sandbox blocks all writes and all network. It does **not** limit which files can be read. So we say "it cannot change anything and cannot reach the network", and we do not say "it can only see the evidence folder". We limit what it reads in two other ways: secrets are masked before evidence is written, and the app's secrets file is never copied into evidence. Tightening read access with a Codex permission profile is a hardening step for after the hackathon.

**Background workers can be switched off.** One setting turns off the runbook writer and report writer. Use it if Codex usage limits get tight on the day. The demo still works, because plain code creates the runbook and a template creates the owner message.

**If Codex is slow or unreachable:** known incidents are still fixed. For an unknown incident Jaga tells the owner that it has collected the evidence and is escalating, and it keeps retrying. It never guesses.

## 10. Hard limits

Jaga never does these, at any trust level:

- Delete or change customer data.
- Read or change secrets. Secrets are masked in all evidence.
- Touch anything outside the app's own folders.
- Take an action that is not in the catalog.
- Take an action that cannot be undone. The only exceptions are restarting the service and clearing temporary files that the app can re-create.
- Take a third action in one incident.
- Act when the evidence conflicts. It escalates and says why.

**Action catalog (base):** roll back release, restore configuration, restart service, free disk space from safe paths, switch a named feature on or off.
**Stretch:** deploy a tested patch, add a database index. Both are capped at "ask first".

Each action has a risk class, a precondition check, a verification, and an undo or a stated reason why none is needed.

## 11. Goals, non-goals, anti-goals

**Goals**

1. A judge breaks the app in any order from the base set, and Jaga handles each one correctly while they watch.
2. The second time a failure happens, repair is visibly faster, with no human.
3. Trust levels, evidence and the audit log are readable in seconds by a non-engineer.
4. The owner's messages make sense to someone who has never seen code.
5. Clear proof of deep Codex use, both in how we built it and inside the product.

**Non-goals**

- User accounts, login, multi-tenant setup, billing.
- Real cloud platforms (Kubernetes, AWS and so on). The platform adapter is local processes. The same verbs would map to other platforms later.
- A real payment provider.
- A mobile app, a landing page, a long slide deck. Five slides at most, for the final round only.

**Anti-goals** (these make it a failure even if it looks good)

- **A faked fix.** No code path may check which scenario was triggered. Jaga sees symptoms only.
- **A chatbot.** Jaga is not something you talk to. It acts.
- **A scripted demo** that breaks when the judge picks a different order.
- **An agent with free shell access** to the live app. That is the opposite of the trust story.
- **A feature we must explain for more than 30 seconds.**

## 12. Constraints

- 6.5 hours of building. Feature freeze at 3:45 PM. Submit by 4:15 PM, not 4:30 PM.
- All product code is written on the day, by Codex, driven by the team.
- The demo runs on one Apple Silicon Mac with 16 GB of memory. The only outside dependency is Codex access over the venue Wi-Fi, with a phone hotspot as backup.
- Two of the three team members build on Windows laptops. The code must run on macOS and on Windows.
- Each participant has USD 100 in Codex credits and USD 100 in API credits. Keep headless runs few and small anyway: one investigator run per unknown incident, a second only when the first asks for more evidence, 60 second limit each.
- Jaga's headless runs use the Codex sign-in of the laptop that runs the demo, so they spend that person's Codex credits. Choose the demo laptop by 2:00 PM, check its remaining credits with `/status`, and keep its owner on light Codex work after that.
- Any API key lives in an environment variable. It is never committed and never written to evidence.
- One headless run takes about 20 seconds. The dashboard must stream progress so the wait is watchable.
- We do not know yet how judging is run. Plan for both: we present at our table, and the judge may choose which failure to cause.

## 13. The demo story (3 minutes)

| Time | What happens |
|---|---|
| 0:00 | "This shop was built by Codex at 10:15 this morning. Nobody on our team has read its code. Its owner cannot read code either. So who fixes it at 3 AM?" |
| 0:20 | The judge presses a break button. The checkout number drops. An incident opens. Jaga's reasoning appears line by line: what changed, likely causes, evidence |
| 0:45 | Jaga proposes a rollback. The level is "ask first". The owner's phone shows the message. The judge taps Approve. Jaga rolls back, verifies, reports: repaired in about 45 seconds, 3 orders failed, here are the customers to contact |
| 1:15 | A runbook appears at once. Two fire drills start on the staging copy. While they run (about 25 seconds), show the trust ladder: "It can only do what is in the catalog. Every action can be undone. One failure and it is demoted." The runbook is promoted to "automatic" on screen |
| 1:45 | The judge breaks it the same way again. Fixed in about 5 seconds with no human. The repair time chart drops |
| 2:05 | The judge stops the payment provider. Jaga does not touch the code. It switches on "pay at pickup" and tells the owner. "It knows when the problem is not ours." |
| 2:35 | Audit log, one glance. Every proposal, approval, action and check is recorded |
| 2:45 | "We built this with Codex. Codex is also the investigator inside it. Its runbooks are Codex skills. It runs in a Codex sandbox that cannot write and cannot reach the network." |

## 14. How it scores against the six criteria

| Criterion | Our evidence |
|---|---|
| 1. Problem & solution fit | Apps without engineers is a real and growing problem, and published numbers support it (`16-market-evidence.md` in the kit). An on-call engineer is the direct answer. Weak spot: no number for small shops in Malaysia, and no owner has told us this themselves |
| 2. Build quality | Judges break it themselves, in any order. Failures are real. Fixes are verified by customer journeys |
| 3. Insight & originality | Earned autonomy per fix. Self-run fire drills. Runbooks as skills. A sandbox that stops the agent editing its own rules |
| 4. Real-world value | Repair time and failed orders are measured on screen. The owner needs no technical skill |
| 5. Build direction | 01: trust and improvement are the product. 03: it follows real SRE practice (section 15) |
| 6. Use of Codex | Built with Codex using project rules, skills, parallel agents and reviews. Codex also runs inside the product in four sandboxed roles |

## 15. SRE practice that Jaga follows

This is the Direction 03 answer. Each line is something a working SRE does, and Jaga does the same.

- Measure what customers experience, not machine health.
- Ask "what changed?" first.
- Stop the damage before finding the root cause.
- Prefer the action that can be undone.
- Verify the fix by the customer measure, not by "the command succeeded".
- Count who was affected.
- Write a blameless report with a timeline and follow-up actions.
- Keep runbooks. Practise them in drills.
- Bring a new on-call engineer in by stages: shadow, supervised, alone.

## 16. Approaches considered

**Which product**

| Option | Trade-off | Result |
|---|---|---|
| **Jaga**, on-call engineer for apps without engineers | Best fit to Directions 01 and 03, safest live demo, deepest Codex use. Weakest on originality because AI on-call tools exist | **Picked by the team** |
| TolongIT, IT support for families and small offices | Widest human appeal. Needs admin rights on a laptop. Fixes may look too simple for Deep Domain | Not picked |
| Sulit, privacy engineer that proves data leaks | Probably unique in the room. Feels less like an autonomous agent. Legal questions are outside our field | Not picked |

**How the investigator works**

| Option | Trade-off | Result |
|---|---|---|
| **Evidence folder plus structured answer.** Plain code collects evidence. Codex reads it in a read-only sandbox and returns a recommendation in a fixed structure | Strongest safety story. Fewest moving parts. Easy to test. The investigator cannot explore freely, so it may ask for more evidence in rounds | **Picked** |
| Live tools. Codex calls diagnostic tools itself through a tool server | Feels more agentic. More parts to build and to break at the venue | Possible upgrade later |
| The model API called directly, with the same prompt and the same answer structure | Probably faster per run, and API credits are provided. Uses Codex less, which weakens criterion 6 | Kept as the fallback if headless Codex is unstable at the venue |

**Where the patient runs**

| Option | Trade-off | Result |
|---|---|---|
| **Local processes with numbered release folders** | Starts in seconds. Nothing to install. Rollback is a real, classic operation | **Picked** |
| Containers | More like production. Slower, heavier on a 16 GB laptop, one more thing to fail on stage | Dropped |

## 17. Who decided what

**Decided by the team**

- Build directions 01 and 03.
- The product is Jaga, as described in sections 1, 4, 5 and 6: watch a live app, diagnose like an SRE, fix by rollback, restart, configuration change or a Codex patch, verify, report in plain language, start every fix at "ask first", write runbooks, run fire drills, and demo it with a break button.

**Calls made by Claude while preparing this kit. Change any of them.**

- The demo patient is a food pre-order website built by Codex in the first 30 minutes.
- Three trust levels, the promotion rule of 3 verified successes with at least 1 real, and the rules for dropping to Shadow and leaving it (section 5).
- How fire drills re-create a failure from evidence, and the shorter timings on staging (section 6).
- Plain code creates the runbook. Codex only improves its text in the background.
- One investigator run per incident, two at most, 60 second limit.
- The "Reset demo" control.
- The four base failures and three stretch failures in section 8.
- The investigator design, local processes, and no containers (section 16).
- One language for everything: TypeScript on Node 22. Switch to Python if the team is stronger there.
- The owner's phone is a panel on the dashboard. A real Telegram message is a stretch.
- Owner messages in English, Malay and Chinese.
- The speed targets in section 4 and the demo timings in section 13.
- The patch engineer is a stretch, not part of the base.

## 18. Left to the builder

- Libraries, folder layout and data storage. Prefer what installs with no native compilation.
- The visual design of the dashboard. The sketch shows content and layout, not style.
- Exact thresholds for detection, tuned so the demo is fast but does not flap.
- The exact wording of worker prompts. The prompt pack in this kit gives starting versions.
- Names of the demo shop and its products.
- Which Codex model and reasoning level each worker uses. Start fast and light for the investigator.

## 19. Open risks

| Risk | What we do about it |
|---|---|
| Confirmed: no pre-built code. Not confirmed: whether written notes, prompts and a rules file may be pasted in | Check the event page FAQ, then email the organisers (draft in this kit). Kit holds no code either way. If prompts and rules files may not be pasted in, we print this brief as our notes and type the prompts by hand. That costs about 20 minutes |
| "More context on the build directions will be shared on the day" | Jaga fits directions 01 and 03 as published. Listen at the opening ceremony. Run the fit check in `00-START-HERE.md` at 10:00 before Task K1 |
| We do not know how judging is run or what must be submitted | Ask in the same email. Keep proof of Codex use from 10:00 AM. Record a backup video at 4:00 PM whether or not one is required |
| Codex speed or credits at the venue | Fast path needs no model. Time limit on each headless run. Background workers can be switched off. Keep the demo laptop's Codex usage light after 2:00 PM. If headless Codex is unstable, the investigator switches to the model API with the same prompt and answer structure, paid from the API credits |
| A judge who knows Codex asks what the sandbox really blocks | We tested it and we state it exactly (section 9). Never claim more than the test showed |
| Venue Wi-Fi fails | Phone hotspot ready. Known incidents still work offline |
| Judges say "AI on-call tools exist" | Lead with the trust ladder and fire drills. They are the new part |
| A judge says small shops in Malaysia do not have AI-built apps yet | Agree that it is early, and use the numbers and the answer in the kit file `16-market-evidence.md`. Never invent a number or a quote |
| We run out of time | Milestones with cut lines in the build plan. The learning loop is built before any stretch item |
| A live demo step hangs | Backup video recorded at 4:00 PM |

## 20. Checked on our laptop on 2 December 2026

These were tested, not assumed. Machine: Apple Silicon Mac, 16 GB, macOS 26.6. Codex CLI 0.173.0, signed in with ChatGPT.

| Check | Result |
|---|---|
| Headless run with a fixed answer structure | Works. `codex exec` with `--output-schema` returned a valid structured answer |
| Time for one investigation | 19 seconds, about 23,000 tokens. Model `gpt-6.2-sol`, low reasoning, read-only sandbox, six small evidence files |
| Quality of that answer | Correct cause and correct action (roll back the release), with evidence cited by file |
| Read-only sandbox: write a file | Blocked |
| Read-only sandbox: reach the internet | Blocked |
| Read-only sandbox: read a file outside the working folder | **Allowed.** Reads are not limited by default |
| Started from a program without closing its input | **Hangs.** `codex exec` prints "Reading additional input from stdin" and waits forever |
| Run inside a folder Codex does not trust, without `--skip-git-repo-check` | Exits in one second with "Not inside a trusted directory" |
| The same investigation with three MCP servers configured on the laptop | 16 seconds. With `--ignore-user-config`, 14 seconds. Correct answer both times |
| Codex finds project skills in `.agents/skills/` | Yes. All five kit skills were listed |
| A lead chat that runs a builder subagent and a separate checker subagent | Works. On a toy task the checker caught a failure and the builder fixed it. 2 minutes, about 339,000 tokens, 96% cached |

**Two rules for the build that come from these checks**

1. Whatever starts `codex exec` must close its standard input. Otherwise the investigator hangs and looks broken.
2. Do not rely on the sandbox to hide files. Keep secrets out of the evidence.
