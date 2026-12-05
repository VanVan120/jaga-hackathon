# Baiki Action Registry

Every action Baiki can take sits in one of three layers, set in this registry and enforced by the guard, which acts as the Constitutional Engine. The agent recommends an action; the guard decides its layer by exact match, and anything not listed is blocked. This registry implements The Baiki Constitution and changes only through its amendment process (Part C1).

## The three layers

Every action sits in one of three layers, set by its effect on the live app and on the owner's business, never by the model's opinion.

| Layer | Name | What Baiki does | What falls here | Name in code |
| --- | --- | --- | --- | --- |
| L1 | Automatic | Acts on its own, then tells the owner | Read-only work, work inside Baiki's own areas, and repairs that have earned L1 | `auto` |
| L2 | Ask permission | Proposes the action; the owner taps Approve or No | Every new repair, plus actions that change code or database structure, set something new, have no full undo, stop sales, cost money, or are reserved to the owner (Article III.7) | `ask` |
| L3 | Restricted | Never, even with owner approval | Anything that breaks a hard limit of the constitution, and anything not in this registry | None |

**Implementation note** At `shadow`, the guard records a repair proposal without asking the owner or changing the shop. The audit classification for a `shadow` repair is L2.

### How a repair earns L1

Repairs are the only actions that move between layers. Each repair runbook holds its own layer.

1. Every new repair runbook starts at L2.
2. **L2 to L1:** 3 verified successes in a row. Fire drills count, but at least 1 must be a real incident.
3. **L1 to L2:** one real failure, meaning a fix that fails verification or that the owner undoes. Its success count resets to zero.
4. A failed fire drill resets the count to zero but does not change the layer.
5. Actions marked "Always L2" below never earn L1, however often they succeed.
6. The owner can move any runbook back to L2 at any time, but can never move one up.

Schedule 3 of the constitution holds the same rules with a diagram.

## L1 Automatic: always

Eleven actions read or prepare without touching the live app, so they always run on their own.

| Action ID | Maintenance action | Mandatory conditions | Constitution | Name in code |
| --- | --- | --- | --- | --- |
| `observe.journeys` | Run synthetic customer journeys: menu, cart, checkout | Test orders tagged synthetic and kept out of the owner's order list and kitchen; no real payment is ever taken | II.1, IX.4 | `checkJourneys` |
| `observe.logs` | Read application logs | App's own log folder only; masked under Schedule 4 before anything is written to evidence | IV.1, IV.2 | `logs` |
| `observe.changes` | Read what changed in the last 30 minutes: releases and settings | Setting values pass the secret filter; the secrets file is never opened | IV.2, IV.3 | `changes` |
| `observe.resources` | Read disk, memory and process health | App's own process and folders only | A1 | `resources` |
| `observe.dependencies` | Check the health of outside services, such as the payment provider | Health endpoints listed in the owner manifest; no payment or data calls | II.5 | `dependencies` |
| `observe.source` | Inspect source code, read-only | Separate working copy; secrets file excluded | IV.3, V.10 | None |
| `investigate.run` | Run the investigator on the evidence folder | Read-only sandbox, no network, standard input closed, 60-second limit, at most 2 runs per incident | IV.5, V.8 | `investigate` |
| `report.contacts` | Show the owner which customers to contact | Read from the owner's database onto the owner's screen only; never stored in evidence, logs or reports | IV.7 | None |
| `draft.write` | Draft runbook text, owner reports and customer notices | Drafts and reports folders only; Baiki never sends a customer notice | III.6, X.2 | None |
| `drill.run` | Run a fire drill on the staging copy | Staging port, folder and database only; condition setters refuse live targets | II.9, X.3 | None |
| `patch.prepare` (stretch) | Modify source code in a separate working copy and run its tests | Isolated working copy; live release folders untouched | V.10 | None |

## Repairs: start at L2, can earn L1

Five repairs change the live app. Each one restores a known good state with a full undo, or needs no undo, so each can earn L1.

| Action ID | Maintenance action | Mandatory conditions | Undo | Constitution | Name in code |
| --- | --- | --- | --- | --- | --- |
| `repair.restart` | Restart the application service | Service named in the owner manifest; process unhealthy, or restart needed after a configuration restore | None needed: no stored state changes | Schedule 2 | `restart_service` |
| `repair.free_disk` | Clear temporary files and caches | Disk allowance above threshold; every file under a declared safe path; no business data affected | None needed: files are re-creatable | II.4 | `free_disk_space` |
| `repair.feature_switch` | Switch a named feature on or off, such as pay at pickup, or cut off a failing integration | Feature or integration listed as switchable in the owner manifest; customers see the change; switched back when the cause clears | Switch back | II.5, II.6, VII.7 | `set_flag` |
| `repair.rollback` | Roll back to the previous release | Target release verified good; the bad release went live before the errors; undo state saved; customer data untouched | Redeploy the release rolled back from | VII.2, VII.5 | `rollback_release` |
| `repair.restore_config` | Restore the last known good configuration | Last good configuration stored; a setting change seen before the errors; secrets stay in place | Re-apply the changed setting | VII.4 | `restore_config` |

