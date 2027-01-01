# Working on Skimra

Skimra is a small programming language for apps with data, lists and forms. A Rust compiler turns a `.skim` file into JavaScript, which a Node server runs. Read [STATUS.md](STATUS.md) for what is done and what is next.

| To do this | Read |
|---|---|
| Write or change an app | [skills/skimra/SKILL.md](skills/skimra/SKILL.md), the whole language |
| Run, publish, back up | [README.md](README.md), with the known limitations |
| Write the steps that prove an app | [apps/README.md](apps/README.md) |
| Change the language itself | This file |
| Settle what a program means | Read [docs/language.md](docs/language.md) and update it and its checked examples when syntax, meaning or diagnostics change. |

## Rules

- Talk with the owner in Swedish. Everything in the repo is in English, except texts that people see in a Swedish app.
- Work on a branch named `aquilora/<type>/<short-description>`.
- Before 1.0 the language may change freely, so do not hold back a better design to keep old source valid. Only the owner decides when it is 1.0.
- No packages, in Rust or Node. That is what keeps the code small enough to review, so ask before adding one.
- Never write `public`, a wider purpose or a weaker test to get something accepted.
- Never read or commit `*.key`, `*.db`, `*.spaces/` or `backups/`. They can hold real data. Use temporary folders for trials.
- The language and `runtime/` know nothing about football. What an app needs to say belongs in its `.skim` file.

## Check your work

```
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo build --release
node tests/all.mjs
```

`node tests/all.mjs` runs every server and browser suite side by side, and then the measurement of speed and the search for leaks, each alone. The browser suites need Chrome or Edge, or `BROWSER_PATH`. `node tests/all.mjs spaces day` runs some of them. After a change in `src/check/`, also try a few thousand programs with `node tests/leaks.mjs 1500 <number>`, with a new number each time. A hole that it finds is printed with the program and the steps. GitHub runs the quick suites for every pull request ([tests.yml](.github/workflows/tests.yml)), and everything on Linux and Windows with `gh workflow run tests.yml`. `tests/model.rs` compares the check with the one in the proof: read [proof/README.md](proof/README.md) before you change how protected values are followed. `node tests/promises.mjs` shows which promises in [docs/niche.md](docs/niche.md) are kept. With `SHOTS=<folder>` the browser suites also save screenshots: look at them after changing a page.

## Where things are

A file goes through these in order. `src/lib.rs` shows the whole chain.

| Part | Does |
|---|---|
| `src/lexer.rs`, `src/parser.rs`, `src/ast.rs` | Text to syntax tree |
| `src/detect.rs` | Decides which fields are protected: everything that is typed in, unless it says `public` |
| `src/check/` | Types, purposes and where protected values go. Start with the comment in `mod.rs`. `flow.rs` has the protection itself, `owners.rs` whose record it is, and `receipts.rs` what people without an account may do later ([why](docs/ownership.md)) |
| `src/slop.rs`, `src/check/unused.rs` | Stops code that is not needed |
| `src/ir.rs` | The checked form. Everything after this trusts it |
| `src/rights.rs`, `src/report.rs` | Who can do what with which records, read from the checked form, and what a change does to it in plain words, in English and Swedish. A new node or statement must be told there |
| `src/less.rs` | Shows that a new version gives nobody more, part by part and row by row, and asks for a look at the code where it cannot. Only then may a report be empty or say only LESS. A new node or statement must be read there too, and `at` must count as `Screen::lines` does |
| `src/words.rs` | Names and conditions in plain words, in English and Swedish. It reads the conditions that `rights.rs` writes, and shows as code what it has no words for. Never let a sentence say less than the condition: `tests/words.rs`. LESS needs no approval, so it may only be said when it is certain, and a change without a line is worse than a clumsy one: `tests/changes.rs` |
| `src/codegen.rs` | JavaScript, and SQL for the filters where SQLite gives the same answer |
| `src/format.rs`, `src/lsp.rs` | `skimra fmt`, and answers to an editor. `format.rs` reads words, not syntax, so check its lists of words when the language gets new ones |
| `src/dev.rs`, `src/main.rs` | The commands. `dev.rs` holds the runtime files and restarts the server |

| Runtime file | Does |
|---|---|
| `server.mjs` | The database, migrations, drawing screens, live updates, HTTP and limits |
| `site.mjs` | The files of a page that somebody else has built, and what that page may do in the browser |
| `spaces.mjs`, `accounts.mjs` | Who is let in: codes for an app with `space`, passwords for the others |
| `owners.mjs` | Whose record it is, once more: what is read and changed is tested without trusting the compiler |
| `receipts.mjs` | Receipt codes: which record one leads to, and what may be seen and changed with it |
| `steps.mjs`, `line.mjs` | Which steps a Choice may take and their history, and who has a place. Whatever changes a record must keep both: see `nextTurn` in `server.mjs` |
| `secret.mjs` | Encryption of protected values |
| `backup.mjs`, `users.mjs`, `redact.mjs` | Copies, the user commands with the log of permissions that `accounts.mjs` keeps, and personal data in logs |
| `trial.mjs`, `trial-command.mjs`, `trial-clock.mjs` | `skimra test`: the steps, the command, and what moves the clock of the app it runs. They are not among the files of an app, and a clock must never be movable anywhere else |
| `client.js` | The page. The server sends the screens as JSON over SSE, `kinds` draws each type of element, and `parts` decides what belongs under which heading |
| `words.js` | Skimra's own texts, in English and Swedish |
| `style.css`, `aquilora.css` | Looks for all apps, and for `theme { design aquilora }` |

