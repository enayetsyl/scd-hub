# AGENTS.md — School Management Software

Cross-tool agent context. Every agent (Claude Code, Codex/GPT, Gemini, Cursor, Copilot)
reads this file first. `CLAUDE.md` imports it. Keep this file **lean** — it loads on every
request. Detail lives in `/docs` and `/skills`; this is the map and the hard rules.

## What this is
A standalone school management app (MERN / Expo: iOS + Android + Web from one codebase).
It is the **publisher + system of record + delivery + tracking** layer for curriculum content
authored elsewhere. It is **NOT** curriculum governance — do not fold curriculum-Project rules,
policy, or decisions into this repo.

## Start here (before any non-trivial work)
1. Read `STATUS.md` — current state, what's in flight, what's blocked.
2. Read `DECISIONS.md` — settled decisions (append-only ADR log). Do not re-open one without flagging.
3. **Read the live file before editing it.** Never trust a remembered version, a path from an old
   message, or a summary. Open the file, then edit.
4. For a known procedure (new/changed feature, contract sync, pre-commit), load the matching skill
   under `/skills` (see Map).

## Branch workflow & deploy (LIVE — DEP-1..6 done, 2026-06-14)
The app is deployed. `main` = production (→ the prod domain); `dev` = the **default + integration
branch** (→ a basic-auth'd dev site). GitHub Actions runs the CI gate on every push, then
auto-deploys (`.github/workflows`, `scripts/deploy.sh`). So:
- **Feature/fix work branches from `dev` and merges into `dev`** (normal PR — base defaults to `dev`).
  A green push to `dev` auto-deploys the dev site; test there. **Do NOT raise feature PRs against
  `main`** (that was the pre-deploy habit).
- **Promote to production with a deliberate PR `dev → main`.** Merging `main` auto-deploys prod
  (CI-gated). `main` and `dev` are protected (no force-push/delete). Rollback = revert the merge on
  `main` and push.
- **Hotfix lane (D-#1651)** — only for a small, urgent prod fix (a bug users hit now, a one-screen
  change): branch `hotfix/<slug>` **from `main`**, PR **to `main`**, green CI, merge → prod deploys.
  `sync-dev.yml` then merges `main` back into `dev` automatically (and redeploys dev); if that merge
  conflicts, changes `.github/workflows/*`, or is a rollback (`Revert "…"`) the job stops — merge by hand via a
  PR to `dev` (a rollback stays on `main` only; fix the feature on `dev`). Everything else stays dev-first.
- **CI is fast and runs once per tree (D-#1651):** the gate runs checks, 4 jest shards and the app build
  in parallel and records each green tree (`ci-pass-<tree>` artifact); a deploy whose code is
  byte-identical to a green PR skips the gate. `deploy.sh` skips `npm install` / the web export when
  nothing they depend on changed since the last good one (`FORCE_FULL=1` forces both). Deploys run one at a
  time per environment and deploy the exact commit CI gated (`deploy.sh <env> <sha>`).
- **Pure docs/planning** (STATUS / DECISIONS / CHANGELOG / `/docs`, no code) may still go **straight
  to `main`** — they're path-ignored so they never redeploy; `sync-dev.yml` brings them into `dev`.

## Hard rules (non-negotiable)
- **Executed verification is the only gate.** "Done" means a validator/test printed green output in
  this session. An agent's claim that it followed the steps is never the gate. If you can't run the
  check, say so — don't assert success.
- **Patch, don't regenerate.** For existing files, make surgical edits. Full regeneration is only for
  a structural rebuild, and only when asked.
- **Append-only logs.** `DECISIONS.md` and `CHANGELOG.md` are never rewritten — append rows. Out-of-
  order numbering is fine.
- **Two-place contract sync.** A mirrored enum or the import-envelope schema never changes alone:
  edit the schema **and** `/shared/vocab.ts` **and** the harness, then run the verifiers. See
  `/shared/AGENTS.md` and `/skills/contract-sync`.
- **Versioning lives in git**, via tags + `CHANGELOG.md`. Do **not** put version numbers in filenames
  and do not rename files to bump a version.
- **Never commit secrets.** Atlas URIs, tokens, keys → `.env` (gitignored) / secret manager. Context
  files and `/docs` are committed and read by every agent; nothing sensitive goes in them.
- **PII firewall is structural (ADR-005).** The corpus/analytics plane has no path to identity
  (students/guardians/users). Never add an analytics/export permission or resolver that can join back
  to identity. The fail-closed firewall test must keep passing.
- **Language:** English for code, schemas, docs, decisions. Bangla for student-/teacher-facing content,
  with English codes on trackers/forms (see `/docs/glossary.md`).
- **One change at a time.** Don't blend unrelated edits into one batch/commit; each meaningful change
  gets its own `CHANGELOG.md` line.
- **Help guides move with the feature (D-#973).** A new feature, or a change to an existing screen
  or flow, adds or updates its in-app help guide (`server/assets/help/guides/`, docs/prd-help-centre.md) in
  the **same PR**. A guide that describes an old screen is a bug. See `/skills/feature-lifecycle` step 5a.
- **Lists that grow are paged from the start (D-#761).** Any list that accumulates over time
  (history, records, results, comments, requests, logs) ships with paging in its first version.
  Use a `<name>Page` query returning `{ rows, total, page, pageSize }` (`server/src/lib/paging.ts`,
  `server/src/pageRef.ts`) and `<Pager>` / `usePagedRows` on the screen. Never return an unbounded
  `.find()`, and never cap silently with `.limit(N)`. Keep old queries working (phones run an older
  bundle until their next cold start). See `docs/pagination.md`.
- **Errors must be readable (D-#1657).** Read GraphQL data null-safe (`data?.x?.y`; a jest scan fails the build
  otherwise). Never hand-strip `__typename`; the client exchange does it. A server service checks every id
  argument with `isValidObjectId` and treats "" as not given. Role and screen tags on error reports are
  automatic, so a new screen needs no extra wiring.
- **Every feature registers all its actions in the permission catalogue (D-#799).** A new feature, or a
  new action in an existing one, adds a `feature:action` entry for **every** thing a person can do in
  it (view, declare, check, return, approve, publish…), with default roles (TEACHER/OFFICE; the
  Principal holds all) and BN/EN labels, to `FEATURE_CATALOGUE` in `/shared/permissionCatalogue.ts` AND
  `docs/permission-catalogue/`. Every resolver, REST route and app button names its action; never
  decide capability with a role check (`isAdminStaff`, `role === …`). It then appears in the Access
  control role editor with no editor change. CI enforces it (`permissionCatalogueGates.test.ts` +
  verifier §C.PM). See `docs/prd-permission-matrix.md` §9.

## Commands
> Fill the app/server rows when those packages are scaffolded; the two verifiers below are live now.

| Purpose | Command |
|---|---|
| Shared vocab/RBAC verifier | `npx tsx skills/_tools/verify_shared_vocab.mjs docs/import-contract.schema.json` |
| Mastery LO-code import conformance | `node skills/_tools/verify_descriptive_carriers.mjs server/import/cases/lo-codes` — same pass_/fail_ convention; run after any edit to `topic_tag`/`lo_codes` in the payload or envelope schema |
| 2027 subjects / Class 6 import conformance | `node skills/_tools/verify_descriptive_carriers.mjs server/import/cases/subjects-2027` — run after any edit to `subject` / `class_level` / id patterns / `ref19_topic_id` (D-#1310–#1313) |
| Phone overflow scan | `node skills/_tools/scan_phone_overflow.cjs app/src node_modules/typescript [--json] [--strict]` — lists non-wrapping rows whose dynamic text can run off a 360 dp phone; run after adding/changing a screen |
| Objective-tree structural verifier | `node skills/_tools/verify_objective_tree.mjs <tree.json> <domains.json> [--inventory <inv.json>]` — e.g. `docs/mastery/objective-tree/C1_MATH.tree.json docs/mastery/objective-tree/domains/MATH.json`; needs `npm run build --workspace=shared` first. Same `checkTreeInvariants` (shared/objectiveTree.ts) the app import runs; green before a tree file is offered for upload |
| Mastery catalogue check (md → import JSON) | `npx tsx skills/_tools/mastery_catalogue_to_json.mjs --check docs/mastery/lo-catalogue` (one file: `… <file.md> --out <file.json>`) — validates with the server's own import rules |
| Descriptive answer-carrier conformance | `node skills/_tools/verify_descriptive_carriers.mjs` — runs the harness over `server/import/cases/descriptive/` (`pass_*` must import, `fail_*` must be rejected). Run after any edit to the question payload schema. |
| Import-envelope conformance | `python server/import/validate_import.py <envelope.json> --envelope-schema docs/import-contract.schema.json [--plan-schema <plan-schema.json>]` |
| Auto-wrap a plan → envelope | `python server/import/build_envelope.py --json <plan.json> --md <plan.md> --envelope-schema docs/import-contract.schema.json --out <envelope.json>` (then run the conformance check above) |
| Help-guide check | `node skills/_tools/verify_help_guides.mjs [--list-missing]` — every guide in `server/assets/help/` is well-formed, names real catalogue permissions, has its screenshots; reports actions with no guide yet (needs the shared build). |
| Mutation check (do the tests catch mistakes?) | `node skills/_tools/mutation_check.mjs` — changed server/shared lines vs `origin/dev`; advises only. When and how: `/skills/mutation-check` |
| Typecheck (server) | `npm run typecheck --workspace=server` |
| Typecheck (shared) | `npm run typecheck --workspace=shared` |
| Build shared | `npm run build --workspace=shared` (required before server typecheck if dist/ is stale) |
| Tests (server) | `npm run test --workspace=server` — Jest + Supertest; 31 tests |
| Dev server | `npm run dev:server` (tsx watch) |
| Lint | _TBD_ |

## Repo map ("before doing Y, read X")
```
/AGENTS.md            ← this file (hard rules + map)
/CLAUDE.md            ← thin shim: imports AGENTS.md
/STATUS.md            ← live cursor (small; updated at session end)
/CHANGELOG.md         ← what shipped (append-only; one line per change + commit hash)
/DECISIONS.md         ← why (append-only ADR log)
/docs/
  requirements.md     ← what/why (the REQ)
  prd.md              ← first-priority slice: per-role journeys + acceptance criteria (feeds e2e)
  prd-hr.md           ← HR/staff-lifecycle module: per-role journeys + acceptance criteria (D-#22–#29)
  hr-design.md        ← HR module design handoff (LOCKED source for prd-hr.md)
  prd-tracker-homework.md      ← Homework Tracker build contract: slices HW-T1..T4 + §12 acceptance (D-#33–#35)
  tracker-homework-handoff.md  ← Project-06 Homework-Tracker PRD v1.1 (LOCKED source for prd-tracker-homework.md)
  project06-deviation-quran.md ← consult-via-human note: Quran excluded from the HW tracker (D-#36 vs handoff §6.3)
  prd-plan-review.md  ← Plan review/approval loop: assign→review→re-import→sign-off, slices PR-1..3 (D-#38–#40)
  prd-routine.md      ← Routine/Timetable module build contract: rooms+period-defs+slots+conflict-engine, slices R-1..3 (D-#46/#47)
  prd-guardian-help.md ← Guardian help: question hints, per-question homework marks, honesty flag, missed-lesson home guide, slices GH-1..4 (D-#1520–#1524)
  prd-class-teacher.md ← Class-teacher → section daily-coordinator gate (attendance/leave/report-card/comms), slice CT-1 now (D-#45)
  prd-exam-paper-bank.md ← Mohammadpur reference papers + Sylhet draft papers reviewed item by item (D-#1030–#1034)
  exam-paper-generation-brief.md ← how the draft papers (server/assets/exam-papers/) are generated + validated
  prd-daily-report.md ← Daily school report: 18:00 saved day, 12 parts, notification, history, sharing w/ end date, exact jumps (D-#1050–#1055)
  prd-staff-mistakes.md ← Staff mistake record: reason per caught mistake → review → per-person record, slices MR-1..8 (D-#936–#943+)
  prd-class-books.md  ← Class books: guardians read the classroom books page by page, view only (PDF → page images) (D-#870)
  prd-lesson-progress.md ← Lesson-plan progress: session marked on the class note → শাখা tracker, Office overview, student presence + mastery link, LP-1..3 (D-#820–#826)
  prd-academic-loop-2027.md ← 2027 loop: HW/AS per-question marks as mastery papers, one HW+AS+CT use history, assignment suggestion engine, term targets, outside-help flag, loop health, dev test data; AL-0..13 (D-#1667–#1678)
  prd-worksheets.md   ← Nursery/KG worksheet generator: engine, plan, book picture bank, print + answer key (D-#744–#747)
  prd-ct-scripts.md   ← Class-test scripts: teacher hand-in → office receive → scan/tag per student → guardian view → return, slices CS-1..3 (D-#715–#719)
  prd-student-progress.md ← Office/Principal progress board (student × subject) + two-part improvement actions ticked daily by teacher/guardian, leave hand-over, 11:00 check, SP-1..4 (D-#734–#738)
  prd-mastery.md      ← learning-outcome mastery tracker (add-on): LO catalogue → exceptions-only per-question entry → diagnosis → teacher-laid-out tailored assignment → 50% trigger extra class + re-test → guardian, M-0..M-6 (D-#775–#785); draft catalogues in docs/mastery/lo-catalogue/
  prd-objective-tree.md ← mastery catalogue v2: Claude-drafted domain → objective → sub-objective tree, in-app review (Mahzabin) + lock, OT-0..OT-6 (D-#921–#928); content in docs/mastery/objective-tree/
  prd-help-centre.md  ← in-app help: permission-filtered Bangla per-task guides with numbered-box screenshots, HC-1..HC-5 (D-#968–#972)
  help-guides-app-findings.md ← what the whole-app guide walk saw wrong in the app (fix it and update its guide together)
  prd-permission-matrix.md ← every feature × every action as `feature:action`, editable per role (Teacher/Office) + per person; reach (view_all/edit_all), legacy expansion, the new-feature rule (D-#790–#801)
  permission-catalogue/    ← THE registry: every feature + action + defaults (README), per-area resolver/route/app-gate checklists, legacy-expansion, findings
  prd-distribution.md ← giving out books and supplies: yearly plan, office hand-over, teacher records per child, corrections, returns, section account (D-#1755)
  prd-meeting-comments.md ← parents'-meeting comment chain (subject → class teacher → Principal/Office, Strengths + Concerns) + meeting-day brief & print, MC-1..4 (D-#752–#756)
  prd-work-board.md   ← Work board: manual tasks beside auto cards projected from routine/homework/class-test/review/print/leave, load grid, templates; slices WB-1..WB-3 built (D-#701)
  scholarship-eng-paper-structure.md ← OWNER-APPROVED C5 English paper shape: 14 items → 24 topic rows + marks.
                        Read before generating an English scholarship question or touching the ENG seed (D-#670/#672)
  scholarship-ban-paper-structure.md ← OWNER-APPROVED C5 বাংলা paper shape: 15 items → 21 topic rows + marks.
                        Same ruling as the English table; read before touching the BAN seed (D-#677)
  scholarship-eng-writing-prompts.md ← the owner's bank of letter/application/email/composition prompts for
                        Q13–Q14, AND the ledger of which are used. Take the next unused one and tick it in
                        the same commit as the paper; never repeat one (D-#676)
  architecture.md     ← how (modules, data planes, the ADRs)
  glossary.md         ← canonical terminology (read before naming anything)
  pagination.md       ← the paging standard for any list that grows (D-#761) — read before building a list screen
  import-contract.md  ← the envelope contract narrative
  import-workflow.md  ← how content is authored (Claude Desktop) and imported into the app
  roadmap.md          ← deferred pipeline / backlog (build-later work; not the live cursor)
  db-on-vm-plan.md    ← prod MongoDB Atlas → VM move (DONE 2026-10-23, D-#817–#819, #832): phases + results
  runbook-vm-rebuild.md ← rebuild the VM from the break-glass kit + Drive backups (drilled; scripts/vm-drill.sh)
  import-contract.schema.json  ← the wire-contract JSON Schema (a source of truth)
  adr/                ← long-form ADRs if/when they outgrow DECISIONS.md
  issues/             ← testing-bug backlog: BACKLOG.md (BUG-NNN sections) + README SOP + assets/ screenshots
/shared/              ← cross-cutting source of truth; see /shared/AGENTS.md
  vocab.ts            ← controlled-vocab enums + role→permission map (mirrors the schema)
  index.ts            ← re-exports vocab.ts; built to dist/ for server type resolution
/server/              ← Node/Express + GraphQL Yoga + Pothos + Envelop (Slice 0+)
  src/
    index.ts          ← Express + Yoga entry; /healthz /readyz
    db.ts             ← MongoDB Atlas connection
    schema.ts         ← Pothos builder (RBAC auth-scopes via @pothos/plugin-scope-auth)
    context.ts        ← request context (JWT → AuthPayload)
    modules/
      foundation/     ← auth, roles, org, student roster, guardian, scope grants
        models/       ← User Guardian Student GuardianLink Class Section Subject AcademicYear ScopeGrant
        services/     ← AuthService ScopeGrantService
        resolvers/    ← auth users classes students guardians scopeGrants
      platform/       ← audit log (append-only, ADR-008)
      corpus/         ← analytics plane (NO identity imports — firewall boundary, ADR-005)
    middleware/authz.ts ← assertCanRead / assertCanWrite (RBAC + proxy window + expiry stamp)
    __tests__/        ← firewall.test auth.test scopeGrant.test (31 tests)
/app/                 ← Expo RN (iOS/Android/Web) — Slice 0 skeleton, boots on web
  App.tsx             ← entry point
  src/graphql/client.ts ← urql client
/skills/              ← repeatable SOPs, loaded on demand:
  feature-lifecycle/  ← add or change a feature, end to end
  contract-sync/      ← the two-place enum/schema sync procedure
  verify-before-commit/ ← the executed-verification gate
  mutation-check/     ← after green tests on fees/marks/permissions/dates: what would the tests NOT catch
  log-issue/          ← capture a pasted testing bug into docs/issues/BACKLOG.md
  section-split/      ← split a combined section into বালক/বালিকা: phases, plan file, checklist (+ _tools/section_split_by_gender.cjs)
```

## Session-end ritual
1. Update `STATUS.md` (what changed, what's next, what's blocked).
2. Append a `CHANGELOG.md` line (+ a `DECISIONS.md` row if a real decision was made).
3. Run the relevant verifier/tests — green before commit.
4. Commit with a clear message; tag if it's a version milestone.

## Parallel sessions (worktrees)
Multiple agent sessions may run concurrently, each in its own git worktree under
`.claude/worktrees/<name>/`. Rules for any session running in a worktree:
1. **Fresh-worktree setup (run before anything else):** `npm install`, then
   `npm run build --workspace=shared`. A new worktree has no `node_modules/` or `dist/`.
   `.env` is copied in automatically via `.worktreeinclude`.
2. **One feature per session.** Commit to this worktree's own branch; one PR per feature.
3. **The database is NOT isolated.** All worktrees share the live Atlas DB (real roster of
   91 students). Never run `server/scripts/seed.ts` against it (it `deleteMany`s Students),
   and don't run migrations or bulk writes from two sessions at the same time.
4. **Ports are shared.** Only one `npm run dev:server` per port — set a different `PORT`
   in this worktree's `.env` if another session's server is running. Jest tests are safe
   to run in parallel sessions.
5. **Contract files are serialized.** Do not edit `/shared/vocab.ts` or
   `docs/import-contract.schema.json` if another in-flight branch also changes them —
   land one PR first, rebase the other.
6. **Append-only log conflicts are expected.** When `CHANGELOG.md` / `DECISIONS.md` /
   `STATUS.md` conflict at merge, keep both sides' rows (out-of-order numbering is fine).

## Scope boundary
This repo is the software. Curriculum authoring, policy, and the REF library live in the curriculum
Projects and are **out of scope here**. Cross-Project alignment (e.g. Project 04 question payload) is
coordination, not governance to import.
