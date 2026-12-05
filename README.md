# Baiki

When checkout stops working, a shop owner can lose orders before anyone has time to look at the problem. Baiki is an on-call engineer for a shop whose owner may have no developer available. It detects failures, explains what it found in plain language, and asks before trying a new repair. It checks that customers can shop again before reporting success.

## Run locally

Use Node.js 22.13.0 or later and npm. For new incidents, have the Codex CLI available as `codex` on your PATH and signed in, with internet access and access to the configured model.

Start the demo from the repository root.

```sh
npm install
npm run dev
```

| Where | Address |
| --- | --- |
| Developer dashboard | [http://127.0.0.1:5173/](http://127.0.0.1:5173/) |
| Owner page, for the shop owner | [http://127.0.0.1:5173/owner.html](http://127.0.0.1:5173/owner.html) |
| Intro page | [http://127.0.0.1:5173/intro.html](http://127.0.0.1:5173/intro.html) |
| Live demo shop | [http://127.0.0.1:4000/](http://127.0.0.1:4000/) |
| Break panel | Open **Break it** on the dashboard or send `POST http://127.0.0.1:4500/chaos/bad-config` directly. |

A static preview of the intro page and the owner page is deployed with GitHub Pages: [https://vanvan120.github.io/jaga-hackathon/](https://vanvan120.github.io/jaga-hackathon/). It shows the design with sample data only. The engine, the demo shop and the Codex investigator run locally, as described above.

## Demo

1. Open the dashboard, choose **Reset demo**, and confirm. Open the shop to see what customers see.
2. In **Break it**, choose **Bad configuration**. The dashboard shows a red **Bug found** banner with what customers cannot do, what Codex finds and the proposed fix. Open the owner page in a second tab.
3. When Baiki proposes restoring the shop's settings, the request appears on the owner page. Choose **Approve** there. The banner turns green when the repair is verified. Watch the verification and check that the shop works again.
4. Open **Trust ladder** and watch **Fire drills**. After the repair is verified, Baiki starts two staging drills automatically. When both pass, the runbook moves to **Automatic**.
5. Choose **Bad configuration** again. Baiki uses the runbook to repair and verify the shop without asking for approval. Open **Audit log** to compare the two repairs.

## Measured today on the merged build

- The first repair took 18 s with owner approval.
- The two staging drills took 10 s each.
- The repeat repair took 2 s without human approval.
- The test suite ran 346 tests.

## How it works

- **The shop and World.** The demo has a live shop, a staging copy, and a mock payment provider. The break panel causes real failures in the local demo. Baiki watches menu, cart, and checkout and investigates using the symptoms it sees.
- **Jaga and the guard.** Jaga is Baiki's engine. An unfamiliar incident goes to a headless, read-only `codex exec` investigator for a recommendation. The guard checks the recommendation against a closed list of repairs before changing the shop. It can restore a previous version or settings, restart the shop, clear safe temporary files and rotated logs, or switch pay at pickup on or off. When no safe repair is available, Baiki escalates to a person.
- **Runbooks and the trust ladder.** Baiki installs runbooks from verified repairs as Codex skills in the operations folder outside the repository. A matching runbook can guide the guard without another model call. New live repairs start at **Ask permission**. Repeated verified successes can earn **Automatic**, and a failed live repair or owner undo lowers trust. At **Shadow**, the guard records the proposal and leaves the shop alone.
- **Dashboard and audit.** The dashboard shows the timeline, repair history and trust levels. The owner page shows Baiki's messages and approval requests in English, Malay and Chinese. Guard audit records carry the action's layer and registry version. The hash-chained audit log and its verifier can detect edits to earlier chained records.

## Tests and limits

Run `npm test` from the repository root. The investigator tests use recorded Codex replies.

This is a local demo with synthetic customer data and simulated payments. The audit verifier checks predecessor links when called. Dashboard warnings and automatic suspension on a broken chain are planned. The [Baiki Constitution](docs/constitution.md) lists the controls and their test coverage.

## How we built it

The lead scoped each change, a builder wrote the tests and implementation, and a separate checker verified the result. The [Codex log](docs/codex-log.md) records the work and the issues the checkers caught.

Codex wrote the product on the day: the engine, the demo shop, the dashboard and the tests. A second AI assistant, Claude Code, helped us plan, write prompts for Codex and run checks. In the last hour it also wrote the bug banner and the change view on the developer dashboard, the script that links the owner page to the engine (`dashboard/public/owner-live.js`), and the intro page (`dashboard/public/intro.html`). The owner page (`dashboard/public/owner.html`) is our own design prototype, also made on the day.
