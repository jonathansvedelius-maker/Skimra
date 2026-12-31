# A page of your own

Skimra draws its own pages. When an app needs another look, or already has a frontend in Angular, React or something else, the `.skim` file says what that frontend may read and do. The rules stay in one place, and the frontend cannot get round them.

This is the agreement that the compiler, the server and the TypeScript that Skimra writes all follow. Change it here first.

## What Skimra promises, and what it does not

- The server sends a person only what the `api` says, and the check treats an `api` exactly like a screen: purposes, whose the records are, steps, places and receipts. Whatever a screen may not show, an `api` may not give.
- A frontend that Skimra serves (`--site`) has a content policy. It keeps scripts, images, fonts, forms and requests such as fetch and WebSocket on the same origin. Scripts must be in files. Inline styles are allowed because Angular adds component styles and React can set styles on elements. That stops the usual ways for a bad package to send away what it sees, but not all of them: a script can still open a call between browsers (WebRTC), which Chrome gives a server no way to forbid, or take the person to another address with data in the link. It can also act as the person and show things wrongly. So only serve a build you trust.
- Such a page acts as the person who is signed in. It can reach everything in the app that this person may reach, also what only a screen shows. In an app with only `api` and no `screen`, the apis are all there is.
- A program that signs in with a token is outside all that. What it does with what it gets is up to whoever wrote it. That is why the operator has to allow it, with `--tokens`.
- The person who is responsible for the data sees each `api` in `skimra contract` and in the comparison, with the words "to a page of your own" or "till en egen sida".

## In the file

```
api Trips for Mine {
  signups: list Signup where owner == me {
    name
    trip: trip.title
    starts: trip.starts
    if trip.open { cancel: button { remove } }
    rename: button asks name
  }
  add: form Signup
  taken: count(Signup where placed)
}
```

