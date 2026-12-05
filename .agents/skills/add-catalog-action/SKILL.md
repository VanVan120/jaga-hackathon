---
name: add-catalog-action
description: Use when asked to add or change an action that Jaga's guard can take, under jaga/src/core/actions. Makes sure every action has a precheck, a verification, an undo or a stated reason for none, and a trust ceiling.
---

# Add a catalog action

1. Add the action name and its parameters to `shared/src/contracts.ts`.
2. Implement four parts in `jaga/src/core/actions`:
   - **precheck:** refuse when the action cannot work or is not safe now.
   - **execute:** one platform write, called through the guard only.
   - **verify:** all journeys pass for the hold time in the contract.
   - **undo:** restore what was there before. If no undo is needed, write the reason in the code.
3. State the risk class, and the highest trust level the action may reach. Anything that deploys code or changes the database structure is capped at `ask`.
4. Add the plain-words name and the safety sentence in English, Malay and Chinese to the copy file. The owner never sees the code name.
5. Add tests: refused when the precheck fails, undone when verification fails, refused when it is not in the catalog, and one line in the audit log for each step.
6. Never touch customer data. Never act outside the app's own folders.
