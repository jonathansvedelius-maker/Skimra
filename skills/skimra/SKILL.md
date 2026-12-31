---
name: skimra
description: Write and change apps in the Skimra language (.skim). Use when a .skim file is created, changed or debugged.
---

# Skimra

## Workflow

1. Change only the declarations the task is about.
2. Run `skimra check <file> --json`. Fix by `code`, `line` and `hint`.
3. Write what the task should do as steps in `<file>.json` (see Testing) and run `skimra test <file> --json`. When a step differs, correct the app. Change a step only when it asked for the wrong thing.
4. Run `skimra diff <file> --only "screen Open"` with the names the task is about.
5. Run `skimra contract <file> --from git`. If it says MORE or CHANGED (MER or ÄNDRAT in an app in Swedish), show it to the person as it is written and ask. Never run `--accept` yourself: it means that a person has read it.

Never write `public`, a new purpose, more `uses` or `to log` just to get rid of a P error. Those decisions belong to the person. Ask.

## The whole language

```skimra
app Tickets

theme { color "#17604b" font sans density normal }

data Ticket {
  title: public Text
  name: Text
  count: Int = 1
  done: Bool = false
  keep 365 days
}

purpose Contact {
  reason "Call the person who reported the problem"
  basis "Agreement with the customer"
  uses Ticket.name
}

fn row(title: Text, count: Int) -> Text {
  if count > 1 { return title + " (several)" }
  return title
}

fn track(title: Text) uses log {
  log("Done: " + title)
}

screen Open for Contact {
  heading "Tickets"
  form Ticket "Add"
  list Ticket where not done empty "No open tickets." {
    text row(title, count)
    text name
    button "More" { count = count + 1 }
    button "Done" {
      done = true
      track(title)
    }
    if count > 5 {
      button "Delete" { remove }
    }
  }
}
```

## Texts and looks

```skimra
app WorkDay "Arbetsdag"
language "sv"
theme { design aquilora }
roles Organiser "Arrangör", Crew "Funktionär"
screen Schedule "Spelschema" who anyone { ... }
```

- Code is in English. The text after a name is what people see, for the app, roles, data, screens and fields. In an app in Swedish, give each data one in the plural, `data Child "Barn"`: whoever approves a change reads it.
- `language` is `"en"` or `"sv"`. It sets the texts that Skimra shows itself, such as Save and error messages.
- `design aquilora` gives the Aquilora design system with a menu, cards and a light and dark mode. Leave out color and font then.
- The first `heading` is the title of the screen. Each later one starts a new part.
- `warning "Referee missing"` shows a text that needs attention. Use `text` for what is normal.
- A button that removes records has to be pressed twice. That is built in, so never write a question about it.

## Fields

```skimra
data Loan as loan {
  book: Book where not lost
  borrower "Borrowed by": Text
  note: optional Text
  level: public Choice("Child", "Adult")
  back "Back by": Date
  returned: Bool = false
  unique book, back "This book is already booked that day."
  check back > today "Choose a day after today."
  keep 365 days
}
```

- `public` and `personal` come right after the colon: `note: public optional Text`.
- Types: `Text`, `Int`, `Decimal(2)`, `Bool`, `Date`, `Time`, `Image`, `File`, `Person`, `Choice("A", "B")`, `Choices("A", "B")` and another data declaration, which is a link.
- `name "Label": Type` sets what the person sees. Without it the label is the name with spaces, so write a label only when it says something else.
- A form inside `if` can only be used while the condition holds.
- `form` shows fields without a default value. All are required, except `optional` ones (Text, Date, Time, Image, File and links).
- A field with a default must be changed by some button. Otherwise it is stopped (S019). `= me` is the exception.
- A Choice is compared and set with its text: `level == "Child"`.
- `Choices("Mon", "Tue")` holds several of them, or none. Test one with `days has "Mon"` and count them with `length(days)`. The form ticks them, and only `asks` or a field with the same choices changes them.
- A link is chosen in the form by the **first field** of the other data, or by a line `shown "{name}, {colour}"` in that data. `where` limits what can be chosen. `book.title` follows it.
- A record that another one links to cannot be removed.
- `unique day, slot where status != "Cancelled" "The slot is taken."` only compares records where the condition holds.
- `unique` and `check` always end with the message people see. They run when the record itself is saved, in every form and button. A rule that reads another record is not tested when that other record changes: `check amount <= product.stock` says nothing when the stock is lowered later.
- `as loan` names the record, for rules that look at other records of the same kind. The record that is saved is counted too. This stops two loans of one tool that share a day, in `data Loan as loan`: `check count(Loan where tool == loan.tool and starts <= loan.ends and ends >= loan.starts) <= 1 "Taken those days."`

