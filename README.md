<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo/wordmark-dark.svg">
    <img src="brand/logo/wordmark-light.svg" alt="Skimra" width="360">
  </picture>
</h1>

[![Tests](https://github.com/jonathansvedelius-maker/Skimra/actions/workflows/tests.yml/badge.svg?branch=main)](https://github.com/jonathansvedelius-maker/Skimra/actions/workflows/tests.yml)
[![Licence: Apache 2.0](https://img.shields.io/badge/licence-Apache_2.0-0f6d6b)](LICENSE)
[![Version 0.1.0](https://img.shields.io/badge/version-0.1.0-0f6d6b)](Cargo.toml)
[![Status: still a baby](https://img.shields.io/badge/status-still_a_baby-b45309)](#still-a-baby)

A small language for apps where people leave information about themselves: registrations, bookings, clubs and small organisations.

https://github.com/user-attachments/assets/22fe50f5-9ede-45fb-a1a0-ad2b9b5f6928

The film is 79 seconds long. All names and numbers in it are made up. The errors and the report come from the compiler, and the report is shortened.

- **Everything that people type in is protected** until someone writes `public`. The compiler stops an app that uses it without a stated purpose, or lets it reach someone who has no right to it.
- **One file is the whole app**: data, rules, roles and screens. Login, encryption, live updates and backups are built in. Save the file and the screen changes.
- **Made to be written by an AI and read by a person.** The [whole language](skills/skimra/SKILL.md) is one document, code that is not needed is an error, and `skimra contract` shows why data is used and where it goes.

## Still a baby

Skimra was started in December 2026 and is at version 0.1. Try it, read it and break it, but do not trust it with real people's data yet.

- **No app written in Skimra is used for real.** Everything so far is examples and tests.
- **The language still changes.** An app that works today may need changes with the next version. [Nothing is promised before 1.0](docs/language.md#6-how-old-apps-keep-working).
- **The protection is tested, not proven.** The idea behind it is [proved for a small model](proof/README.md), but the compiler itself is not. No security firm has reviewed it.
- **Much has never been tried**, such as macOS, Safari and login at Microsoft or Google. [STATUS.md](STATUS.md#not-tested) has the list, and [known limitations](#known-limitations) says what the protection does not cover.

Found a way past the protection? [SECURITY.md](SECURITY.md) says how to report it.

## Get started

Requires [Node 24](https://nodejs.org/) to run apps, and Rust to build Skimra. There is no finished build to download yet. [install](install) holds what will make it possible without Rust: `node install/build.mjs` packs a build, and `install.ps1` or `install.sh` installs it with `-From <file>`, checks that it arrived whole, and removes it again with `-Uninstall`. [Your first app](docs/first-app.md) shows the way from there.

To try the compiler without running an app, build [the page in try](try/README.md). It works in the browser and sends nothing.

```
cargo build --release
target/release/skimra dev examples/tickets.skim
```

The app stores its data in a `.db` file next to the `.skim` file. Protected values are encrypted there with the key in the `.key` file. Without that file nothing can read them, so keep a copy of it apart from the data.

| Command | Does |
|---|---|
| `skimra dev <file>` | Runs the app and updates it when the file is saved |
| `skimra check <file> [--json]` | Checks without running |
| `skimra contract <file>` | Shows why data is used, who can do what with it, and where it goes |
| `skimra contract <file> --from <old file>` | Says in plain words who can see or do more than before. `--from git` compares with the last commit. It ends with an error until a person has read it and given `--accept` with the number it shows |
| `skimra user <file> add <name> <role>` | Adds a user and prints a link for choosing a password. Also `list`, `role`, `reset`, `remove`, and `log` for who was given what |
| `skimra spaces <file> list` | Shows what has been started in an app with `space`. Also `code`, `remove` and `restore` |
| `skimra new <file>` | Makes a small first app to change |
| `skimra fmt <file>` | Puts the code in one form, without changing what it does. `--check` only says whether it is |
| `skimra test <file> [<steps.json>]` | Runs the [steps](apps/README.md) of an app against an empty database of its own, and says what differed |
| `skimra import <file> <Data> <table.csv>` | Moves in a table, all of it or nothing. `--try` only tests it. Stop the app first. The first row names the fields. [How](docs/complete.md#4-moving-in-old-data) |
| `skimra person <file> <name>` | Writes all that is stored about somebody with an account to a file, for the day they ask |
| `skimra sent <file>` | Shows what waits to be sent to other systems, or has failed. `retry all` sends what failed again |
| `skimra api <file> --ts` | Writes a TypeScript client for a page of your own. `--check client.ts` says whether it is out of date |
| `skimra lsp` | Answers an editor. [editors/vscode](editors/vscode) is an extension that uses it, which nobody has tried in VS Code yet |
| `skimra diff <file> --only "screen Open"` | Stops changes outside the task, compared with git |

## Try it with users that are ready

```
node examples/try.mjs
node examples/try.mjs examples/helpdesk.skim
```

The first starts [an app for courses](examples/angular/courses.skim) with two courses in it, and the second any app with `roles`. There is a user for each role, such as `participant`, `leader` and `office`. The command shows their names, the password and the address. Each start is a new database in a temporary folder, removed with Ctrl+C. Everybody can read the password, so use it only to try things on your own computer.

The courses have a page in React when it is built ([how](#a-frontend-of-your-own)), and otherwise Skimra's own. Open two browsers, one of them private, to see how a change by one person shows for another.

## Login and roles

An app with `roles Staff, Admin` requires login. Try [examples/helpdesk.skim](examples/helpdesk.skim):

```
target/release/skimra dev examples/helpdesk.skim
target/release/skimra user examples/helpdesk.skim add anna Staff
```

Run the second command in another terminal and open the link. It works once, for 24 hours. A login lasts 12 hours. Five wrong passwords pause the account for a minute, which also means that someone can keep another person out by guessing. Wrong passwords from the same address are also counted together, whichever accounts they were for. A right one does not clear them, but one is forgotten each minute.

The server checks the role for every screen, form and button. A removed user or a changed role takes effect on open pages within a few seconds.

The language is described in [skills/skimra/SKILL.md](skills/skimra/SKILL.md). The folder [apps](apps) has over a hundred small apps to read, for example [order-desk](apps/order-desk.skim) and [lending](apps/lending.skim). [work-day](apps/work-day.skim) is a larger one in Swedish: it plans a day when a club works together, with a schedule that anyone can read.

## A frontend of your own

An app can give data to a page that you build yourself, in Angular, React or anything else. An `api` in the `.skim` file says what the page gets and may do, under the same rules as a screen. [docs/api.md](docs/api.md) describes it, and [examples/angular](examples/angular) has a page and Skimra's own screens for the same app. [examples/react](examples/react) is that page in React, for the same `.skim` file:

```
cd examples/angular && npm install && npm run build && cd ../..
target/release/skimra dev examples/angular/courses.skim --site examples/angular/dist

cd examples/react && npm install && npm run build && cd ../..
target/release/skimra dev examples/angular/courses.skim --site examples/react/dist
```

Your page is at `/`, and Skimra's screens at `/skimra`. The address has to be the same for the page and the data, so while you develop run `npx ng build --watch` or `npx vite build --watch` beside `skimra dev`. Programs that are no page, such as a mobile app, sign in with a token when the app is started with `--tokens`.

## Accounts

Whoever runs the app adds people with `skimra user`. With `roles Member, Board invites Member, Board` in the app, Board can also do it on a page called People. A role can end by itself: `skimra user app.skim role anna Admin --days 7` gives anna the role from before back after seven days, and `add` with `--days` lets somebody in only for that time. It ends at once, also on open pages, and what the person has done is still there. Somebody who has a role for some days cannot give it to others, or any other role that lets people in.

`skimra user app.skim log` shows who was added, changed role, got a new link or was removed in the last 90 days, when, and by whom. It is kept by itself, only whoever runs the app can read it, and it goes by itself.

A purpose can say `open for 1 hours`. Its screens then show why they are there and a button, and nothing else until somebody presses it. They close by themselves, and the same log says who opened what, when and until when, but not what was read.

People can log in with an account that they already have, at Microsoft, Google or anybody else with OpenID Connect: `skimra run app.skim --login login.json`. [docs/complete.md](docs/complete.md#1-logging-in-with-an-account-that-people-already-have) shows the file and [docs/api.md](docs/api.md#signing-in-through-an-issuer) the details. The address to register there is your own followed by `/openid/callback`.

## Files, and other systems

- `keep 90 days` in a `data` removes its records in time, by itself. Data with protected fields has to say how long it is kept. Where no time can be set, `keep until removed "why"` says why somebody has to remove it.
- A field can be an `Image` (JPEG, PNG or WebP) or a `File` (also PDF), at most 10 MB each. They are encrypted in the database with the rest, and are in the copies. Where a picture was taken is removed. The page makes large photos smaller before it sends them. One account can keep 100 MB, visitors without an account 500 MB together, and one database 1 GB. In an app with `space` a file can be 2 MB, and the event holds about 10 MB in all.
- An app can send values to another system, such as payroll or a mail service. The receiver and what it gets are in the `.skim` file, the address and the secrets in `connections.json` for `--connect`. [docs/receivers.md](docs/receivers.md) shows how, and what to do when a delivery fails: `skimra sent app.skim`.

## One app, many events

With `space Event who anyone as Organiser keep 180 days`, anyone who reaches the server can start an event from the front page. Each one has its own database and its own address. Try [work-day](apps/work-day.skim):

```
target/release/skimra dev apps/work-day.skim
```

- There are no accounts. Whoever starts an event gets a short link and a code like `K7QF-3MXW` for the role after `as`. The code is shown once. The link alone only shows screens for anyone, and the code is entered on the page, so it is never in an address or a browser history.
- With `terms "Title" { "A paragraph." }`, people without a login accept the terms before they start an event or send a form. The server refuses them otherwise. Nothing records that they did. The terms in work-day are an example, so write your own.
- Under Link and codes, that role makes codes for the other roles. A new code stops the old one, also for those who came in with it.
- A browser stays signed in for 30 days. At most 300 browsers are signed in with one role, and the one that has been in longest is signed out.
- Removing the event removes its data and codes. An event that nobody has changed for 180 days is removed too.
- A server holds 1,000 events of about 10 MB each. An event holds 2,000 records of each kind, one button or form may work for 2 seconds, and one event has up to 300 open pages without a code and 100 for each role with one. A page beyond that shows what there is and asks again every 30 seconds. At most 60 can be started in an hour, and 10 from the same address with `--cloudflare` or your own certificate. Search engines are asked not to list them.
- With an optional [`front` block](skills/skimra/SKILL.md#spaces) after `days`, the start page introduces the app, answers questions and links to the form at `/#new`. To return, write the code, or paste a link from this site or its `/s/…` path. The code is enough to come in, and the link is enough to look.
- Whoever runs the server can list and remove events, and make a new code when one is lost: `skimra spaces <file> code <id>`. Whoever starts an event can leave an e-mail address for that. It is stored encrypted and only shown by that command. Skimra sends no mail, so send the code yourself.
- One event can be brought back from a copy without touching the others, also when it has been removed. Stop the app, find it with `skimra spaces <file> list <copy>` and run `skimra spaces <file> restore <id> <copy>`. What was there before is saved first. Something that a person has asked to have deleted can come back that way, so delete it again.

## How it fits together

`lexer` → `parser` → `detect` (what is protected), `check` (types, purposes and data flows) and `slop` → `ir` (intermediate form) → `codegen` (JavaScript). `dev` sends the code to `runtime/server.mjs`, which owns the database and draws the screen.

[AGENTS.md](AGENTS.md) has a map of the code, how to change the language and the decisions behind it. [STATUS.md](STATUS.md) says what is done and what is next.

## Running an app for others

```
skimra run app.skim --address https://app.example.com --cloudflare
skimra user app.skim add anna Admin
```

`run` needs roles, reads the code once, and answers only to the address you give. An app with `space` has codes instead of users, so skip the second command. The first line of its output says where to send the traffic. Two ways to get HTTPS:

- **Cloudflare Tunnel** (`--cloudflare`): the computer opens no port. Create a [named tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/get-started/create-local-tunnel/) that sends your address to `http://localhost:4000`. The temporary trycloudflare.com addresses do not work, because they lack the live updates (SSE) that Skimra uses. The flag makes Skimra trust `CF-Connecting-IP`, so use it only when all traffic comes through Cloudflare.
- **Your own certificate** (`--cert`, `--key`): Skimra encrypts by itself and can be reached from the network. A renewed certificate is read within an hour.

The version that ran last is kept in `app.approved`. A new one that lets somebody see or do more, or changes a reason, does not start: Skimra says what is different and gives a number. Whoever is responsible reads it, and the app is started again with `--accept <number>`. The number is for exactly those two versions. `skimra dev` does not ask.

Another proxy works too, if it keeps `Host` and sets `X-Forwarded-Proto`. Without `--cloudflare` all visitors look the same, so someone who guesses a password can lock that name for a minute at a time.

A copy of the database is saved in `backups` once a day, and when the app starts unless one was made in the last hour. It is kept for 14 days. `--backups <folder>` puts it elsewhere. `skimra backup` makes one at any time, and `skimra restore app.skim <copy>` goes back to one when the app is stopped. What was there before is saved first. For an app with `space`, a copy is a folder with one file for each event. An event that cannot be copied is named in the log, and the others are copied. Restoring brings back codes as they were then, also ones that have been replaced since, so make new ones afterwards. They are on the same disk until you move them.

Protected values are encrypted in the database and in the copies, with AES-256-GCM and a key of its own for each event. The key file `app.key` is made at the first start, beside the database, or where the variable `SKIMRA_KEY` says. It is not in the copies. Someone with a copy but not the key cannot read the protected values, and neither can you, so keep the key in a safe place too. The app does not start with a missing or wrong key. What was stored before is encrypted soon after the next start, but not in the copies that were made before, or in the one made at that start.

## Tests

```
cargo test
cargo build --release
node tests/all.mjs
node tests/bench.mjs
node tests/bench-links.mjs
node tests/bench-people.mjs
```

`tests/mutations.rs` breaks every app in small ways to see that the compiler always answers. `tests/random.mjs` uses every app with random values and buttons. `tests/leaks.mjs` looks for holes in the protection: it makes random programs that the compiler accepts, runs each one twice with different protected values, and compares what those without the right to them see, on screens and through apis. `node tests/leaks.mjs 1500 7` tries 1,500 others, where 7 can be any number. `tests/security.test.mjs` tries the holes that a review found. GitHub runs the quick ones for every pull request and for `main`, and all of them on Linux and Windows when somebody starts [Tests](.github/workflows/tests.yml) by hand. Windows can run out of ports when the browser tests are repeated many times within a few minutes.

## Known limitations

- Skimra checks that the code follows the stated purposes. It cannot tell whether a purpose is lawful. The language knows no law.
- Everything typed in is protected until someone writes `public`. The protection is no better than those decisions. Read the "open" line in `skimra contract`.
- In free text, email addresses and Swedish identity and phone numbers are found before they are logged. Names in free text are not found.
- The comparison of rights is about the code. It does not see that somebody gets another role, which `skimra user <file> log` shows, or a code from someone else, which nothing records. Who approved a change to the app is not recorded either. A condition that is written in another way is reported although it means the same.
- `skimra dev` can only be reached from the same computer. Use `skimra run` for others.
- `skimra run` starts the server again if it stops, but not after the computer has restarted. A new version of the code needs a restart by hand.
- What is removed in the app is still in the backups: up to 14 days in the daily ones, and until you delete them in the others.
- Everyone with the same role sees the same records, unless the data says whose they are with `seen by` ([how](docs/ownership.md)). If the owner is a Text and not a `Person`, a new user with the same name as a removed one sees the old records.
- Someone who signed up without an account gets a receipt code only if the data says `receipt may ...`. A lost code cannot be shown again, and nobody can make a new one: whoever runs the app has to change or remove the record. Whoever gets hold of the code can do the same as the person. Each receipt works 60 times an hour, and 100 wrong codes an hour are taken from one place. The receipt does not show a place in a waiting line.
- A history of steps shows the latest 50, starts empty for records that are older than it, and goes with the record. Where people have no accounts it says the role, not who.
- In a waiting line, your number tells how many are ahead of you. A page that shows a line of 5,000 records takes about 0.01 seconds.
- Without `roles` there is no login, and everyone on the computer can open the app.
- Who has read what is not recorded, only who has opened a purpose that says `open for`. When it closes, what somebody was typing on its screens and had not sent is lost.
- Encryption protects a database or a copy that ends up in the wrong hands, not a computer that does. The server has to open the values to show them, so whoever has both files can read everything.
- Not encrypted: what is `public`, fields that nobody types in, which records belong together, how many there are and how long their texts are, and the names of users.
- A search, filter or sorting by a protected field opens it in every record the first time after a start. With 100,000 records that takes a few seconds, and then no longer.
- A crash or the time something takes could in theory reveal something about a protected value.
- The checker is tested, not proven. The search in `tests/leaks.mjs` covers roles, `me`, owners, receipts, screens and apis, those for anyone too, and spaces, but not tokens, a page served with `--site`, `me` on a screen with a purpose, `to log`, terms, the front page, codes and passwords, the server's own limits or how long something takes. In an app that does not say whose a record is, everyone with the same role sees the same records.
- When a form or button is refused, for example by a rule or because too much is waiting to be sent, the refusal can depend on a protected value. Only people who may use the value see it, but nothing is saved then, and others can notice that.
- A page of your own (`--site`) can reach everything that the person who is signed in may reach, not only the `api` it was built for. A bad package in it can still send away what it sees: through a call between browsers (WebRTC), or by taking the person to another address. Only serve a build that you trust. Skimra's own screens have no packages.
- Login through somebody else has been tested against an issuer of our own in the tests, not yet against Microsoft or Google. It needs RS256. Whoever loses their group there keeps an open session for up to 12 hours.
- Whoever invites somebody has their link until it is used, and could use it first. The search in `tests/leaks.mjs` covers neither login nor invitations.
- A JPEG or WebP is taken apart and put together without its metadata, but its pixels are not decoded, and a PDF is only checked to be one. There is no virus scan. A PDF keeps what its author wrote in it, also a name. An upload has to be done in 30 seconds, so a large PDF can fail on a slow phone. Animated pictures, interlaced PNG and HEIC are refused.
- What was sent to another system is out of Skimra's hands. A crash right after a delivery can send it twice, with the same `Idempotency-Key`. An app with `space` cannot send.
- An `api` has no search, downloads or history. With `space`, the codes are made on Skimra's own page.
- Skimra's own texts exist in English and Swedish. Errors in the code are always in English.
- With `space`, anyone can start an event and type in what they like. The limits slow misuse down but do not stop it. Behind another proxy all visitors count as the same.
- A code works like a password, and whoever gets it has the same rights. It is stored as a hash made with the key file. Someone may enter 100 wrong codes an hour from one place, and 10,000 an hour are taken for one event. On the start page, where a code is tried on every event, 1,000 an hour are taken in all. When they are used up, a code can only be entered on the page of its event. Guessing for one event at that rate for half a year finds one with a chance of about 1 in 10,000. Someone who knows the addresses of many events and has very many networks can try them all at once, so the odds add up. Whoever keeps it up can stop others from entering a code meanwhile, but not those who are already in.
- Someone with about six addresses can use up the 60 new events of an hour, and someone who keeps at it can fill all 1,000. Remove them with `skimra spaces`.
- Passwords are checked one at a time and at most eight wait, so someone with many addresses can keep others from logging in for as long as they keep it up.
- With `--cert` there is no limit on how many connections can be open. A tunnel or a proxy in front can set one.
- There is no limit on how often one place opens pages. Someone who does it without pause makes others wait up to about half a second.
- Run an app with `space` on a domain where you trust the other subdomains. One of them can set a cookie that keeps people from staying signed in.
- `today` and `now` follow the clock and the time zone of the computer that runs the app. Set it to where the app is used.
- When an event is damaged and a copy is restored, the folder from before is kept beside the new one until you delete it.
- The server waits while the copy at its start is made. With many or large events, it does not answer for that time. The daily copy is made beside the app, which goes on answering.
- A form on a screen for anyone can be filled in by a machine. It takes 20 an hour from one place and 100 an hour for the app or event (`--forms-per-hour` raises the second), stops when there are 500 records of that kind, and allows 1,000 characters in a text. Without `--cloudflare` or `--cert` there is no limit for one place.
- A screen for anyone can be read by everyone who reaches the server. The compiler stops protected fields there, but not a name that someone types into a field marked `public`.
- A rule is tested when its own record is saved, not when another record that it reads changes.
- A list shows the 100 newest records and a button for more: 300, 1,000 and then 5,000. A screen with very much text, or one that takes long to draw, shows fewer and says so. A choice between records shows at most 1,000 of them.
- Filters with arithmetic, function calls or text order read every record, and so does saving the code. With 100,000 records that takes around 100 ms. A `unique` text with letters outside a to z does the same, which takes around 20 ms.
- While the app runs, new data can be in `.db-wal`. Use `skimra backup` instead of copying the file.
- `skimra run` deletes a field or data that is no longer in the code, with its files and history. A copy is made first. A `space` that could not be copied keeps what it has until a copy has succeeded, and the server says so. A new name counts as a removal, so what was stored under the old one is deleted too. `skimra dev` deletes nothing.
- The file from `skimra person` is not encrypted, and is written beside the database. Delete it when it has been handed over. It covers accounts, not what somebody sent in without one, and the backups are not searched. A record where a text is exactly the name of the account is included and marked `foundByName`, because it can be somebody else with that name. A record that `seen by` gives them through a link is included with `foundThrough`, and can be about somebody else, as when a leader sees what others wrote. One that the app keeps from them is marked `notSeenInTheApp`: decide what of that they may have. Records that only point to one of these are listed in `linksToTheirs` without what they say, because they can be about somebody else in the same course or room: look at them in the app. What waits to be sent to other systems is only counted. Other texts that mention the person are not found.
- `keep` removes records from the database, but they remain in the backups for as long as those are kept.
- When a field that held names becomes a `Person`, the names stay in the database in a column that starts with `_was_`. Names without an account belong to nobody, and the server says how many.
- `Person` needs accounts, so it does not work in an app with `space`.
- The first search in protected fields after a start is slow: about 0.7 seconds with 5,000 records, and 0.03 after that. A search stops after one second. A download holds at most 50,000 records.

## Licence

[Apache 2.0](LICENSE). You may use, change, sell and pass on Skimra, if the licence and the [notice](NOTICE) go along.

- **An app that you write in Skimra is yours.** Choose any licence for your `.skim` file, or none. The files that Skimra puts beside it in `.skimra` stay under Apache 2.0, and the licence is among them.
- **Every app has the line "Made with Skimra" at the end of the page**, with a link here. A page of your own does not get it. The licence allows you to take it away, but please keep it: it is how others find Skimra.
- The licence does not give the right to use the names Skimra and Aquilora, or their logos, as your own. You may pass on the logo files as a part of Skimra, and say that something is made with it.
- The font Geist has [a licence of its own](runtime/geist-OFL.txt).
