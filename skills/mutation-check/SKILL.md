---
name: mutation-check
description: Check that the tests really catch mistakes in changed server/shared code (mutation testing). Use after a change's tests are green, when it touches fees, marks, permissions, attendance or dates.
---
# Mutation check

It changes one small thing at a time in a **copy** of the code (`>` to `>=`, a condition to `true`),
runs the nearest tests, and lists every change that **no test noticed**. It advises only: it always
exits 0 and blocks nothing.

## When
After the tests of a change are green, for changes in fees, marks, permissions, attendance or dates.
Only server and shared source; never tests, models, migrations, generated code or screens.

## Run
```
npm ci --prefix skills/_tools/mutation                     # once per worktree (own folder, not the app's)
npm run build --workspace=shared
node skills/_tools/mutation_check.mjs                      # changed lines against origin/dev
node skills/_tools/mutation_check.mjs server/src/…/A.ts:40-90   # or named lines
node skills/_tools/mutation_check.mjs server/src/…/A.ts --all-lines
```
Defaults: 8 nearest test files, 80 changes, 10 minutes, one at a time at `nice 10`; it does not run
or stops with less than 6 GB available. `--help` lists the options. Expect 6 s per change for pure arithmetic and 15–20 s for code that needs the test database,
so the default 10 minutes covers about 30–100 changes.

## Read it
`file:line  `was` → `now`  [kind]` — money, marks, permissions and dates first.
- **Read the `left out` and `STOPPED` lines.** Those changes were not tried; a short list is not a pass.
- Only the nearest tests run. If a test elsewhere covers the line, add it with `--tests <file>`.
- `no test runs this line` = no chosen test reaches it.
- A changed message text (`[StringLiteral]`) usually matters less than a changed rule.
- "The run failed" = no result at all. The usual cause is a test that is already red.

## What to do with each line
1. **A real gap** (a user would see a wrong amount, mark, date or access): add a test that states the
   **rule** with an example, e.g. "no money is taken after the fee stops". Run the check again.
2. **No difference** (the change gives the same result, or cannot happen): write one line why in the
   PR or report. Do not test it.
3. **It shows a bug**: report it. Do not quietly bend a test to the wrong behaviour.

Never write a test that only repeats the code (mirrors its expression, or asserts a message or a mock
call just to remove a line from this list).

## The tool's own tests
`cd skills/_tools/mutation && node --test` (needs no install).

## Versions
Stryker **9.6.1**: 10.x needs Node 22; this repo and CI run Node 20. Move up when Node does.