## How long it is kept

```skimra
data Visit {
  guest: Text
  left: optional Date = none
  keep 30 days after left
}

data Member {
  name: Text
  keep until removed "They are a member until they leave"
}
```

- Every `data` with a protected field, or with `steps` in an app with `roles`, needs a `keep` line, last in it (P050). It is asked for when nothing else is wrong. Not in an app with `space`, where all of it goes with the space (E213), and not when every field is `public`.
- Ask how long it is needed, and suggest a time. If nobody can answer, choose a short one that fits the reason, and say which you chose. Never write a long time or `until removed` just to get rid of P050.
- Prefer a number of days: then nobody has to clean up. `keep 90 days` counts from when the record was made, and `keep 365 days after ended` from the Date in `ended`. An empty date keeps the record, so an optional one needs a button that sets it or removes the record (E212).
- `keep until removed "why"` is for what lasts for no known time, such as a member, a room or an allergy that must not disappear by itself. It needs a real reason (E024) and a button with `remove` that can really be reached (E212). When only the owner can press it, use days, or let a role remove it too: the record would stay when the account is gone. `receipt may cancel` is not enough, since a code can be lost. Whoever approves the app reads the reason.
- The server removes what is over by itself, with history and receipts. Adding or shortening `keep` removes what is already over at the next start. Say so before it is run on real data. Backups keep it for up to 14 days more.
- A record that others link to waits until they are gone (E212 when that can never end). When the link itself is protected, whoever sees the record notices that it waits (P018). Let a role that may see both remove it, with `until removed`. If no role may see both, stop and ask the owner: there is no form that keeps the secret.
- That a record is gone tells something. A protected date or link counts like the filter of `remove … where` (P007, P032), and one that `seen by` keeps from somebody who can notice the removal is stopped too (P018). Count from when the record was made instead, or use `until removed`. Never add to `uses` for it without asking.
- More days, or `until removed` instead of days, is MORE in the comparison. A field taken away from the app is deleted by `skimra run`.

## Steps and places

```skimra
data Entry {
  course: public Course
  owner: Person = me
  status: Choice("New", "Accepted", "Cancelled") = "New" steps {
    "New" to "Accepted", "Cancelled"
    "Accepted" to "Cancelled"
  }
  seen by owner, Office
  changed by Office
  places course.seats for each course where status != "Cancelled"
  keep 365 days
}
```

- `steps` after the first value says what a Choice may become. The server refuses all else. Write the value directly, `status = "Accepted"`, inside an `if` that leaves only values with a step there (E132), or use `asks status`, which offers only the steps there are. Every step needs a button (E135).
- Each step is stored by itself with who and when, and nothing in the app can change that. Never build such a list by hand. `history status` in a list shows it to those who may see the record. `history status with person` also shows who, and the purpose needs `uses Entry.status.person`. It is removed with the record.
- `places 12`, or a number in the record that the line is for: `places course.seats for each course`. `where` compares the record's own fields with written-out values. Those that do not fit wait in the order they came, and move up by themselves when a place is freed. Whoever leaves and comes back is last.
- Each record then has `placed` (Bool) and `waiting` (Int, the number in line, 0 for those who do not wait): `if placed { ... }`, `text "Number {waiting} in line"`, `count(Entry where course == c and placed)`. They cannot be used in rules and functions (E143).
- Reading them counts as reading every field in the `places` line. When all of those are `public`, everybody may count the places. Others never see whose they are.

## Values