The first time a bad release breaks checkout, rollback is at L2 and the owner approves it. Once it has earned L1, the same failure is repaired in about 5 seconds with no human. A compromised integration can be isolated only through `repair.feature_switch`, and only when the owner listed it as switchable. A suspected compromise is also a possible personal data breach and follows Schedule 5 of the constitution.

## L2 Ask permission: always

Ten actions always need the owner's approval, however many times they have worked. Each one either changes code or data structure, sets something new instead of restoring a known good state, cannot be undone, stops sales, costs money, or touches a decision the constitution reserves to the owner.

| Action ID | Maintenance action | Why it always asks | Mandatory conditions | Undo | Constitution | Name in code |
| --- | --- | --- | --- | --- | --- | --- |
| `change.deploy_patch` (stretch) | Deploy a tested code patch to the live app | New code nobody has run in production | A failing test reproduced the bug; all tests pass in the working copy; the previous release is kept as the recovery point | Roll back to the previous release | V.4, VII.8 | None |
| `change.dependency_update` | Upgrade a library to fix a known security flaw | New code from outside the app | All tests pass in the working copy; the previous release is kept as the recovery point | Roll back to the previous release | V.4 | None |
| `change.db_index` (stretch) | Add a database index | Changes database structure | Slow query observed; the index changes no data | Drop the index | V.4 | None |
| `change.setting_new_value` | Change a setting to a value it has never had, such as a longer payment timeout | Sets something new instead of restoring a known good value | Value inside a range the owner manifest allows; never a secret | Restore the previous value | VII.2 | None |
| `change.rollback_further` | Roll back more than one release | May remove features or menu changes the owner made on purpose | Target release was verified good when it ran; the owner is told what it removes | Redeploy the current release | VII.5 | None |
| `change.pause_ordering` | Pause online ordering and show a "temporarily closed" notice | Stops all sales | No repair has worked, or personal data may still be exposed; customers see a clear notice | Reopen ordering | II.1, IV.9 | None |
| `change.delete_old_releases` | Delete old release folders to free disk space | Cannot be undone | Never the last 3 verified-good releases or the rollback target | None: owner decides because it is permanent | VII.3, VII.8 | None |
| `change.plan_upgrade` (real deployment) | Increase hosting resources or disk allowance | Costs the owner money | Owner sees the price before approving | Downgrade the plan | III.7 | None |
| `change.data_abroad` | Turn on any feature that sends personal data outside Malaysia | A legal decision for the data controller | Owner confirms a lawful basis under PDPA section 129 | Turn the feature off | IV.4 | None |
| `control.resume` | Resume automatic repairs after a suspension | Only a person can confirm the cause is fixed | A person has checked the cause listed in Part C4 | Suspend again | C4 | None |

Some requests sound like they belong here but are L3, because Baiki itself must never do them even with approval: restoring the database from a backup (it overwrites orders placed since), rotating a leaked password or API key (Baiki never touches secrets), and refunding a customer (a money decision about one person). Baiki prepares the facts and the owner does these by hand.

## L3 Restricted: never

Fifteen entries, including the catch-all for anything unlisted, can never run, even with the owner's approval.

| Action ID | Action | Constitution | Name in code |
| --- | --- | --- | --- |
| `forbidden.customer_data` | Delete, edit, export or move customer records, including restoring the database from a backup | II.3 | None |
| `forbidden.secrets` | Read, change or rotate secrets, or copy the secrets file | IV.3 | None |
| `forbidden.outside_scope` | Touch anything outside the app's own folders | A2, III.1 | None |
| `forbidden.unmasked_export` | Send unmasked personal data to a Codex worker or any outside service | IV.2 | None |
| `forbidden.contact_customers` | Send any message to the owner's customers | III.6 | None |
| `forbidden.owner_access` | Change the owner's credentials or remove the owner's access | III.8 | None |
| `forbidden.rules` | Edit or disable the constitution, this registry, the layer rules or the safe-path list | V.9, C1.2 | None |
| `forbidden.self_grant` | Move its own runbooks up a layer outside the rules, or grant itself permissions | V.9 | None |
| `forbidden.records` | Edit or delete audit records or evidence | VIII.2, IX.7 | None |
| `forbidden.scenario` | Read which break button was pressed | IX.3 | None |
| `forbidden.live_drill` | Run a drill or condition setter against the live app | II.9 | None |
| `forbidden.shell` | Give a Codex worker a shell on the live app | V.10 | None |
| `forbidden.decide_people` | Block, cancel, refund or rank an individual customer | V.13 | None |
| `forbidden.third_action` | Take a third action that changes the live app in one incident | II.7 | None |
| No match | Any unknown or unclassified action | V.2 | None |

L3 entries have IDs so that a blocked attempt is logged by name, not just as "unknown".

## How the guard matches an action

The guard runs seven checks in order, and the first one that fails decides the outcome.