- `api <Name> for <Purpose>` is written where a `screen` is, with the same `for`, `who` and `who anyone`. An app may have only `api` and no `screen`. The names of screens and apis are one set: none may be used twice.
- Everything has a name: `name: value`. A field alone, `starts`, is short for `starts: starts`, and so are `me`, `today` and `now`. After the colon, `list`, `form` and `button` begin these when something follows. A field with such a name is written `it.list`.
- A value is a scalar expression. A record is not one: give a field of it. A Person is given as the name that people see.
- `list` takes `as`, `where` and `by` as on a screen, but no `empty` and no search. A list may stand in a list as deep as on a screen.
- `button` has no text of its own. It takes `who`, `asks` and `{ }` as on a screen. `form` has no label.
- `if`, `else` and `let` are as on a screen. What stands in an `if` may be missing.
- Headings, texts, warnings, links, `open`, `print`, `export`, `history` and search belong to screens, and are stopped with a hint.
- A name is used once at each level, also over the two sides of an `if`. `id` and `more` are taken.
- In an app with `space` an `api` is for one space, like a screen is. See [In an app with space](#in-an-app-with-space).

## Over HTTP

All of it is JSON, on the same address as the app. An `api` that does not exist and one that the person may not use get the same answer: 401 for somebody who has not signed in, and otherwise 403. A request for several is refused as a whole when one of them is.

`GET /api?of=Trips,Other&show=100` reads. `GET /api/events?of=…&show=…` is the same as a stream of server-sent events, and sends all of it again when something has changed. `show` is how many records a list may hold, with the same steps and limits as for pages. A stream ends when the person may no longer have what it gives, and then the next request says why. When too many are open it sends once, says `event: later` and ends.

```json
{
  "contract": "3f9a…",
  "user": { "name": "Anna", "role": "Guest", "label": "Guest" },
  "data": {
    "Trips": {
      "signups": {
        "items": [{ "id": 4, "name": "Anna", "trip": "Lake", "starts": "2027-05-01", "cancel": {}, "rename": { "asks": [{ "name": "name", "type": "Text", "value": "Anna" }] } }],
        "more": false
      },
      "add": { "fields": [{ "name": "trip", "type": "Record", "choices": [{ "value": "1", "label": "Lake" }] }] },
      "taken": 7
    }
  }
}
```

- `contract` is a fingerprint of the apis alone, so that a page can tell when it was built for something else. It does not change when only a screen does.
- Text, Date (`2027-05-01`), Time (`09:00`) and Choice are strings. Int is a number and Bool is true or false. An optional value that is empty is `null`. A number that is too large is `null` too.
- A button is there when the person may press it on that record. What it asks for is in `asks`, with the value now. A form is there when it may be sent. On an `api` for anyone it also has `reason`, which has to be shown to the person.
- The fields in `asks` and `fields` look as they do for Skimra's own page: `name`, `type`, `label`, `optional`, `choices`. In `asks`, `value` is given like other values, but a record or a person as the text to choose it by, or `null`. A Choice has the type Text and its choices.
- The choices are repeated for each record. A list whose answer grows too large gives fewer records and says `more`, whatever `show` is. Ask for a record in a `form` rather than in a button in a long list.

`POST /api` does something: `{ "api": "Trips", "do": "signups.cancel", "id": 4, "outer": null, "values": {} }`. `do` is the names on the way, so it means the same after the app has been changed. `values` are taken in the form they are given: a number, a record or a person can be a number or a text, and `null` is empty. Somebody without an account also sends `"accept": true` when the app has terms. `outer` is the record of the list around the list. The server tests role, condition, owner, steps, places and rules again, as for its own pages. The answer is `204`, or `200` with `{ "receipt": "…" }` once for somebody without an account.

Errors are `{ "message": "…", "field": "…" }` in the language of the app: 400 for what was filled in, 401 when somebody has to sign in, 403 for what they may not, 409 when the record has changed, 429 for too much, and 503 while the app starts.

An `api` whose purpose says `open for` gives 403 with `"field": "open"` until the person has opened it. `GET /api/me` then has it in `closed`, with `name`, `purpose`, `reason` and `hours`. Show the reason and a button, and when the person presses it, send `{ "purpose": "…", "contract": "…" }` to `POST /open`, which answers 204. `open` in `/api/me` says until when. A stream ends when the time is over.

`POST /login`, `/setup` and `/logout` work as for Skimra's own page. Whoever has a receipt sends `{ "code": "…" }` to `/receipt` to read it, the same with `values` to `/receipt/change`, and to `/receipt/cancel`. `GET /api/me` says who is signed in, and gives the terms that strangers must accept: `{ "title": "…", "body": ["…"] }`, or `null`. Show them where you ask, because Skimra cannot see whether a page of your own did.

## Images and files

Use `picture: image photo` or `bill: file receipt` inside a list. A value
is a same-origin path or null. GET it with the same session. A receipt
instead needs POST to the returned path with `{ "code": "…" }`. Reads are
checked anew. The client reads with `await client.file(path)` or
`await client.file(path, code)`. A missing or forbidden file gives 404. File inputs in asks
never contain the old address. Send a Blob through the TypeScript client
or null to clear an optional field. A button keeps the stored file when the field is left out.

For bytes use Content-Type `application/x-skimra-files`. Send one UTF-8
JSON line `[command, [["photo",123]]]` followed by LF and the raw bytes
in the order given. The command is the ordinary JSON object with null
in place of each uploaded value. Lengths are decimal byte counts, up to
10 MB each, at most 32 files and 30 MB of bytes together. No filenames.

## In an app with space

Each space is a database of its own, and its `api` has an address of its own: everything above, after `/s/<id>`. `<id>` is the eight characters in the address of the space. So it is `GET /s/<id>/api?of=…`, `/s/<id>/api/events`, `/s/<id>/api/me`, `POST /s/<id>/api`, `/s/<id>/receipt` and `/s/<id>/logout`. `/api` alone answers 404, except `/api/me`, which gives the terms to whoever is about to start a space. A space that does not exist, or has been removed, answers 404 everywhere, and a stream of it ends.

**Coming in.** `POST /s/<id>/enter` with `{ "code": "K7QF-3MXW" }` answers 204 with a cookie that only goes to that space. A page that does not know the space sends the same to `POST /enter` and gets `{ "id": "…" }`. A code is sent only like this, and is never part of an address. There are no accounts, so `user.name` is empty and `user.role` is the role of the code.

**Starting one.** `POST /new` with `{ "values": { … }, "mail": "…", "accept": true }` answers `{ "id": "…", "code": "…" }` and the cookie of whoever started it. `values` are the fields that the front page asks for. `mail` can be left out, and is where a new code can be sent. Show the code, which is not shown again, and then go to `/s/<id>`.

**The codes page is Skimra's own.** It makes new codes and shows the link to share. A page of your own links to `/skimra/s/<id>#codes` for the role after `as`, the way it links to People. With `--site`, Skimra's pages for a space are at `/skimra/s/<id>`, and the front page at `/skimra`.

**Your page.** `--site` serves your folder at `/`, and its `index.html` also at `/s/<id>` and below, so that the address people share opens your page. Ask for your files with addresses that start at `/`, such as `<base href="/">`, or they are looked for under `/s/<id>`.

**What holds for spaces holds here.** Nothing is shared between two: not what is drawn once for many, not a stream and not what is counted. A visit counts only where it was made. Reading does not keep a space alive, and nor does what somebody without a code sends. The same limits count, for coming in, starting, records, work, open streams and what strangers send, whether it comes from Skimra's page or yours.

**Tokens stay refused.** `--tokens` cannot be used with `space`. A token stands for one account, and here there are none: a code is shared by everybody with a role. A program can send the code and keep the cookie, with `Origin:` set to the address of the app.

## Who may ask

- **The page that Skimra serves.** `skimra dev app.skim --site dist` and `skimra run app.skim --site dist …` serve that folder at `/`, and Skimra's own pages at `/skimra`. The session is a cookie that no script can read, and only the same address may send anything.
- **Any other program**, such as a mobile app, when it is started with `--tokens` (not with `space`). `POST /login` with `"token": true` then answers with `{ "token": "…" }`, which goes in `Authorization: Bearer …`. It is a session like others: `/logout` ends it, and so does removing the person. A cookie never counts in a request with a token, and the other way round. A program that sends something for a person without an account has no token, and says `Origin:` with the address of the app instead.
- **The page People**, with which a role with `invites` lets others in, has no `api`. It is Skimra's own, at `/skimra` also with `--site`, and a page of your own can link there with `/skimra/#people-page`. A token is refused there. A page that is served with `--site` still acts as the person who is signed in, so its scripts can send what the page People sends. Only serve a build you trust.
- **A page on another address: never.** Browsers are not told that it is allowed. Serve the page with `--site` instead.

## Signing in through an issuer

With `--login login.json`, a page served by `--site` can link to `/skimra/#login`. A setup link goes to that page too. To start from a button of your own, send `POST /openid` with `{}` from the same origin and take the browser to the returned `url`. Keep the browser on the same host throughout. Register the app's origin followed by `/openid/callback` at the issuer. Success goes to `/skimra/` with a Skimra session cookie, failure to `/skimra/#login-failed`. Without a site the page is at `/`. There is no return address in the request.

The issuer must support discovery, the authorization code flow with S256 PKCE, a client secret in the token request body and RS256 with a key id. Use a tenant-specific issuer for Entra. Only local development allows HTTP on loopback. Keep both files outside the site folder. The secret file is relative to the login file. See [the configuration](complete.md#1-logging-in-with-an-account-that-people-already-have).

With `passwords: false`, neither password setup nor password login works, including bearer token issuance. With passwords enabled, separate local accounts can still use them. A setup link chooses one method. A reset removes the binding and ends sessions. A change to issuer, client, groups or password policy ends previous sessions on startup.

With groups, send the complete group ids in the ID token. The group decides the role at every login, so a role given with `skimra user ... --days` ends then. Missing, incomplete or conflicting membership denies login and ends that person's sessions when the signed answer arrives. There is no background directory check, so somebody who leaves a group keeps what they have until the session ends, at most 12 hours. The groups also decide over a role that was given on the page People. Remove membership at the issuer before removing a local account, or a new login can create a new account. The starting name is the first of `preferred_username`, `email` and `sub` that is present. It must be a valid, unused Skimra name. Only issuer and subject identify a returning person.

## TypeScript

`skimra api app.skim` prints the agreement as JSON. `skimra api app.skim --ts` writes one TypeScript file with no packages: a type for each `api`, and a client that reads, listens and presses. `--check client.ts` fails when that file is not what would be written now.

A changed or removed name is found when the frontend is built, if the build looks at types. Angular does. Vite and esbuild only remove the types, so run `tsc` first:

```json
"scripts": {
  "api": "skimra api app.skim --ts > src/client.ts",
  "build": "skimra api app.skim --check src/client.ts && tsc --noEmit && vite build"
}
```

With `Trips` from above. `draw`, `show` and `askToReload` are your own, and everything else has the name it has in the `api`:

```ts
const skimra = new SkimraClient();
let trips; // What is drawn now.
const stream = skimra.listen(["Trips"], {
  onData: (now) => (now.contractMismatch ? askToReload() : draw((trips = now.data.Trips))),
  onError: (error) => show(error.message),
});
// When somebody presses a button, or sends the form:
await skimra.press(trips.signups.items[0].cancel);
await skimra.send(trips.add, { name: "Kim", trip: "1" });
stream.close();
```

In React, listen in an effect and close the stream when it ends: `useSkimra` in [examples/react/src/skimra.ts](../examples/react/src/skimra.ts) is a hook for that, to copy.

When the app has `terms`, `send` also takes `{ accept: true }`.


- **`contractMismatch`** is true when the server runs another version of the api than the one the page was built for. The data can then have another form than the types say, so do not draw it. Ask the person to load the page again.
- **Buttons and forms** are the objects that the same client gave. A copy, such as `{ ...trips.add }`, or one from another client does not work.
- **A receipt** comes from `send` once. `openReceipt(code)`, `changeReceipt(code, values)` and `cancelReceipt(code)` use it.
- **Close the stream** before signing out, and open a new one after signing in.
- **In an app with `space`**, a client is for one space: `new SkimraClient({ space })`, where `space` is the eight characters after `/s/` in the address, as in `location.pathname.match(/^\/s\/([a-z0-9]{8})/)?.[1]`. A client without it can only `me()`, `start(values, { mail, accept })` and `enter(code)`, which give `{ space, code }` and `{ space }`. Then go to `/s/<space>`, or make a new client. `values` has a type of its own, and `KEEP_DAYS` says how long a space is kept after its last change. A stream ends for good when the space is removed, with an error of status 404.
- **`setup`** chooses the first password, and only works in a page that Skimra serves. The link that `skimra user` prints leads to Skimra's own page for it, also with `--site`, so most frontends need nothing of their own.
- **In Node** the file runs as it is, in a package with `"type": "module"`.