- Operators: `+ - * / == != < <= > >= and or not`. No automatic conversion between types.
- `/` between two Ints drops the decimals: `minutes / 60`. Dividing by a value needs an answer for 0: `done * 100 / total else 0`.
- `Decimal(2)` is exact, for money and measures. Write the same number of decimals, `price >= 0.00`. Multiply and divide it with an Int, `price * amount` and `price / 3`. `round(price, 0)` gives an Int. Never keep money in cents.
- `%` is what is left after `/`, and needs an answer for 0 in the same way: `minutes % 60`, `turn % people else 0`.
- Put values inside a text instead of adding them: `"{title} by {author}, {count * 2} left"`. Write `\{` for a real brace.
- `now` is the time of day where the server is, as a Time. Screens that use it are drawn again every minute: `if day == today and start <= now and now < start + 30 { warning "On now" }`.
- Dates: `today`, `2026-12-24`, `date + 7`, `date - other` (days), and comparisons. An empty date is neither before nor after another.
- `year(date)`, `month(date)` and `weekday(date)` are numbers, and 1 is Monday. `week(date)` is the Monday of that week as a Date, so it is safe across New Year: `week(day) == week(today)`, `week(day) + 7`. A missing date gives 0, or `none` for `week`. A function of your own with one of these names is used instead.
- Times: `09:30`, `time + 45` and `time - 45` (minutes), `time - other` (minutes), and comparisons. A time that passes midnight is refused in a button.
- `none` is a missing date, time or link: `sent == none`, `sent = none`. A field that starts empty and is not in the form is written `sent: optional Date = none`. An empty text is `""`.
- `least(Bid.amount) else 0.00`, `most(...)` and `average(...)` give the smallest, the largest and the average. They need `else` for when there is nothing.
- `count(Data where ...)` and `sum(Data.field where ...)` work in screens, buttons and rules, but not in functions. A sum can calculate: `sum(Line.amount * Line.product.price where order == basket)`.
- `name has "tea"` finds a part of a text, `lower(name)` makes it lowercase and `length(name)` counts its characters.
- `me` is the name of the logged-in person. It needs `roles` and is always protected.

## Receivers

- `receiver Payroll "Payroll Services" { person: Text hours: Int }`. Use Text, Int, Decimal, Bool, Date or Time. A Decimal is sent as a text, `"12.50"`. No spaces yet.
- In a button, `send Payroll { person: person hours: amount }` gives every field once. A protected value or condition needs the person's approval for `uses Hours.person, Hours.amount to Payroll`. The usual ownership rules apply.
- Delivery waits for commit. Without `--connect`, dev only says what would have been sent. Keep connections and secrets outside the app and site. See [receivers](../../docs/receivers.md).

## Screens

- `list Book as shelf where ... by title empty "No books yet." { ... }`. `by title down` puts the highest first, and `by day down, slot` sorts by `slot` within each day.
- `list Member where active search name, phone, team.name by name { ... }` lets people type to see fewer rows. It finds every record that `where` allows, also beyond those shown, and each word has to be in one of the fields. What is typed stays on that page. The purpose must include protected fields that are searched. Not in a list inside another, nor on a screen `who anyone`.
- In a `list` the fields are available directly, and the whole record is called `it`. Inside `count(...)` and `sum(...)` a name means the counted record first, so use the `as` name for the outer one: `count(Loan where book == shelf)`.
- `button "Change" asks title, back` lets the person fill in those fields. A body in `{ }` is optional and runs afterwards. Names given with `let` on the screen keep what the person saw, so they hold the old values.
- `button "Remove" who Admin { remove }` shows the button only for some of the roles that see the screen.
- Fields only change in a `button` inside a `list`. `remove` deletes the record.
- Functions cannot call themselves, directly or through each other.
- `let x = ...` gives a name that cannot change. It works in screens, lists, buttons and functions.
- `phone leader`, `email leader` and `map place` show a Text that can be pressed to call, write or find on a map. Use them instead of `text` for such values. `map` opens Apple Maps with the text when it is pressed, so use it for places and not for where people live. `skimra contract` lists the lines where the text is protected.
- `open Planning "Make the schedule"` leads to another screen. The text can hold values: `open Teams "Teams ({count(Team)})"`. Everyone who sees it must be let in there (E075). Alone in its part it is a filled button, and several together are a list to choose from. `open codes "Share the link"` leads to the page with the link and codes of a space, for the role after `as`.
- Whoever is logged in starts at the first screen in the file that is not `who anyone`. Make it an overview that says what to do next, with `open` to the rest. Every other screen then gets a way back to it.
- `print "Print the schedule"` is a button that prints the screen. Inside a list it prints only that row. Menus, forms and buttons are left out on paper.
- `export Member where active by name "Download the list" who Board { name, phone, team.title }` is a button that downloads the records as a CSV file for a spreadsheet. It stands beside a list, never in one. The file has every record that `where` allows, not only those shown or searched for, so write the same `where` as the list. Label and `who` are optional. It uses the fields like showing them does, but what is downloaded has left the app: nobody can change or remove it there. `skimra contract` lists each download. Ask before you add one with protected fields.
- Not yet: AI calls, network, reading files, sorting by a calculation, more than two lists inside each other.

