# Conventions — Kosku PWA

Read this before your first card. It is the short version of how the code in this repo
is written and how a change gets accepted.

## What the app is

Offline-first boarding-house billing PWA for 10 rooms. Data lives in IndexedDB on the
phone. Static files only — hosted on GitHub Pages at
`https://1stmawan.github.io/kos-management-pwa/` (repo `1stMawan/kos-management-pwa`,
branch `master`, root). One user (the owner), iPhone Safari, standalone PWA.

## No build step — do not add one

- No framework, no bundler, no TypeScript, no transpiler. Plain ES modules loaded by
  `<script type="module" src="js/app.js">`.
- No new runtime dependencies. `package.json` `devDependencies` exist only for the test
  gate (`fake-indexeddb`) and the Tailwind CSS build (`tailwindcss`, `@tailwindcss/forms`);
  `node_modules/` is gitignored and never shipped.
- All paths relative (`./js/...`, `icons/...`) so subpath hosting keeps working.
- The shell is fully self-hosted: `css/app.css` is prebuilt from `css/input.css` +
  `tailwind.config.js` with `npm run css` (commit the regenerated file), and the fonts and
  icons live in `fonts/`. `index.html` loads no third-party origin — the gate rejects a CDN
  link.

## Language

- Code, comments, identifiers, commit messages, test names: **English**.
- Anything the user reads — labels, toasts, buttons, WA reminder text, dates — **Indonesian**.
  Dates use the Indonesian month names in `js/utils.js`; money uses `formatRupiah`.

## Code style

- Small exported functions, no classes, no state outside the `state` object in `js/app.js`.
- `js/app.js` is the only DOM-bound module (it reads `document.getElementById` at import).
  Anything that should be unit-tested must live in a module that imports cleanly — see
  `js/room-model.js`, `js/utils.js`, `js/actions.js`, `js/seed.js`, `js/db.js`.
- Render code lives in `js/render.js` / `js/render-setup.js` and returns HTML strings;
  overlays live in `renderOverlay`. Do not put business rules in render code.
- iOS safe area: use the `safe-top` / `safe-bottom` classes (they already beat Tailwind's
  padding). Do not replace them with plain `pt-*` / `pb-*`.
- Toasts go through the single `showToast` helper; do not add a second toast mechanism.

## Data

The IndexedDB shape is a contract: see `docs/contract.md`. A change that adds, renames or
retypes a field needs its contract section updated in the same PR, and a `DB_VERSION` bump
when an existing on-device database needs migrating. Never break an existing export file.

## Service worker

`sw.js` precaches the shell under `const CACHE = 'kosku-cache-<n>'`. Bump that number in any
PR that adds or removes a precached file, and add new files to `PRECACHE`.

## Gate — what "tested" means here

```bash
npm install     # once per checkout: fake-indexeddb (dev only)
./test.sh       # verify: static files + served bundle + flow tests
scripts/smoke.sh  # post-deploy smoke against the live Pages site
```

- `./test.sh` last lines: `test.sh: N pass / M fail` and `flow tests: N passed`.
  Exit code 0 only when every check passes.
- Quote **both** lines in your card / PR. "29 pass" alone is an overclaim: 20 of those
  checks are file-exists and served-bundle checks, only the flow tests test behaviour.
- New behaviour needs a flow test in `tests/` (same file or a new `*.test.mjs`).
  Do not weaken or delete an existing test to make a green run; say so in the PR if you
  think a test is wrong.
- Flow-test floor: `test.sh` carries `FLOW_FLOOR` (currently `270`) and fails when the number of passing
  flow tests drops below it. Add tests -> raise the floor in the same PR. The floor on
  `master` only ever goes up; deleting a test is a visible gate failure, not a green run.
- Doc drift: `test.sh` fails when a `js/*.js` module or a `tests/*.test.mjs` file is not
  named in `docs/contract.md` — document your new module / test file there in the same PR.

## Git and review

- Creating a card from an interactive shell: `hk create` stamps `created_by` from
  `${HERMES_PROFILE:-default}` — run it as `HERMES_PROFILE=techlead hk create ...` (a
  dispatcher-spawned worker already has the variable). Otherwise `created_by=default`
  and the card comes back to Summer instead of the lead; the card has to be archived and
  recreated. `.hermes-kanban.json` sets `reviewer: techlead` as the fallback for a
  creator that resolves to no profile.
- `master` is protected by repository ruleset `protect-master-pr-only`: PR required,
  no direct push, no force push, no branch delete. Every push to `master` deploys Pages.
- One worktree per card (`workspace: worktree:/home/mawan/kos-management-pwa`): never
  work in a shared checkout while another worker is in it.
- Branch off `origin/master`, one branch per card; PR into `master`; the lead merges
  (`gh pr merge --squash`). Do not merge your own PR.
- PR body, **first line**: `cycle: t_xxxx` (the card id). Then what changed and the two
  gate lines pasted verbatim.
- Do not edit `docs/CONVENTIONS.md` or `docs/contract.md` unless the card says so.

## When a card blocks while holding an open PR

- `unblock` does **not** re-wake a worker whose card carries an open PR URL in a recent
  comment (`respawn_guarded: active_pr`, 24 h window). Commenting does not lift it either.
- `request-changes` from the reviewer does: `changes_requested` is a handoff event and wakes
  the worker on the same branch/PR. `assigned` (reassign) and `review_reopened` also lift it.
- Lead takeover is fine when the fix is <= 1 file and the answer is already known: edit in
  the worker's worktree, push to the same branch, record it in a card comment.
- Never open a second card or a second PR for the same fix.

## Done means

- gate green with both lines quoted, **PR merged by the lead inside the review run**, and the
  card updated with the PR number, the merge commit and the gate output.
- `done` is not `shipped`: the review run merges (`gh pr merge --squash`) **before**
  completing the card. If the merge is rejected (conflict, ruleset, red CI), the review run
  blocks the card with the exact error — it never completes a card whose diff is not on
  `master`. Anyone who reads a `done` card must be able to see the merge commit on `master`.