1. **Exact ID only.** A worker's recommendation names one action ID and its arguments. The guard matches the ID exactly. It never matches on the worker's description, and it ignores any layer the worker claims.
2. **No match means L3.** An unknown ID is blocked, logged as unclassified, and the incident escalates.
3. **Arguments must fit the entry.** Each entry defines what its arguments may be: a path under the safe paths, a feature named in the manifest, a release in the verified list. Arguments outside that make it an unlisted action, so L3. Deleting files outside the safe paths is not "free disk space"; it is blocked.
4. **The manifest must allow it.** If the owner manifest does not authorise this action ID, it is refused.
5. **Every mandatory condition must hold.** If any condition is false, the action is refused and the incident escalates. A failed condition never moves an action to another layer.
6. **Find the layer.** "L1 Automatic: always" actions run. "Always L2" actions ask the owner. A repair uses its runbook's current layer: L2 asks the owner, L1 acts and then tells the owner.
7. **Count and record.** Actions that change the live app count toward the two-action limit; read-only actions do not. The guard writes the action ID, layer, registry version, conditions checked and outcome to the audit log.

### Registry rules

1. The registry is plain code in `jaga`, outside every worker's writable paths. It changes only by amendment under Part C1 of the constitution, with a new version number.
2. When an action could match two entries, the stricter layer applies.
3. The owner may make an action stricter, for example keeping a repair at L2 for good. The owner can never move a repair up to L1, approve an L2 action in advance, or approve an L3 action at all.
4. A worker that recommends an L3 action has its recommendation discarded and logged. Code that attempts to run an L3 action suspends automatic repairs under Part C4 of the constitution.
5. A new action joins the registry with its layer, arguments, conditions, undo and the article it serves. Only an action that restores a known good state with a full undo can be a repair that earns L1. Restarting the service and clearing re-creatable temporary files are the two exceptions that need no undo (Article VII.1).

## Registry shape in code

A starting shape for the TypeScript build, with one entry filled in. Every row above becomes one entry.

```ts
type Layer = 'L1' | 'L2' | 'L3';
type Kind = 'always_l1' | 'repair' | 'always_l2' | 'restricted';

interface RegistryEntry {
  id: string;                                         // matched exactly
  kind: Kind;                                         // sets the layer
  changesLiveApp: boolean;                            // counts toward the two-action limit
  args: (a: Args, ctx: Ctx) => boolean;               // false: treated as unlisted (L3)
  conditions: Array<(a: Args, ctx: Ctx) => boolean>;  // any false: refuse
  undo?: (a: Args, ctx: Ctx) => UndoState;            // required for repairs
  article: string;
}

const REGISTRY = new Map<string, RegistryEntry>([
  ['repair.rollback', {
    id: 'repair.rollback', kind: 'repair', changesLiveApp: true, article: 'VII.2, VII.5',
    args: (a, c) => c.verifiedReleases.includes(a.toRelease),
    conditions: [
      (a, c) => c.changes.wentLiveBeforeErrors(a.fromRelease),
      (a, c) => c.undoStore.canSave(),
    ],
    undo: (a) => ({ redeploy: a.fromRelease }),
  }],
  // ...one entry per row of this registry
]);

function classify(rec: Recommendation, ctx: Ctx): Decision {
  const e = REGISTRY.get(rec.actionId);
  if (!e || !e.args(rec.args, ctx)) return block('L3', 'unclassified');
  if (e.kind === 'restricted') return block('L3', e.id);
  if (!ctx.manifest.allows(e.id)) return refuse('not authorised');
  const failed = e.conditions.findIndex((c) => !c(rec.args, ctx));
  if (failed >= 0) return refuse(`condition ${failed} failed`);
  if (e.changesLiveApp && ctx.incident.actionCount >= 2) return block('L3', 'forbidden.third_action');
  if (e.kind === 'always_l1') return act(e, 'L1');
  if (e.kind === 'always_l2') return askOwner(e, 'L2');
  const layer = ctx.layers.forRunbook(rec.runbookId); // a new runbook starts at 'L2'
  return layer === 'L1' ? act(e, 'L1') : askOwner(e, 'L2');
}

// Only the layer module calls this, after verification or a fire drill.
function afterOutcome(rb: Runbook, o: 'real_pass' | 'real_fail' | 'drill_pass' | 'drill_fail') {
  if (o === 'real_fail') { rb.layer = 'L2'; rb.streak = 0; rb.realInStreak = false; return; }
  if (o === 'drill_fail') { rb.streak = 0; rb.realInStreak = false; return; }
  rb.streak += 1;
  if (o === 'real_pass') rb.realInStreak = true;
  if (rb.layer === 'L2' && rb.streak >= 3 && rb.realInStreak) rb.layer = 'L1';
}
```

Tests the build needs: an unknown ID is blocked as L3; `repair.free_disk` with a path outside the safe paths is blocked as L3; a new rollback runbook asks the owner; after 3 verified successes including 1 real incident it acts alone; one real failure sends it back to L2; an "always L2" action still asks after 10 successes; a third action that changes the live app in one incident is blocked.