A list can hold another list. Name the outer record with `as`, and choose a name that is not a field in the inner data:

```skimra
list Order as basket where status == "Open" {
  text reference
  button "Send" {
    status = "Sent"
    change Product as item where count(Line where order == basket and product == item) > 0 {
      stock = stock - sum(Line.amount where order == basket and product == item)
    }
    add Event { order = it day = today }
  }
  button "Cancel" {
    remove Line where order == basket
    remove
  }
  list Line where order == basket empty "Nothing added." {
    text "{amount} x {product.name}"
  }
}
```

- `change Data where ... { field = value }` changes every record that matches, `remove Data where ...` removes them and `add Data { field = value }` creates one. They work in every button, also outside lists.
- A `change` can hold one more `change`, for example to pair teams. The inner one runs once for each record in the outer one.
- Inside `change`, names mean the record being changed. In `add`, the left side is a field of the new record and the right side means what it means around the button.
- `add` must give every field that has no default value and is not optional.
- A button does everything or nothing. All rules are tested when it is done, so one broken rule undoes the whole press.

- `photo: optional Image` accepts JPEG, PNG or WebP. `receipt: File` also accepts PDF. Up to 10 MB per file. Use `image photo` or `file receipt` in a list, `picture: image photo` in an api. Forms and `asks` upload. Only `photo == none` tests emptiness. No sorting, search, rules, export, send or import of files.

## A page of your own

Only when somebody else draws the page, in Angular or anything else. `api` says what that page gets and may do, and follows every rule for a screen:

```skimra
api Trips for Mine {
  signups: list Signup where owner == me {
    name
    trip: trip.title
    if trip.open { cancel: button { remove } }
    rename: button asks name
  }
  add: form Signup
  taken: count(Signup where placed)
}
```

- `api <Name> for <Purpose>`, `who` and `who anyone` are as on a `screen`. An app can have both, with different names.
- Everything has a name, `name: value`. A field alone is short for `starts: starts`. Give a field of a record and not the record.
- A name is used once at each level, also over the two sides of an `if` (E161). `id` and `more` are taken.
- Buttons and forms have no text. Headings, texts, links, `open`, `print`, `export`, `history`, search and `empty` belong to screens (E160).
- In an app with `space` it is for one space, at `/s/<id>/api`.
- `skimra contract` lists each api with "gives data to a page of your own". Ask before you add one.

## Login and roles

```skimra
roles Staff, Admin

purpose Contact {
  reason "Call the person who reported the problem"
  uses Ticket.name
  who Staff
}

screen Open for Contact { ... }
screen Cleanup who Admin { ... }
```

- `roles` makes the app require login. Without it there are no users.
- Every screen must say who may open it: through its purpose, or with `who` when it has no purpose. Never both.
- A protected value cannot be moved to a field that another purpose shows, unless that purpose already uses the source (P007).
- `who anyone` opens a screen without logging in. It only shows open fields and has no buttons. Ask before you use it.
- It may have forms, so that anyone can send a record in. Protected fields need `screen SignUp for Contact who anyone`, and the page then shows the reason. The data cannot ask them to choose a record, and a rule that looks at other records may only read open fields (E074).
- For sign-ups, collect into data of its own and let a role move each on with `add` and `remove`.
- Never add a role to `who` just to get rid of an error. Ask.
- For what is sensitive and seldom needed, write `open for 1 hours` (1 to 12) in its purpose. Its screens then show only the reason and a button. Whoever presses it gets in for that long, and `skimra user app.skim log` says who opened what and when. Nobody has to approve or close anything. Put what is needed all day in another purpose. It does not go with `space` or `who anyone` (E215). Never remove it or make it longer to get rid of an error. Ask.
- Users are added with `skimra user <file> add <name> <role>`, not in the code. For a substitute or a consultant add `--days 14`: the role ends by itself.
- `roles Member, Board invites Member, Board` gives Board a page People, made by Skimra: add an account and copy its link, change a role, remove, and give a new link to somebody who has never been in. Only accounts with the roles that are named, and never their own. A forgotten password is for `skimra user reset`. Ask before you add it or widen it. Not with `space` (E191).