An `api` is a screen with a mark, in `ast.rs` and `ir.rs`, and `Named` wraps the elements in it. So every rule for a screen holds for it. `src/check/apis.rs` has only what is its own: names and values. `src/api.rs` describes it for whoever writes the page, and [docs/api.md](docs/api.md) is the agreement.

`src/api.rs` and `src/typescript.rs` write `skimra api`. After a change there, write `examples/angular/src/app/courses.api.ts` again, or `tests/client.test.mjs` fails. The page in `examples/react` uses the same file. The suites `typescript` and `angular` need `npm install` and `npm run build` in `examples/angular`, and `react` needs them in `examples/react`. They say that they were skipped otherwise. `tests/courses.mjs` has the steps that both pages take.

`src/contract.rs` writes `skimra contract`, and `src/wasm.rs` lets the page in `try/` use the compiler. That page needs `rustup target add wasm32-unknown-unknown`. `install/` packs and installs a build.

Errors have codes: `E` for mistakes, `P` for protected data, `S` for code that is not needed, `R` when the app runs.

## Adding something to a screen

`open` is a small example: search for `Open` in `src`, and for `open` in `runtime/client.js` and `tests/language.rs`. A new element needs:

1. `ast.rs` and `parser.rs`, also the list of words in the "expected" message.
2. `check/elements.rs`. Read values through `self.shown` or `self.expr`, or protected data gets past the check.
3. `ir.rs`, and three places in `codegen.rs`: the output, `collect_node_fields` (which columns are read) and `collect_indexes`.
4. `slop.rs`. If it can hold a form or ask for a value, also `collects` in `check/declarations.rs` and `detect.rs`.
5. `ui` in `server.mjs`, `kinds` in `client.js` and `style.css`. If it may stand right under the title, also `intro` in `parts`. `.quiet` is the class for text that matters less. `aquilora.css` only when that design needs something of its own.
6. Decide what it is in an `api`: `not_in_api` in `parser.rs` stops it with a hint, or `entry` there and `given` in `server.mjs` let it in.
7. Tests in `tests/language.rs` for what is accepted and what is stopped, a browser test for how it looks, also first in a row, an app in `apps/` that uses it, and a line in `SKILL.md`.

## Traps

- The runtime files are built into the program. Run `cargo build --release` after every change in `runtime/`, or you test the old ones. A new file must be added in `src/dev.rs`, and if the page loads it, also to the assets in `server.mjs`.
- One drawing is shared by everybody with the same space, role and address, until something in it depends on the person. Whatever new reads who is logged in must set `current.personal`, or one person gets what was drawn for another. `tests/owners.test.mjs` has the test.
- Windows cannot replace `skimra.exe` while an app runs. Stop your own app first, or work in another `git worktree`. Never stop one you did not start.
- With a test app that does not compile, `page` in `tests/server.mjs` waits forever and the browser tests only say that something never happened. Run `skimra check` on it first.
- `apps/work-day.skim` is used by `apps/work-day.json`, `tests/work-day.e2e.mjs`, `tests/clock.test.mjs`, `tests/door.test.mjs` and `tests/random.mjs`. Changed labels and fields break them.
- The tests in one browser file share a database. Give your records names that no other test uses.
- Class names are shared by the whole page. `.open` belongs to the menu.
- The browser tests do not run Safari. On iPhone it sizes date, time and choice fields in its own way.
- Browser tests that are repeated many times within minutes can use up the ports in Windows.

## Decisions, and why

- **A compiler to JavaScript.** Browsers and Node already run it well, so the work goes into the checks.
- **The rules are errors, not warnings.** A warning can be scrolled past, by people and by AI.
- **Everything typed in is protected until someone writes `public`.** A list of sensitive names would always miss some.
- **The language knows no law.** `purpose` has a reason and a basis in free text, so it works in any country. The compiler checks that the code follows them, not that they are lawful.
- **Known encryption, never our own.** AES-256-GCM from Node. The key is in a file of its own, so a copy of the database does not show protected values without it.
- **A short link and a code, no accounts.** The first version had secret links. They were hard to copy, and whoever got hold of one was let in. The code is never part of an address. It is enough by itself on the start page, because people tried that and thought it was broken. Wrong guesses there are limited much harder.
- **One database for each space.** One event cannot read or damage another, and one can be brought back alone.
- **Limits everywhere in the server.** Anyone may start a space, and reviews found several ways for one visitor to stop it for all. Keep a limit unless you can show that it is not needed.
- **Whoever lost a code gets a new one from the operator.** Skimra sends no mail, so there is no mail service to trust.
- **The screens are made for a volunteer of 60 or more, on a phone.** Say what to do next, use plain words, make the buttons large, and ask twice before something is lost.
- **The name is Skimra, with a waterline through the word.** Others sell apps under the same name, and the owner chose to keep it. The owner decided on 2026-12-29 that a trademark check is not required. The logo is in [brand/logo](brand/logo/README.md).
- **An app that is meant for real use has a repository of its own.** match-day, for football days, was moved out on 2026-12-30. `apps/` holds examples and tests, and `work-day` took its place as the one with `space`.
- **Cloudflare for publishing, never Vercel.** The owner's decision for all products.

The history starts on 2026-12-30, when the repository became public. What was decided before that is written here and in [STATUS.md](STATUS.md).
