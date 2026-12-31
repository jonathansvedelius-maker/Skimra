# What a complete Skimra has

Decided on 2026-12-29. Skimra is complete, and can be called 1.0, when somebody can run the whole backend for data about people with it, without leaving the language for something ordinary. This is the list, the syntax and how each part keeps the promise. When a part is built, [language.md](language.md) and [SKILL.md](../skills/skimra/SKILL.md) say what is true, and this file only why.

What is chosen away stays away: packages, JavaScript inside an app, and a database that other programs write to.

Three rules hold for every part:

- **What gives somebody more is in the `.skim` file**, and `skimra contract` says it in plain words. What only belongs to one installation, like an address or a secret, is in a file beside it that is never in the repository.
- **Both locks.** The compiler stops it, and the server tests it again.
- **The search for leaks learns it**, or README.md says that it does not.

## 1. Logging in with an account that people already have

`skimra run … --login login.json` (and `dev`) lets people use OpenID Connect, such as Microsoft Entra ID, Google or Keycloak:

```json
{ "label": "Microsoft", "issuer": "https://login.microsoftonline.com/<tenant>/v2.0", "client": "…", "secretFile": "login.secret",
  "passwords": false, "groups": { "<group id>": "Staff" } }
```

- Authorization code with PKCE, `state` and `nonce`. The server fetches the keys of the issuer and tests signature, issuer, audience and time. Nothing from the issuer reaches the page or the log.
- **An account is tied to `issuer` and `sub`, never to an e-mail address or a name**, because those can change hands. The link from `skimra user add` is opened once and offers "Continue with Microsoft". That ties the account.
- `groups` is optional. Then whoever is in a group gets an account and its role the first time, and the role is read again at every login. Someone in no group, or in groups with different roles, is refused. A name that is taken is refused, and never joined with the account that has it.
- `passwords: false` turns off Skimra's own passwords.
- Roles are still in the app. `groups` can only name roles that the app has.

## 2. Somebody in the app can invite others

```skimra
roles Member, Board invites Member, Board
```

Whoever has the role gets a page called People, made by Skimra: add an account and copy its link, change a role, remove, and give a new link to somebody who has never been in. A new link to an account in use would let them read what is only that person's, so that stays with whoever runs the app. Only accounts with the roles that are named, only to those roles, and never their own account. The last account that can invite cannot be removed there. `skimra contract` says who may let others in, and a role added after `invites` is MORE. Without `invites`, `skimra user` is the only way, as now.

## 3. Sending to other systems

```skimra
receiver Payroll "Löneföretaget AB" {
  person: Text
  hours: Int
}

purpose Pay {
  reason "Pay for the hours"
  uses Hours.person, Hours.amount to Payroll
  who Leader
}

screen Month for Pay {
  list Hours where not sent empty "Nothing to send." {
    text person
    button "Send" { send Payroll { person: person hours: amount } sent = true }
  }
}
```

- A receiver has a name for people, and fields. `send` works in buttons, gives every field, and is stored in the same transaction as everything else in the button. It is delivered afterwards. If the button is undone, nothing is sent.
- A protected value may only be sent when the purpose says `to <Receiver>`, exactly as `to log`. That something is sent at all tells about the conditions around it, like a log line does.
- **Nothing comes back into the app.** The answer is only counted as delivered or not, so another system cannot decide what is shown.
- The address and the secrets are in `connections.json` for `--connect`: `{ "Payroll": { "url": "https://…", "headersFile": "payroll.secret", "body": { … } } }`. Only `https`. `body` is optional and says how the other system wants it, where `"{person}"` stands for the field. That is enough for services that send mail.
- What waits is encrypted and removed when it is delivered. It is tried again for a limited time, with the same key each time so that the receiver can know it is the same. `skimra sent <file>` shows what waits or failed, without the contents, and can try again or remove it.
- `skimra dev` without `--connect` sends nothing and says that it would have.
- Another system that wants to read or write uses an account of its own and an [`api`](api.md).

## 4. Moving in old data

`skimra import <app.skim> <Data> <table.csv> [--try] [--map names.json] [--space <id>]` puts a spreadsheet in the app.

- Columns are found by the name or label of the field. A column that is not known, or a field without a column that needs one, is an error. A field with a default, or an `optional` one, needs no column.
- A Bool is `true` or `false`, `yes` or `no`, or `ja` or `nej`. A Date is `2027-05-01`. Several choices stand in one cell with commas between them.
- When the app has changed since `skimra run` started it last, start it that way first. Otherwise the import would be the first to use a version that nobody has approved.
- Every value and every rule is tested like in a form. Everything goes in, or nothing. `--try` tests and puts nothing in.
- A link is found by what the record is shown as, and has to match exactly one. A Person is found by the name of the account.
- The app has to be stopped, and a copy of the database is made first. At most 200,000 rows and 100 MB at a time.
- An error says row and column and which rule, never the protected value.
- Fields with a default can have a column too. A Choice with steps starts at the value that is given, and its history says that it was imported.

## 5. Testing an app

`skimra test <app.skim> [<steps.json>]` runs the steps that [apps/README.md](../apps/README.md) describes against a server and an empty database of its own, and says what differed. Without a file it takes the one with the same name. Steps can send files and move the clock forward, so that `today`, `now` and `keep` are tested too. The clock is moved by a file that only `skimra test` has.

## 6. Files

```skimra
data Fault { photo: optional Image receipt: File }
```

- `Image` is JPEG, PNG or WebP, and `File` is also PDF. At most 10 MB. The contents decide, not the name.
- A file is a field like others: protected unless `public`, seen by those who may see the record, encrypted on the disk, in the copies, and gone when the record is.
- `image photo` shows it, and `file receipt` gives a link. The server tests each request again. A file is never opened as a page of the app, and where a picture was taken is removed from it.

## 7. Nothing is kept longer than it should be

```skimra
data Entry { … ended: Date keep 365 days after ended }
```

- The record is removed when the time is over, also while nobody uses the app. `after` takes a Date of the record, and without one nothing is removed. `keep 90 days` counts from when it was made.
- A record that others link to waits until they are gone. `skimra check` says when that can never happen.
- Data with a protected field has to say how long it is kept (P050). `keep until removed "why"` is for what no time can be set for: then something in the app has to remove it, and whoever approves reads why. An app with `space` needs neither.
- `skimra contract` says for each data how long it is kept. Longer is MORE, and so is `until removed` instead of a number of days.
- `skimra person <app.skim> <name>` writes all that is stored about somebody with an account, for the day they ask.
- A field that was removed from the app is also removed from the database, when `skimra run` is approved.

## 8. Values that everyday apps need

- `Decimal(2)` is an exact number with that many decimals, at most 6: `price: Decimal(2)`, `12.50`. `+`, `-` and comparisons need the same number of decimals. Times an Int keeps them. `round(value, 0)` changes how many, and halves go away from zero. `/` needs `else`, as before.
- `Choices("Mon", "Tue")` holds any number of them. `days has "Mon"`, and `asks` and `form` show boxes to tick.
- `length(text)`, `lower(text)` and `text has "part"`. `least`, `most` and `average` work like `sum`: `most(Bid.amount where item == i) else 0`.

## 9. The rest

- An `api` in an app with `space`.
- The limit of 100 forms an hour from people without an account can be raised by whoever runs the app.
- One run through everything by somebody who has only the documentation, an independent review, and a description that says exactly this. Then the version is 1.0 and the promise in [language.md](language.md#6-how-old-apps-keep-working) starts, when the owner says so.