## Records that belong to people

```skimra
data Fault {
  title: Text
  place: public Text
  owner: Person = me
  seen by owner, Board
  changed by Board
  keep 365 days
}
```

- `Person` is somebody with an account. Use it for owners, never a Text with `me`. It is shown as the name, and needs `roles` without a `space` (E090).
- `seen by` and `changed by` take roles and ways to a Person, like `team.leader`. Everybody in `changed by` must also be in `seen by` (E093).
- When one data has any of this, every data with protected fields needs `seen by` (E091). Without `changed by`, nobody may change or remove the records.
- Others only see fields marked `public`. Fields with a default value are not public here.
- Show that a record is the person's own: `list Fault where owner == me`, or `if owner == me`. A role in `seen by` needs no such condition, but then everybody on the screen or button must have that role.
- P015 is about reading, P016 about counting or listing, P017 about changing, P018 about moving a value to where more people see it, and P019 about choosing a person. Fix the condition or `who`. Never widen `seen by` or `changed by` to get rid of an error. Ask.
- `unique` and `check` may look at everybody's records. `skimra contract` lists those rules.

## Receipts for people without an account

```skimra
data Signup {
  day: public Date
  name: Text
  phone: Text
  receipt may change day, phone and cancel
  keep 90 days
}
```

- Whoever sends the form on a screen `who anyone` gets a code, shown once. With it they see what they filled in, and do what the line says: `receipt may see`, `receipt may cancel`, `receipt may change phone` or both.
- Without the line there is no receipt. Ask what people may change, and whether they may cancel.
- Name only fields that the form asks for (E151). Fields with a default are never shown to them.
- Cancelling removes the record. It cannot be allowed when other data points to it (E152).
- The page, the code and the question before cancelling are made by Skimra. Do not build them. A lost code cannot be shown again, so give a role a button that changes or removes the record.
- P030 to P032 stop what would tell them about fields they did not fill in. Change the rule or the button, never the field to `public`.

## Spaces

```skimra
app WorkDay
roles Organiser, Crew
space Event who anyone as Organiser keep 180 days
front "Plan a meeting" {
  text "Share the time and place with everyone invited."
  create "Start a meeting"
  question "Who can see it?" "Anyone with the link."
}

data Event { name: public Text }
```

- Use it when the same app serves many events, teams or households that must not see each other. Every record of the data gets a database of its own, holding everything else in the app. So never add a field to tell them apart.
- Anyone can start one, so ask before you add it.
- Optionally put `front` immediately after `days`. Give the heading, one `text`, one `create` label and zero or more `question` pairs (question then answer). All are non-empty, literal, public texts. The form moves to `/#new`. Visitors come back with their code, or open a link to look.
- The front page also has an optional e-mail address for a lost code. That is built in, so never add a field for it.
- There are no accounts. Each role has a code that people enter on the page, and whoever starts gets the one for `as`. So there is no `me` (E058) and no `skimra user`.
- The front page asks for the fields a `form` would show. They cannot be links (E073), and there must be at least one (E061).
- Inside a space there is exactly one record of the data. `list Event` shows it and its buttons change it. `remove` on it removes the space. `form Event` and `add Event` are not allowed (E072).
- `keep` is how many days a space stays after its last change, from 1 to 3650 (E071).
- A space holds at most 2,000 records of each data, and one button or form may work for 2 seconds. A button that compares every record with every other stops at that limit, and nothing it did is kept.
- A new version of the code may not remove a role that a code has been made for.
- Screens `who anyone` are what people see without a code.

## Terms

```skimra
terms "Villkor och personuppgifter" {
  "Who is responsible for the personal data, and how to reach them."
  "info@example.se"
}
```

- Use it when people without a login can send something in. They tick a box before they start a space or send a form from a screen `who anyone`, and can read the text beside it.
- Each text is a paragraph. One that is only an email address can be pressed.
- The texts are written by the person who is responsible, never invented. Ask who that is, what is kept and for how long (E016 if empty).

## Protected data (P)

