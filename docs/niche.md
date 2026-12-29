# Where Skimra has to be best

**The person who is responsible for people's data can see what a change does, and approve it, without reading code.** Everything else in the plan supports that. A formatter or a fast compiler is expected of a language, but it is not why anybody would choose this one.

## Why there

Many people now let an AI write and change their app. The code works when it is tried, and nobody has read it. Broken access control is number one in [OWASP's list for 2025](https://owasp.org/Top10/2025/A01_2025-Broken_Access_Control/).

What others already do well, so that it cannot be our niche alone:

| Others | Do | Leave open |
|---|---|---|
| SQL, an API and Angular | Any app at all | Every call has to remember the rule. Nothing says when one does not |
| [Row security in PostgreSQL](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) | Hides other people's rows, also when the API forgets | Roles with `BYPASSRLS` and normally the owner of the table go past it. It says nothing about where a value goes after it has been read |
| [Ur/Web with UrFlow](https://adam.chlipala.net/papers/UrFlowOSDI10/) (2010) | Checks policies before the app runs. They can depend on the data | Policies are SQL queries, for programmers |
| [STORM](https://cseweb.ucsd.edu/~dstefan/pubs/lehmann:2021:storm.pdf) (2021) | Checks rules for rows and columns before the app runs, with a formally verified reference implementation | A framework in Haskell, for programmers |
| Rust, Blood | Memory errors, and speed | Who may see what is up to each app |

So "stopped before it runs" is not new, and neither are rules for each row. We found nobody who joins these four: protected until somebody decides otherwise, a stated purpose, a whole app in one file, and a change in rights told in plain words. That was a short search, not proof that nobody does.

## How the mistake happens

```mermaid
flowchart LR
  ask([Owner asks for a change]) --> ai[AI changes one line]
  ai --> check{skimra check}
  check -- a protected value goes wrong --> stop[Stopped, with the reason]
  stop --> ai
  check -- accepted --> rights{Can anybody do more than before?}
  rights -- no --> run[The new version runs]
  rights -- yes --> told[The owner reads who, what and whose records]
  told -- approves --> run
  told -- says no --> ai
  run --> server[The server keeps the same rule at each request]
  classDef missing stroke-dasharray: 5 5
  class server missing
```

Dashed is what is missing. The approval works since phase 1. The server still checks the role, but not whose the records are.

## Story map

Four people: the one who **leaves** information, the one who is **responsible** for it, the one who **builds** the app (often an AI), and the one who **runs** it.

| | Describe | Build and change | Approve | Leave information | Use it | Take it back |
|---|---|---|---|---|---|---|
| **Works today** | Purpose, roles and fields in one file | Wrong use is stopped (A1-A8) | Read `skimra contract` | Form with the reason, terms | Lists for each role, calls, print | Remove a record, a space ends by itself |
| **1. See what a change does** | | | Compare two versions in plain words (B1-B6) | | | |
| **2. Records belong to people** | Say who sees a record (C4) | A forgotten filter is stopped (C1-C3) | Whose records is part of the comparison | Sign up without an account, get a receipt (D1) | | Change and cancel your own (D2, D3) |
| **3. Enough for everyday apps** | Steps for a status (E1) | | | Waiting list (E2) | Search (E3), export (E4) | History that nobody can forget to write (E1) |
| **4. Easy to start with** | A first app (F1) | Formatter, editor | | | | |
| **5. A promise that holds** | Exact description | Old apps keep working | Independent review | | | |

## The tests

A, B and C run: `node tests/promises.mjs`. One that waits was written before the code, and the run fails when it starts to hold until somebody says so. When a test and the code disagree, the code is what changes. If the syntax becomes another, change the syntax in the test and keep the mistake.

These need a server or syntax that is not decided. Each becomes a test before its part is joined with the rest.

| | Given | When | Then |
|---|---|---|---|
| B7, kept: `tests/run.test.mjs` | An app that runs, and a new version that lets somebody do more | It is started with `skimra run` before anybody has approved it | It does not start, and says what to read. The old version can still be started |
| C5, kept: `tests/owners.test.mjs` | An owner rule, and the compiler's check bypassed | One person asks the server for another's record, or presses its button | The server refuses, and nothing is changed |
| C6, kept: `tests/owners.test.mjs` | Anna's account is removed and a new Anna is added | The new Anna opens her records | She sees none of the old |
| D1, kept: `tests/receipts.test.mjs` | A page for anyone with a form | Two people sign up without an account | Each gets their own receipt, shown once, never in an address or a log |
| D2, kept: `tests/receipts.test.mjs` | Two receipts | One is used to change a record | Only that person's record changes, and only the fields that may be changed |
| D3, kept: `tests/receipts.test.mjs` | A record that is cancelled | The receipt is used again | It opens nothing |
| E1, kept: `tests/steps.test.mjs` | Steps New, Accepted, Fixed | Any button or request tries New to Fixed | It is refused. Every step that is taken is in the history with who and when |
| E2, kept: `tests/steps.test.mjs` | One place left and two people who press at the same time | Both sign up | One gets the place and one is first in line. When the first cancels, the second moves up without anybody doing anything |
| E3, kept: `tests/search.test.mjs` | 500 people, and a protected field that the purpose uses | The leader searches for the last one | The row is found, and what was typed is in no log, address or database |
| E4, kept: `tests/export.test.mjs` | A list that shows 100 of 500 rows | The leader exports it | All 500 are in the file, no cell runs as a formula, and another role is refused |
| G1-G7, kept: `tests/promises.mjs` | An `api`, for [a page of your own](api.md) | It is given what a screen may not show, or starts to give more | The check stops it, or the comparison says so |
| G8, kept: `tests/angular.e2e.mjs`, `tests/react.e2e.mjs` | The same app with Skimra's page and with a page in Angular or React | Two people use one each | Both can do the same, and a change by one shows for the other |
| G9, kept: `tests/leaks.mjs` | Any accepted program with an `api` | A hidden value is changed | Nothing that somebody else is given by the `api` changes, and neither do its answers and refusals. Searched for in random programs, not proven |
| G10, kept: `tests/typescript.mjs` | A page that was built for an `api` | A name in it is removed or changes type | The page fails when it is built |
| G11, kept in part: `tests/door.test.mjs` | A page that Skimra serves | A script in it tries to send something to another address | The browser refuses requests, images, forms and WebSocket. A call between browsers and a link still get out |
| G12, kept: `tests/door.test.mjs`, `tests/api.test.mjs` | Another website, a stolen cookie in a token request, a token without `--tokens`, a removed person | They ask the `api` | Refused, with nothing in the answer |
| G13, kept: `tests/space-api.test.mjs` | An `api` in an app with `space` | Somebody uses the visit or code of one space at another, or a space is removed while a page listens | Nothing of the other space is given, drawn or counted, and the stream ends |
| H1, kept: `tests/openid.test.mjs` | An issuer that signs with another key, for another app, too old, or with another `state` or `nonce` | Somebody logs in with it | Refused, and no account is made |
| H2, kept: `tests/openid.test.mjs` | An account tied to one person at the issuer | Another person there gets the same name or e-mail address | They do not get in to it |
| H3, kept: `tests/invites.test.mjs` | Board may invite Member only | Board asks the server to make a Board, change one, or change themselves | Refused |
| I1, kept: `tests/receivers.rs` | A protected value and a purpose without `to Payroll` | A button sends it, or sends inside an `if` about it | The check stops it. With `to Payroll` added, the comparison says who gets it |
| I2, kept: `tests/receivers.test.mjs` | A button that sends and then breaks a rule | It is pressed | Nothing is sent and nothing is stored |
| I3, kept: `tests/receivers.test.mjs` | A receiver that is down, slow, answers with a page or sends the caller elsewhere | Something is sent | It waits encrypted, is tried a limited number of times, follows no redirect, and nothing of the answer is shown or logged |
| J1, kept: `tests/import.test.mjs` | A table with one bad row of 500 | It is imported | Nothing goes in. The error says row and column, without the value |
| J2, kept: `tests/test-command.test.mjs` | An app and its steps | One label is changed | `skimra test` fails and says which step |
| K1, kept: `tests/files.test.mjs` | A photo that belongs to Anna | Bo asks for its address | Refused. The file on the disk cannot be read without the key |
| K2, kept: `tests/files.test.mjs` | A file that says it is a picture but is a page with a script | It is sent in | Refused |
| L1, kept: `tests/keep.test.mjs` | A record that is kept 30 days | 31 days go by, with nobody there | It is gone, with its files and history. The copies follow their own limit |
| L2, kept: `tests/keep.rs` | A change from 30 to 60 days | It is compared | MORE, in plain words |
| M1, kept: `tests/values.test.mjs` | Prices with two decimals | 0.10 is added ten times | It is exactly 1.00 |
| F1 | A computer without Rust | Somebody follows the first page | Their own app runs. Measured with a person who has not seen Skimra |

## What we do not know

- Whether somebody who does not read code understands the comparison. [A test for three such people](reading-test/README.md) is made, and has not been done. The owner decided on 2026-12-29 that it is not required, so this is still not known. Do not say that it has been shown.
- Whether owners want to approve changes, or only want it to be right.
- How STORM and Ur/Web treat logs, new fields and purposes. We read the abstract and introduction, not the systems.