- Everything typed in is protected until the field is marked `public`. That includes fields that a button `asks` for. Other fields with a default value are open unless the name is recognised, like `diagnosis`. Mark others `personal`.
- `public` means the field can never hold anything sensitive. Free text almost always can.
- A screen may only collect, read or change protected fields that its purpose lists. A screen has one purpose. Functions follow the screen that calls them.
- `reason` is required. `basis` is optional free text, for example a law or an agreement. Skimra does not judge either of them.
- Protected values are not logged unless the purpose says `to log`. Prefer `mask(x)`, which gives `•••`.
- Functions never log protected values. Do it in the button.
- Protected values cannot be stored in open fields or passed to parameters without `personal`.
- It also holds indirectly: `if name == "Anna" { log("yes") }` is stopped. So is changing an open field in a list filtered on a protected one: make the changed field `personal`. The same goes for `asks` there, and for `add` inside a `change` with such a filter.
- A button that fails sends and logs nothing. So `send` and `log` are stopped (P040, P003), wherever in the button they stand, when something protected can make it fail: a rule, a number or text that becomes too large, a choice that may be gone, or a link to what it removes. A `let` or an `if` around the button counts too, also inside `mask`: `let m = mask(a + b)` can fail. So does a function, and a protected text that is sent, because a message can become too large.
- `remove Data where` with a protected filter is only allowed when every screen that shows, counts or lets people choose those records may use the fields in the filter (P007). How many records are left then tells something too, so `count` and `sum` of that data are protected in the whole app.
- The same goes for a button or form inside a protected `if` or `list ... where`, when it adds or removes records. To remove or `asks` what is your own, `list Data where owner == me`, is fine, if `owner: Person = me` and nothing else is ever stored in it. It covers only the record itself, not other records and not `else`.
- A link with a protected field in its `where` must be protected too, and every purpose that uses the link needs that field (P007): what was chosen tells about it.
- Dates and links that people fill in are protected like texts. A link to a record is only as open as the link itself. Removing a record tells whether others point to it, so the purpose must include those links.

## Testing

`skimra test tickets.skim` runs `tickets.json` against a server and an empty database of its own. It is a list of steps, run in order:

```json
[
  ["refuse", "Ticket", { "title": "", "name": "Eva" }, "Fill in"],
  ["add", "Ticket", { "title": "Broken lamp", "name": "Eva" }],
  ["press", "Open", "Broken lamp", "Done"],
  ["not", "Open", "Broken lamp"],
  ["log", "Done: Broken lamp"]
]
```

- Screens, data and buttons are named as in the code. A button is named by its text, a record to choose by what people see. Values are texts, except `true` and `false`, a list for Choices, `{"days": ["Mon"]}`, and a file in the folder of the steps, `{"photo": {"file": "lamp.png"}}`. A row is a text that only it has, `"Emma | Lent"` over several texts in it, or `null` when there is only one such button. A step that could mean several rows fails.
- Forms: `add Data {values}`, `refuse Data {values} message`.
- Buttons: `press Screen row button`, `stop Screen row button message`, and `{values}` when the button `asks` (after the message in `stop`). `missing Screen row button` for a button, download or file that this user must not have.
- `not` also counts what can be chosen in a form. To test that something left a list, `see` what the list says instead.
- What is shown: `see Screen text...`, `not Screen text...`, `search Screen text`, `download Screen label text...`, `opens Screen row label` for a picture or file, `absent Screen`, `log line` for what the last action logged.
- Who: `as name Role` for another person, who is made the first time. `visitor` without login.
- Receipts: `receipt name` after the form, then `sent name text...`, `alter name {values} message?`, `cancel name`, `lapsed name`.
- Spaces: `start name {values}`, `unstarted {values} message`, `gone`.
- An `api`: `gives Api text...`, `hides Api text...`, `do Api row path {values}?`, `deny Api row path {values} message`.
- The clock starts as the real one. `later "30 days"` moves it forward, also `"2 hours"`, `"5 minutes"`, `"2099-05-01"` (at noon) or `"2099-05-01 09:30"`. Put `["later", "2099-05-01"]` first when the app uses `today` or `now`, and write dates around it. What `keep` says is over is then gone.
- Test what must not be possible too: as a person without the role, and with a value that a rule stops.

## Slop (S)

These are errors, not warnings:

- Comments other than `// why: <reason>` on one line, at most 100 characters.
- Unused functions, variables, data and fields. Code after `return`.
- Purposes that allow more than the app uses.
- Two functions with the same content, or one that only passes on.
- A label that repeats the name, a text that only holds another text, a field with a default that never changes.
- Empty blocks, constant conditions, `== true`, `not not`.
- Emojis in text.
- `diff`: changes outside `--only` and declarations that are almost entirely rewritten.
