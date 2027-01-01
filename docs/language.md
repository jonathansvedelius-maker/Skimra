# The Skimra language

This describes the compiler and server in version 0.1.0. It covers source programs,
not the command line or upgrades of existing databases. Start with an empty
store. Acceptance means that `skimra::compile` returns a program. It does
not imply that every input, query or change will succeed.

Each `skimra` block is a complete accepted program. In the following
`reject` block each line is a separate example. Replace the unique text
on the left of `=>` with the right side (DELETE means nothing). The code
before the bar must occur among the errors. Run `cargo test --test description`.
The test checks compilation and the code index, not the claims about execution.

## 1. Source and grammar

Read UTF-8. Drop one initial U+FEFF. Reject Unicode controls except tab,
LF and CR in CRLF. Also reject these hex code points, even in comments
and strings: AD, 61C, 200B, 200E–200F, 2028–202E, 2060–2064, 2066–2069,
FEFF and E0000–E007F. Count lines from 1 at LF and columns from 1 in
Unicode scalar values. Skip Unicode whitespace. `//` consumes to LF.
Trim the part after the slashes. It must start with `why:`, have a
nonblank reason and fit in 100 scalar values including the prefix.
Two consecutive lines may not both contain comments.

An ID starts with a Rust Unicode alphabetic character. Continue greedily
with Unicode alphanumerics or underscores. Spelling is case sensitive.
NAME is ID except `true false not and or let if else return remove it log
mask personal public me today now none anyone`. Other words are contextual.
At an ASCII digit try DATE (dddd-dd-dd), TIME (dd:dd), then INT (one or
more ASCII digits). Neither special shape can be followed by another digit.
Reject a matching but invalid date or time. Leading zeros are decimal.
Take two-character symbols before single ones. All symbols occur below.

STR uses double quotes on one line. Decode `\n`, `\"`, `\\` and `\{`
as LF, quote, backslash and left brace. No other escapes. A right brace
alone is ordinary. An unescaped left brace makes the token a TEMPLATE.
Read through the next right brace outside double quotes, skipping escaped
characters inside quotes. Scan the contents again. Require one complete
expression, no comments. Repeat for each insertion. No normalization
of source text.

In this EBNF single quotes mark literal tokens, a space joins parts,
`|` separates alternatives, parentheses group, `?` means zero or one,
`*` zero or more and `+` one or more. A new production starts at the
left margin. Uppercase names are the tokens above. Read to end of input.
The examples after each group exercise its productions.

### File, roles and spaces

```ebnf
file = 'app' NAME STR? declaration*
declaration = 'language' STR | 'theme' '{' setting* '}' | roles | space
            | 'terms' STR '{' STR+ '}' | data | purpose | function | screen
            | api | receiver
setting = 'color' STR | 'font' ('sans' | 'serif' | 'mono')
        | 'density' ('normal' | 'compact') | 'design' 'aquilora'
roles = 'roles' role (',' role)*
role = NAME STR? ('invites' NAME (',' NAME)*)?
space = 'space' NAME 'who' 'anyone' 'as' NAME 'keep' INT 'days' front?
front = 'front' STR '{' 'text' STR 'create' STR ('question' STR STR)* '}'
```

```skimra
app Fair "Local fair"
language "en"
theme { color "#123abc" font serif density compact }
roles Host "Coordinator", Guest
space Hall who anyone as Host keep 30 days
front "Fairs" { text "Set up a fair." create "Start" question "Cost?" "Free." }
terms "Use" { "Enter only the venue." }
data Hall { venue: public Text }
screen Home who Host { open codes "Invite" }
screen Details who Guest { list Hall { text venue } }
```

```reject
E010 | app Fair => Fair
E011 | language "en" => language "en" language "sv"
E014 | "#123abc" => "blue"
E012 | roles Host => roles me
E071 | 30 days => 0 days
E016 | "Fairs" => ""
E016 | "Use" => ""
```

`invites` lists the roles that a role may let in. A name in the list that is
itself followed by `invites` is the next role, so `roles A invites B, C
invites B, C` declares A and C as inviters. Every other name in the list is
only invited, so a role that lets nobody in is declared before the roles that
do. Every invited name is a role of
the app (E190), written once. An app with space has no invites (E191).

```skimra
app Members
roles Member, Leader invites Member, Board "Styrelse" invites Member, Leader, Board
data Note { title: public Text }
screen Notes who Member, Leader, Board { form Note list Note { text title } }
```

```reject
E190 | Leader invites Member => Leader invites Guest
E021 | Leader invites Member => Leader invites Member, Member
E191 | screen Notes who Member, Leader, Board { form Note => space Note who anyone as Board keep 30 days screen Notes who Member, Leader, Board {
```

Each of language, theme, roles, space and terms occurs at most once.
Language is en (default) or sv. It sets built-in messages and collation.
Theme defaults to plain design, sans font and normal density. Color
is # and six ASCII hex digits. It sets the accent. Compact changes
spacing. The aquilora design adds a top bar, menu and theme switch.
Later settings replace earlier ones of the same kind. Front and terms
strings must be nonblank. Require at least one screen or api. Declarations may
refer forward. Check distinct names within each of data, purposes,
functions and roles separately, within screens and apis together, and
fields per data. Fold ASCII
case for these duplicate checks only. Screen names codes, enter, login
and new are taken. App, role, data, screen and field labels must be nonblank
and differ from the automatic label (uppercase first character, replace
subsequent underscores with spaces). A data label is what the report about
a change calls the records, and the message when one cannot be removed
because another uses it.

### Storage and purposes

```ebnf
data = 'data' NAME STR? alias? '{' (field | rule | 'shown' expr | audience
      | places | receipt | keep)* '}'
alias = 'as' NAME
field = NAME STR? ':' ('public' | 'personal')? 'optional'? (base | choice) filter? ('=' expr)? steps?
steps = 'steps' '{' (STR 'to' STR (',' STR)*)+ '}'
places = 'places' expr ('for' 'each' names)? filter?
receipt = 'receipt' 'may' ('see' | 'cancel' | 'change' names ('and' 'cancel')?)
keep = 'keep' (INT 'days' ('after' NAME)? | 'until' 'removed' STR)
base = ID | 'Decimal' '(' INT ')'
choice = ('Choice' | 'Choices') '(' STR (',' STR)* ')'
filter = 'where' expr
rule = 'unique' names filter? STR | 'check' expr STR
audience = ('seen' | 'changed') 'by' paths
paths = NAME ('.' NAME)* (',' NAME ('.' NAME)*)*
names = NAME (',' NAME)*
purpose = 'purpose' NAME '{' ('reason' STR | 'basis' STR | 'who' names
        | 'uses' use (',' use)* | 'open' 'for' INT 'hours'
        | 'to' ('log' | NAME))* '}'
receiver = 'receiver' NAME STR '{' (NAME ':' base)+ '}'
use = NAME '.' NAME ('.' 'person')?
```

```skimra
app Rooms
roles Staff
data Room { title: public Text shown "Room {title}" }
data Booking as b {
  room: Room where title != ""
  kind "Visit": Choice("Tour", "Talk")
  note: optional Text
  owner: Person = me
  seen by owner, Staff
  changed by Staff
  unique room, kind where kind == "Tour" "Already booked."
  check b.note != "-" "Leave the note empty instead."
  keep 365 days
}
purpose Book {
  reason "Arrange visits to rooms" basis "Request"
  uses Booking.room, Booking.kind, Booking.note, Booking.owner who Staff
}
screen Desk for Book {
  form Room form Booking "Book"
  list Booking { text room.title text kind text note text owner }
}
```

```reject
E021 | title: public Text => title: public Text Title: Int
E021 | as b => as note
E015 | note: optional => note: public personal optional
E063 | "Tour", "Talk" => "Tour", "tour"
E066 | note: optional Text => note: optional Text where kind == "Tour"
E067 | "Already booked." => ""
E092 | seen by owner => seen by kind
E092 | seen by owner => seen by room.title
E027 | who Staff => who Missing
E024 | "Arrange visits to rooms" => "Book"
P006 | Booking.note, => DELETE
P050 | keep 365 days => DELETE
```

A colon or STR after check or unique starts a field. Otherwise read a
rule. Recognize shown only before a TEMPLATE, seen and changed only
before by, each at most once. Require a field. A shown expression needs
an incoming link. In purposes, later reason, basis and who replace earlier
ones. Uses and destinations accumulate.

A record with `keep` is removed when the time is over, also while nobody
uses the app. `keep N days` counts from the day it was made, and `keep N
days after field` from the Date in that field. It goes when more than N
days have passed since then, by the date of the server. An empty date keeps
it. N is 1–3,650 (E210) and the field a Date (E211). A record that others
link to waits until they are gone, and records that only link to each other
go together. It is an error when nothing can ever set the date, when it can
be left empty and nothing sets it or removes the record later, or when the
records that link to it can never be removed or changed (E212), and on the
data of a space, which has its own keep (E213).

`keep until removed "why"` says that no time can be set and that somebody
removes the record. It needs at least ten characters of why, with some
letters in them (E024), and a `remove` for the records, which nothing that
stays for ever may point to (E212). A receipt that may cancel is not enough,
since its code can be lost. A `remove` does not count when the conditions around
it contradict each other about one Int, Bool or Choice field, such as `size > 5`
and `size < 6`. Everything else counts as possible, also what two fields say
together. Nor is it enough that only the person named in the record can remove
it, since it stays when that account is gone: somebody else has to be able to
remove it, or to give it to another person. In an app with space nothing is kept until it is removed,
since all of it goes with the space (E213).

Data with a protected field must say one or the other (P050), and so must
data with `steps` in an app with roles, since the history keeps who took each
step. An app with space is the exception. An earlier version that is compared
with a new one may lack it. This is asked when the program has no other errors, because
it depends on which fields are protected in the end. Data where every field
is open needs no `keep`. From a number of days to `until removed` is MORE in
the comparison, and the reason is shown to whoever approves.

```skimra
app Stays
data Room { title: public Text keep 90 days }
data Visit {
  room: public Room
  guest: public Text
  left: optional Date = none
  keep 30 days after left
}
screen S {
  form Room
  form Visit
  list Room { text title }
  list Visit { text guest text room.title button "Left" { left = today } }
}
```

```reject
E210 | 90 days => 0 days
E053 | after left => after gone
E211 | after left => after guest
E212 | button "Left" { left = today } => text left
E212 | keep 30 days after left => DELETE
```

```skimra
app Members
data Member {
  name: Text
  keep until removed "They are a member until they leave"
}
purpose Reach { reason "Reach those who are members" uses Member.name }
screen S for Reach {
  form Member
  list Member { text name button "Has left" { remove } }
}
```

```reject
P050 | keep until removed "They are a member until they leave" => DELETE
E212 | button "Has left" { remove } => if false { button "Has left" { remove } }
E024 | "They are a member until they leave" => "Members"
E212 | button "Has left" { remove } => DELETE
```

The server removes what is over when it starts and every hour, in small
steps, with all that the `remove` of a button takes with the record: its
history, receipt and place in line. Removal by time runs no rules. In an app
with space it works in each space and does not count as a change to it.
Records from before `keep` without `after` was added count from when that
version first ran. A shorter time removes what is already over.

A record being gone tells what decided it. A protected `after` field, a
protected link to the record and what has chosen which of those links exist
count like the filter of a `remove … where`: every screen that shows or
counts the data needs them in its purpose (P007), and they may not decide
about a record with a receipt (P032). A button that removes what such a
record points to needs them too, because it only works when that one is gone
(P006).

E212 also follows the links on: what something points to can only go when
that, and all that points to it in its turn, can go or point elsewhere.

Three things are stopped also for a field that only `seen by` keeps from
others. Whoever has a receipt never sees such a field, unless they filled it
in, so it may not decide when their record goes (P032). Records that belong
to people stand in one line when the data has `places`: whoever waits behind
moves up when one goes, so it may not decide that either (P007). And others
than those in `seen by` can notice that a record is gone when a screen shows
them something public in it. Then neither such a date nor a link that makes
the record wait may decide (P018).

```skimra
app Loans
roles Staff, Boss
data Loan {
  item: public Text
  back: Date = today
  seen by Staff, Boss
  changed by Staff, Boss
  keep 1 days after back
}
screen Loans who Staff, Boss { form Loan list Loan { text item text back } }
screen Items who Staff, Boss { list Loan { text item } }
```

```reject
P018 | screen Items who Staff, Boss => screen Items who anyone
```

### Screens and actions

```ebnf
screen = 'screen' NAME STR? ('for' NAME)? ('who' ('anyone' | names))? view
view = '{' element* '}'
element = ('image' | 'file') NAME
        | ('heading' | 'text' | 'warning' | 'phone' | 'email' | 'map') expr
        | 'open' NAME expr | 'print' STR? | 'form' NAME STR?
        | 'history' NAME ('with' 'person')?
        | binding | branch | list | export | button
binding = 'let' NAME '=' expr
branch = 'if' expr view ('else' (branch | view))?
list = 'list' selection ('search' paths)? order? ('empty' STR)? view
selection = NAME alias? filter?
order = 'by' NAME 'down'? (',' NAME 'down'?)*
export = 'export' selection order? STR? ('who' names)? '{' paths '}'
button = 'button' expr ('asks' names)? ('who' names)? block?
block = '{' statement* '}'
statement = binding | test | 'return' expr? | ID '=' expr | call
          | 'remove' selection? | 'change' selection block
          | 'add' NAME '{' (NAME '=' expr)* '}'
          | 'send' NAME '{' (NAME ':' expr)+ '}'
test = 'if' expr block ('else' (test | block))?
```

```skimra
app Scores
roles Ref, Coach
data Game { court: public Text points: Int = 0 }
screen Start who Ref, Coach {
  heading "Games"
  open Help "Contact"
  form Game
  export Game by points down "Results" who Ref { court, points }
  list Game where points >= 0 search court by points down, court empty "No games" {
    let n = points
    if n > 9 { warning court } else { text court }
    button "Score" who Ref { if points < 20 { points = points + 1 } }
    button "Edit" asks court
    button "Drop" { remove }
  }
  button "Reset" { change Game where points > 0 { points = 0 } }
  button "Practice" { add Game { court = "Practice" } }
  button "Clear" { remove Game where court == "Practice" }
}
screen Help who Ref, Coach { phone "123" email "a@example.org" map "Hall" print }
```

```reject
E026 | Start who Ref, Coach => Start
E010 | form Game => show Game
E075 | open Help => open Start
E021 | let n => let court
S031 | if n > 9 => if 10 > 9
E060 | let n => form Game let n
E053 | search court => search court, missingFlag
E054 | points >= => missing >=
E053 | by points down, court => by missing
E106 | { court, points } => { court, court }
E053 | asks court => asks missing
S030 | { points = 0 } => {}
E069 | court = "Practice" => DELETE
E037 | { remove } => { return }
```

A button without asks must have a block. Return omits its value only
immediately before `}`. After remove, take a selection only if the next
word is a NAME other than add or change and is not followed by `=` or
`(`. Treat add and change as commands only before an ID.

### Apis

```ebnf
api = 'api' NAME ('for' NAME)? ('who' ('anyone' | names))? gives
gives = '{' entry* '}'
entry = NAME ':' (('image' | 'file') NAME | listed | 'form' NAME | pressed | expr) | NAME
      | 'me' | 'today' | 'now'
      | binding | 'if' expr gives ('else' ('if' expr gives | gives))?
listed = 'list' selection order? gives
pressed = 'button' ('asks' names)? ('who' names)? block?
```

```skimra
app Outings
roles Guest, Leader
data Outing { title: public Text starts: public Date open: Bool = true changed by Leader }
data Seat {
  outing: Outing
  name: Text
  owner: Person = me
  seen by owner, Leader
  changed by owner, Leader
  keep 365 days
}
purpose Mine {
  reason "Let people handle their seats"
  uses Seat.outing, Seat.name, Seat.owner
  who Guest
}
screen Plan who Leader {
  form Outing "Add"
  list Outing { text title button "Close" { open = false } }
}
api Seats for Mine {
  me
  seats: list Seat where owner == me {
    name
    title: outing.title
    if outing.open { cancel: button { remove } }
    rename: button asks name
  }
  add: form Seat
}
api Front who anyone {
  outings: list Outing where open by starts { title starts }
  number: count(Outing where open)
}
```

```reject
E160 | title: outing.title => text "{outing.title}"
E160 | cancel: button { => cancel: button "Cancel" {
E160 | add: form Seat => form Seat
E160 | where open by starts { => where open search title by starts {
E161 | title: outing.title => name: outing.title
E161 | number: => outings:
E161 | title starts } => id: title starts }
E021 | api Front => api Plan
E075 | form Outing "Add" => open Seats "Seats"
P006 | title starts } => title starts seats: count(Seat) of: list Seat { name } }
E029 | title starts } => title starts gone: button { remove } }
```

An api gives data to a page that Skimra does not draw, and takes what
that page sends. [api.md](api.md) is the agreement with such a page.
Every static rule for a screen holds for an api, and the word screen in
a rule covers both unless apis are named. A value counts as shown, and
what a button asks for as typed in. Only these differ:

- Each value, list, button and form has a name. A NAME alone stands for
  itself, `starts: starts`, and so do me, today and now. A value is an
  expression of a type other than a record. Names at one level must
  differ, with case, also between the two arms of an if. Lists begin a
  new level. The names id and more are taken.
- After the colon, list, form and button begin these when a name, a text
  or `{` follows. Otherwise they are fields. Write `it.list` when in
  doubt. The word api is reserved only where a declaration can start.
- Heading, text, warning, phone, email, map, open, print, export, history,
  search, empty and the texts of forms and buttons belong to screens.
- Open cannot lead to an api. In an app with a space an api is for one
  space, as a screen is.

Text, Date, Time and Choice values are strings, Int is a number and Bool
a truth value. A Person is the name. A missing date or time, an empty
Text or Person from an optional field, any value through an optional link
that is empty and an unsafe integer are null. A list gives its records
with internal IDs, and whether there are more. A form or button is there
only when it may be used. The server never gives an api to its own pages
or a screen to others, and accepts a button or a form of an api only
through that api. It repeats every test that it makes for a screen.

### Functions and values

```ebnf
function = 'fn' NAME '(' (param (',' param)*)? ')' ('->' type)? ('uses' 'log')? block
param = NAME ':' type
type = 'personal'? base
expr = conjunction ('or' conjunction)*
conjunction = negation ('and' negation)*
negation = 'not' negation | comparison
comparison = addition (('==' | '!=' | '<' | '<=' | '>' | '>=' | 'has') addition)*
addition = product (('+' | '-') product)*
product = unary (('*' unary) | (('/' | '%') unary ('else' unary)?))*
unary = '-' unary | primary ('.' ID)*
primary = STR | TEMPLATE | INT | DECIMAL | DATE | TIME | 'true' | 'false'
        | ID | '(' expr ')' | call | fold
call = ID '(' (expr (',' expr)*)? ')'
fold = 'count' '(' NAME filter? ')' | 'sum' '(' expr filter? ')'
     | ('least' | 'most' | 'average') '(' expr filter? ')' 'else' unary
```

```skimra
app Numbers
data Row { size: public Int }
fn half(x: Int, y: Int) -> Int {
  if not (x < 0 or y < 0) and x != y { return (x + 1) * 2 / y else -1 }
  return x % 2
}
fn report(x: Int) uses log { log("Value {x}") }
screen Totals {
  form Row
  text count(Row where size > 1)
  text sum(Row.size)
  list Row { button "Show" { report(half(size, 2)) } }
  text 2024-02-29 text 23:59 text false
}
```

```reject
E012 | fn half => fn sum
E021 | y: Int => x: Int
E030 | x: Int, => x: Number,
E050 | text false => text false or 1
E050 | and x != y => and x
S033 | not ( => not not (
E050 | x != y => x != "2"
E050 | x + 1 => x + "1"
E065 | else -1 => DELETE
E050 | -1 => -true
E006 | 2024-02-29 => 2023-02-29
E008 | 23:59 => 24:00
E003 | 23:59 => 9007199254740992
E056 | half(size, 2) => half(size)
E010 | sum(Row.size) => sum(1)
E041 | uses log => DELETE
S031 | if not (x < 0 or y < 0) and x != y => if true
```

Binary operators associate left. A fallback binds to its division or
remainder before another product operator. Prefer booleans to names,
calls to bare names before `(`, and folds to ordinary calls. No fold can
name a function. For all but count find the first name by
descending through dot receivers, unary minus, binary operands left
then right and call arguments in order. Ignore fallback arms and all
other forms. This name selects the data. Parser depth is at most 100.
Charge one for each generic block (including terms and add), expression
entry, recursive operator operand, unary minus and else-if descent.
An insertion inherits depth. Each precedence-climbing loop accepts at
most 500 operators (recurse on the right at strictly higher precedence).


## 2. Values and static checks

A field, parameter or result type is Text, Int, Decimal(n), Bool, Date,
Time, Person or the name of a data declaration. The first six spellings
take precedence. Choices is field syntax too, for several values of a
list. Declaring data named Person makes Person a normal record type
everywhere. Choice is field syntax for restricted Text. A function without
an arrow has no value. There are no implicit numeric or string conversions.

* Int spans −9,007,199,254,740,991 through 9,007,199,254,740,991.
  Use binary64 with safe-integer checks after negation, addition,
  subtraction and multiplication. Normalize negative zero to zero.
  Division truncates toward zero. Remainder has the dividend's sign.
  Without else the divisor must be an integer literal other than zero,
  with or without a minus, after dropping parentheses. Otherwise require
  else, even when the divisor is nonzero. Use the fallback only at zero.
  A constant divisor with else is rejected.
* Decimal(n) is an exact number with n decimals, 1 to 6 (E200). It is kept
  as a whole number of the smallest part, within the range of Int, so
  Decimal(2) reaches 90,071,992,547,409.91. A literal has a digit on both
  sides of the point, and its type is the number of decimals written: 12.50
  is a Decimal(2), and more than six is E201. Different n do not mix.
  Add, subtract and order two of the same n. Multiply with an Int on either
  side, and divide by an Int under the rules for zero above. Two Decimals
  are never multiplied or divided, and `%` is for Int only. Division rounds
  to n decimals, halves away from zero. `round(value, m)` with a written m
  from 0 to 6 (E202) rounds in the same way to Decimal(m), and to Int when
  m is 0. All n decimals are shown, with a comma in a Swedish app. Forms
  take fewer decimals but refuse more, and a comma only in a Swedish app.
  An api and a receiver have it as a text with a point, "12.50".
* Bool has true and false. Only Bool works in if, where, check, not,
  `and` and `or`. Evaluate the left operand first. Skip the right operand for
  false and true respectively. Compare equal types with `==` and `!=`.
  Compare links by record ID and people by account ID. Order comparisons
  require two Ints, two Decimals with the same n, two Dates or two Times.
* Text is a sequence of characters. Equality is exact and case sensitive.
  `+` joins two Texts. Templates concatenate displayed scalars. A single
  insertion of type Text with no other content is rejected. Bool displays
  localized Yes or No, Person the account name (empty at ID zero, localized
  Removed user for a missing account). Other scalars use their string form.
  No record is a scalar. A Choice has at least two nonblank strings,
  distinct after Unicode lowercasing. Values match exactly. Check literals
  in defaults, writes and equality against a directly named choice.
  A nonliteral write must directly name a field with the same ordered
  choices (bare field or one dot from it, a record variable or alias).
* `text has part` is true when the characters are in the text, also for an
  empty part. It is case sensitive. `lower(text)` gives lowercase without
  regard to language, and `length(text)` counts Unicode scalar values.
  Both take exactly one value (E205).
* Choices holds any number of its values, also none, in the order of the
  declaration and each at most once. The list follows the rules for Choice.
  `field has "Mon"` tests for one of them, and a literal must be in the
  list (E063). `length(field)` counts them. A form ticks them. Display
  joins them with a comma, and an api gives a list. It can be written only
  from a field with the same list, or by asks. No default, no steps (E203),
  no order in a list (E204), no places for each and no receiver.
* Date is Gregorian 0001-01-01 through 9999-12-31. Leap years divide by
  four except centuries not divisible by 400. Time is 00:00 through 23:59.
  today and now read the server's local calendar and minute at evaluation.
  Add or subtract an Int on the right, in days or minutes respectively.
  Use UTC midnight for day arithmetic. Times cannot cross midnight.
  Subtract like values for an Int distance. A missing operand gives zero
  distance, false for all four order comparisons and missing for shifts.
  year, month and weekday return Int (Monday 1 through Sunday 7), zero
  for missing. week returns that Monday or missing. All take one Date.
  An app function of the same name wins.
* A link stores a row ID. Reading follows it. A missing target gives a
  record with ID zero, empty strings, zeros and false, regardless of
  declared defaults. `none` works on either side of equality or inequality
  with a Date, Time, link or Person, also for required fields. It denotes
  the empty string for temporal types and zero ID otherwise. It can be
  stored directly only in optional fields of these types. Optional Text
  uses the empty string. Optional Int, Decimal, Bool, Choice
  and Choices are errors.
  Optional Person is accepted by the checker, despite the E064 hint.
* Defaults are matching literals (including one minus on an integer),
  today, now, me or permitted none. No templates or calculations. An
  optional field can only have none as a default. Evaluate defaults at
  creation. A required form field cannot be submitted empty. Programmatic
  assignments check the base type, not a general nonempty invariant.

```skimra
app Dates
screen Time {
  let divisor = -2
  text 8 / divisor else 0
  text week(today) text weekday(today) text month(today) text year(today)
  text 2024-02-29 + 1 text now - 00:00
}
```

```reject
E065 | 8 / divisor else 0 => 8 / divisor
S036 | 8 / divisor else 0 => 8 / -2 else 0
E100 | week(today) => week()
E050 | month(today) => month(now)
E070 | now - 00:00 => none
```

```skimra
app Stall
data Lot {
  title: public Text
  price: public Decimal(2)
  days: public Choices("Fri", "Sat")
  check length(title) >= 3 "Write at least three characters."
}
screen Lots {
  form Lot
  text average(Lot.price) else 0.00
  list Lot where days has "Sat" and lower(title) has "tea" by price down {
    text "{title}: {price * 2} for two, about {round(price, 0)}, {length(days)} days"
    text price / 3
    button "Change" asks price, days
  }
}
```

```reject
E200 | Decimal(2) => Decimal(7)
E200 | Decimal(2) => Decimal
E201 | 0.00 => 0.0000001
E050 | 0.00 => 0.0
E050 | price * 2 => price * 2.00
E065 | price / 3 => price / length(days)
E202 | round(price, 0) => round(price, 7)
E063 | days has "Sat" => days has "Sun"
E050 | days has "Sat" => price has "Sat"
E064 | public Decimal(2) => public optional Decimal(2)
E203 | Choices("Fri", "Sat") => Choices("Fri", "Sat") steps { "Fri" to "Sat" }
E204 | by price down => by days
E205 | length(title) => length(title, 2)
E206 | average(Lot.price) else 0.00 => average(Lot.price)
```

### Image and File

These are field types only. An Image accepts JPEG, PNG or WebP. File
also accepts PDF, always as a download. Use `image photo` for an Image
and `file receipt` for either type in the current row. A missing file
draws nothing and gives null in an api. Forms and asks take the bytes.
An optional file can be cleared with none. Only equality with none is
allowed, outside rules. No sorting, search, unique, export, send or CSV
import. Files follow the same purposes and record rights as other fields.
An address grants nothing. Each read checks the drawing again, or the
receipt and what it may see. A masked value never provides a file link.

```skimra
app Evidence
data Fault { photo: optional Image receipt: File keep 365 days }
purpose Repair { reason "Keep evidence of repairs" uses Fault.photo, Fault.receipt }
screen Work for Repair { form Fault list Fault { image photo file receipt } }
api Records for Repair { faults: list Fault { picture: image photo bill: file receipt } }
```

```reject
E220 | image photo file receipt => image receipt file receipt
E221 | image photo file receipt => text photo file receipt
E222 | image photo file receipt => if photo != none { image photo } file receipt
```

The server checks the container, strips image metadata and rebuilds only
the orientation tag. Still images only, non-interlaced PNG, up to 64
million pixels and 64 MB of inflated PNG rows. It does not decode JPEG
or WebP pixels or interpret PDF objects. Limit 10,000,000 bytes per file,
2,000,000 in a space, 30 MB per request, 100 MB per account or space role,
500 MB shared by anonymous senders, 30 MB an hour from one of their places
and 1 GB per database. Spaces also have their smaller database limit.
Signed-in people upload in turns of their own. Skimra's own page makes
pictures over 1.5 MB smaller before they are sent, at most 2,560 pixels on
the longest side. Colour profiles in JPEG and PNG are kept.
A button that asks for a file and gets none keeps the stored one. An
optional file is removed only when that is chosen, or null in an api.
The encrypted bytes and reference are committed and backed up with
the record. Replacing, clearing or deleting it removes the live copy,
also of a field that the app no longer has.

### Scope and rejection of redundant code

Bind parameters for the function and let names after their initializer
until block end. A let is immutable. A list, selection, rule or fold
introduces a current record called it. The data alias applies in its
rules. The selection alias applies to its filter and body. A link filter
uses the target as current. Resolve the sum data name in its summand
first, then locals, special values, current fields and enclosing aliases.
Use an alias to reach an outer record. Reject a local hiding another
local, alias or current field. Reject an alias matching an active alias
or its own field. Check active locals and aliases against fields on entry
to a new query. These scope checks use exact spelling. Check distinct
names also in role lists, asks, order, unique keys and add initializers
using ASCII folding. Search and export reject repeated exact paths.

Require matching argument count and types. No call cycles. Functions
can inspect record arguments but cannot use folds or database commands.
Return is confined to functions. A value function must return on all
paths. Only an if with both arms returning always returns. Reject lines
after an unconditional return. A standalone call must either have no
result or declare uses log. Do not bind a missing result.

The following checks also reject programs.

* Require nonempty screens, lists, functions, change bodies, both written
  arms of if and buttons without asks. An empty add is possible.
* Reject constant conditions in branches, filters and rules.
  Constant means literals combined by unary
  or binary operators and interpolation. For division with else inspect
  only the first two operands. Names, calls, fields and folds are not
  constants. Reject not on not or a Bool literal, a Bool literal on
  either side of `==`, `!=`, `and` or `or`, and statement branches
  each consisting of a single return of a Bool literal.
* Reject U+1F000–1FAFF, 2600–27BF, 2B00–2BFF and FE0F in expression
  text, labels, choices, rule messages, list empty messages and front
  strings. This check does not scan terms, purpose prose or comments.
* Require uses of locals, parameters and aliases. Each function must be
  reachable from a screen or data expression. Each role must occur in a
  screen or purpose who. Each data must be queried or linked from another
  data. Each field needs a read. Collection alone is not a read.
  A default other than today, now or me requires a possible write
  (asks, assignment or explicit add value).
* Reject a sole return forwarding all parameters unchanged in order to
  another call except mask. After all other checks, reject identical
  generated function bodies with identical parameter and result types
  including protection. Ignore source positions and local spellings.

## 3. Execution

### Screens and queries

Draw allowed screens in declaration order. Unless a specific accessible
screen is requested, start at the first one, preferring the first private
screen for a signed-in user. Run elements in order.
A binding emits nothing. An if runs just its chosen arm. Heading, text,
warning, open and button take displayed scalars. A heading at the very
start serves as title. Later headings divide the page. A warning draws
attention. Phone, email and map require Text and offer a call, mail
or Apple Maps link. Trim the target. For a phone remove whitespace,
dots, slashes and hyphens. Replace an initial optional left parenthesis
followed by + or 00 with +. After an international prefix remove the
first (0). Drop parentheses. Link only an optional plus and 3–20 ASCII
digits. Email must match `^[\w.+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}$` in
JavaScript Unicode mode. Maps takes a nonempty URL-encoded query.
Following a link can disclose its value outside the app.
Open navigates to a different accessible screen. Every viewer
must have access. The special codes page is for the space creator role.
Print uses the browser to print the screen or enclosing row without
interactive controls.

List runs its body once per selected row, to depth two. Apply visibility
before where. An omitted where matches all. Order by the named direct
fields in sequence, ascending unless down. No links or Person keys.
Use numerical order for Int, false before true, chronological order
for Date and Time with missing last in either direction. For Text use
ECMAScript Intl.Collator with the app language, numeric true and other
options default. Empty Text participates normally. Break ties and order
unsorted results by descending internal ID. ICU versions can differ.

Search is limited to outer lists outside who anyone. Each path ends
in a scalar other than Bool. Search applies after where, before the
display limit. NFC-normalize and lowercase the query and each displayed
value. Split the query on JavaScript whitespace. Every nonempty word
must be a substring of some value. Words may match different columns.
Search is page-local. It does not guard a button or affect a fold.
The server limits a query to 100 characters and checks a one-second
budget every 64 rows. A stopped search is incomplete. Lists normally
show 100, then 300, 1,000 or 5,000 on request. Rendering can cut a
list after at least 20 rows for time or size. Show empty text when
nothing matches, using the language default if omitted.

Count returns the number of selected rows. Sum adds the Int or Decimal
summand for each selected row. Both start at zero and ignore pagination.
Least and most give the smallest and largest Int, Decimal, Date or Time,
and pass over missing dates and times. Average divides the exact sum of
Ints or Decimals by the number of rows, and rounds to its own type with
halves away from zero. These three need else, which is evaluated only when
there is nothing to choose from (E206). What else reads counts as read,
whether it is used or not.
Translate a whole filter to SQLite if it consists of Boolean literals,
bare current Boolean fields, `not`, `and`, `or` and equality or order tests
on SQL values. SQL values are direct current fields, literals and
row-independent expressions. A local or outer alias is independent.
An app function call is not. A nested fold is independent unless it
mentions this query's own alias. Other operations are independent when
all their operands are. Bind independent expressions once when building
the query, even for an empty table. Otherwise test the whole filter in
JavaScript per row. A JavaScript test or calculated sum uses descending
ID order and checks each partial total. With no residual test, a direct
column sum is exact in SQLite and checks only the final result. An
intermediate overflow can therefore give different results. In this
program submit -1, then 1, then 9007199254740991. The mathematical
total fits. The second sum first adds the two newest values and
overflows before reaching -1. The first uses SQLite's final total.

```skimra
app Totals
data Row { n: public Int }
screen S { form Row text sum(Row.n) text sum(Row.n + 0) }
```

```reject
E050 | Row.n + 0 => Row.n == 0
```

Export stands outside lists. Recheck access and enclosing conditions.
Run its own selection and order, independent of visible lists and searches.
Reject over 50,000 rows. Write UTF-8 CSV with BOM, CRLF after each row,
semicolon for sv and comma otherwise. First row is field labels along
each path joined by `: `. Leave numbers unquoted. Quote other cells,
double internal quotes and prefix a formula sign (=, +, - or @, including
fullwidth forms) with an apostrophe at the start or after comma, semicolon,
tab, CR or LF, allowing intervening whitespace. Copies leave the app.

### Input and commands

A form stands outside lists. It shows every field without a default in
declaration order and needs at least one. On receipt require some allowed
form for that data whose enclosing conditions still hold. Accept exactly
the expected keys, including optional fields. Bool input is Boolean.
Other inputs are strings. Remove NULs, normalize to NFC and trim.
Blank optional input gives the type's empty value. Int accepts an optional
minus and ASCII decimal digits within range. Date and Time must round-trip
in their stated formats. Check Choice membership. Limit Text to 10,000
UTF-16 units on input and button writes. Anonymous submissions in role
apps have a 1,000-unit text limit. Insert with defaults and test rules.

A link picker takes up to 1,000 matching visible targets, newest IDs
first. Use shown or the first field (which cannot itself be a link without
shown). Clip labels over 200 units to 199 and an ellipsis. Sort labels
with the app collator. Recheck the selected ID against the target query
on submission. A link where restricts picking, not later programmatic
writes. Person choices are accounts in current roles.

A button may stand outside a list. Only a row button can ask for fields
or remove its own row. The page asks for confirmation of removal. The
server checks screen and button roles. Within one transaction:

1. Reload current and outer rows by ID. Recheck enclosing list filters
   and branches with drawing semantics. Missing or no longer eligible
   gives a conflict. This is not a comparison of every field with the
   version once displayed.
2. Parse asks like form input. Recompute needed screen bindings against
   current rows before applying answers. Apply all answers to the row,
   then run statements in order. A scalar binding retains its value.
   Binding it or a row alias directly takes a shallow copy. Link IDs in
   the copy still refer to stored rows.
3. Evaluate operands and arguments left to right except short circuit.
   Date and time `>` and `>=` lower to reversed before and until calls,
   so evaluate the right side first there. Calls run synchronously.
   Assignment updates the current field. Flush changed fields before
   following links, folding, adding or starting bulk work and at the end.
4. Change selects a snapshot of matching rows, newest IDs first. Bind
   each as current, run its block and save before the next. Nested change
   runs anew for each outer row. At most two bulk levels including named
   remove. Reload open rows after bulk work. Add evaluates right sides
   in the surrounding scope, fills omitted defaults or optional empties
   and inserts immediately. Supply all other fields exactly once.
5. Named remove deletes the selected set together and immediately refuses
   remaining references to any deleted ID. Bare remove is forbidden in
   change. It schedules the button row for deletion after final save.
   Statements after it still run. Drop deleted rows from pending checks.
6. Visit touched data and rows in first-touch order. Track the union of
   fields actually saved, all fields for inserts. Run rules in declaration
   order if they read any such field of this data. A rule needs a local
   field dependency and a nonblank message. Check requires true. Unique
   excludes the row itself, requires its optional filter on both rows
   and skips a key with any missing optional component. Compare all key
   fields. For ASCII inputs use SQLite NOCASE for Text. If any string
   has non-ASCII characters, require equal code-point lengths and equal
   JavaScript lowercase strings for string keys. Rules see the whole
   database. Changes to a linked row alone do not revalidate its users.
7. Commit before emitting buffered log lines. A failure before commit
   rolls back the transaction and discards its log. Rule failure reports
   its message. Repeated successful presses are separate transactions.

After a successful mutation the server queues new screen snapshots over
server-sent events for affected clients. It also checks for day changes
and, when generated code contains `rt.now()`, minute changes.
This is refresh, not a guarantee of
one event per write. During drawing, unsafe integers become NaN (displayed
as Too large), invalid shifts become missing. During actions they fail.
A failed guard or invalid submission does not save. Runtime diagnostics
distinguish a reported error from a generic error for viewers.

An account whose role has `invites` gets the page People. It lists the other
accounts with an invited role, and can add such an account, change it to
another invited role or remove it, and give it a new setup link as long as
nobody has been in to it. Otherwise they could read what is only that
person's. An account from before this was kept counts as used. The server
refuses every other account and role, and the own account. That leaves at
least one account that can invite. The check and the change are one
transaction. A new role, a new link and removal end the sessions, the open
streams and unused links of the account. A link is in one answer only. At
most 60 accounts an hour are added this way. A request with a token is
refused, and does not get the list. Without `invites` only `skimra user` manages accounts.
Both write who was given what in a log that no screen can show.

A space requires roles and names a data type and creator role. Its
front page creates a separate store with one root record. At least one
input is needed and none can be links. No ordinary form or add for the
root. Removing it ends the space. Codes grant roles within that space.
Keep is 1–3,650 days after last change. Space limits include 2,000 rows
per data and a two-second work budget. Front replaces the default
introduction and supplies the create action and questions. Terms supply
a title and paragraphs. When present they require acceptance for space
creation and anonymous submissions in role apps. Reject an outdated
app version before accepting a command. An anonymous form stops taking
submissions when its table reaches 500 rows. Space work time is checked
when requesting a database statement, not by interrupting computation.


## 4. Protected data

**Central promise.** Within the checked flows below, a screen may use
protected fields only for its declared purpose, and a viewer may read
or change an owned record only as its declared audience permits.

This is a statement of the intended property. The main part of
each half is proved for a small model of the language. `proof/README.md`
says what that takes for granted and leaves out. Two separate checks apply. A value has a protection bit. A record also has an audience.
A default can have a clear bit and still be private to that audience.
The examples use invented data. Each numbered rule has an accepted
program and an independent rejected change in the group that follows it.

### Classification and use

1. **Classify fields before checking any screen.** Mark personal fields
   protected. Mark public fields open. Otherwise protect a field if it
   lacks a default, is asked for by any button on that data, defaults to
   me, has type Person or matches the name list below. Other fields are
   open. Reject an unnecessary public mark unless the data has seen by.
   Public is an assertion by the author. The runtime cannot decide if
   a person typed something private there.

2. **Charge each use to the current screen.** Require its one purpose
   to list each protected Data.field read, collected, asked for or
   explicitly written. Include filter, search, sort, display, template,
   export, choice label and link traversal reads. Include reads of rules
   triggered by the written fields (all fields for insertion). For
   deletion include incoming links, since refusal can reveal them.
   A purpose needs at least ten trimmed reason characters. Basis is
   optional prose. Neither statement is judged for truth. Reject open
   fields in uses, an empty uses set, unused entries and unused destinations.
   For this last usage analysis start from actual uses and follow
   dependencies backwards to a fixed point. A cycle alone is not use.

3. **Propagate the bit.** Literals, today, now, it and row aliases start
   open. Me is protected Text (the login name). A direct me becomes the
   account ID in a Person field, argument or comparison with Person.
   Me needs roles and no space. Unary operations preserve protection.
   Binary operations, temporal operations, division with fallback and
   templates take the union of operand bits. Selecting a field combines
   receiver and field. Let preserves the bit and screen bindings carry
   their underlying reads to subsequent uses. A protected value may not
   be stored in an open field. Treat a masked result and a function
   result as specified below.

```skimra
app Labels
data Tag { value: Text code: public Text note: Text = "" keep 90 days }
purpose Label { reason "Print the requested labels" uses Tag.value, Tag.note }
screen Desk for Label {
  form Tag
  list Tag {
    text value text code text note
    button "Edit" asks note
    button "Copy" { let s = "Tag {value}" note = s }
  }
}
```

```reject
S017 | Tag.note => Tag.note, Tag.code
P006 | for Label => DELETE
P002 | note = s => code = s
```

For the name list, split before uppercase letters after the first
non-underscore and at underscores. Lowercase each character, omit
underscores and map å and ä to a and ö to o. Test each word and their
concatenation for exact membership. The ordinary names are
`namn fornamn efternamn kundnamn patientnamn personnamn anvandarnamn
kontaktperson personnummer personnr pnr samordningsnummer fodelsedatum
fodelsedag epost epostadress mejl mejladress mail mailadress telefon
telefonnummer telefonnr mobil mobilnummer adress gatuadress hemadress
bostadsadress ipadress kontonummer name firstname lastname email phone
address ssn`. Sensitive names take priority in the report but use the
same bit: `diagnos sjukdom sjukdomar medicin mediciner medicinering
allergi allergier halsa journal journaltext funktionsnedsattning
etnicitet religion facktillhorighet diagnosis`.

### Decisions, functions and logs

4. **Protect effects selected by protected values.** Carry a flag into
   both arms of an if, a filtered list and a change body. It is the
   previous flag OR the condition bit. The left operand also guards the
   right of and/or. A branch that can return carries its flag to the
   following code. Under the flag reject open writes including asks,
   open function returns and unauthorized logging. A protected statement
   branch or change iteration also forbids adding or removing rows.
   Screen guards and a named removal's own filter instead use rule 8.

5. **Check functions at definition and call.** A protected argument needs
   a personal parameter. Check the body with the declared parameter bits.
   A protected answer or return decision needs a personal result.
   A call has the declared result bit. Propagate field reads and record
   requirements through every reachable call, substituting actual record
   paths for parameters. A function has no independent purpose. For
   rules and pickers include these reads in their dependencies.

6. **Restrict output.** Mask evaluates one protected scalar and returns
   the open Text `•••`. This does not cancel a field use or an enclosing
   decision. Log takes one displayed scalar and returns nothing. Functions
   that log directly or transitively must say uses log. They cannot run
   in rendering or rules and cannot log a protected value or decision.
   A button may do so only with to log on its purpose. That permission
   also covers a decision to call a logging function. Otherwise the server
   additionally applies its log redactor. Replace control and format
   characters and line and paragraph separators with spaces before output.

   A failed button discards what it logs and sends, so a log or a send
   anywhere in it also depends on what can fail. Treat it as decided by
   a protected value when the button, or a part under the flag, has one
   of these: a rule that reads protected fields or depends on me, Int, Decimal, Date or
   Time arithmetic, round or sum with a protected operand, a protected
   text that is put together and stored, a protected text without fixed
   choices that is sent, a call with a protected argument, field or answer,
   or to a function that has one of these in it, also because of me, asks for a protected field with steps, asks
   for a link when something protected decides which records there are to
   choose, a let of the screen that is protected or has one of these in
   it, also inside mask, or removal of a row that a protected link, or a
   link from data with protected removals, can point to. A condition of
   the screen that has one of these counts as protected.
   Comparisons and copies cannot fail. The parts of a fold
   after its where run under the flag of that filter, and its else under
   the flag of the whole fold.

```skimra
app Desk
data Entry { note: Text keep 90 days }
purpose Read { reason "Review submitted notes" uses Entry.note }
fn copy(s: personal Text) -> personal Text { return s }
screen Inbox for Read {
  form Entry
  list Entry {
    text copy(note)
    button "Record" { log(mask(note)) }
  }
}
```

```reject
P003 | log(mask(note)) => if note != "" { log("present") }
P003 | log(mask(note)) => log("done") note = note + "!"
P003 | button "Record" { log(mask(note)) } => let sure = mask(copy(note)) text sure button "Record" { log(sure) }
P005 | s: personal Text => s: Text
P004 | -> personal Text => -> Text
P001 | log(mask(note)) => log(note)
S014 | mask(note) => mask("fixed")
```

### Sending to another system

```skimra
app Reports
receiver Payroll "Payroll Services" { person: Text hours: Int }
data Hours { person: Text amount: Int keep 90 days }
purpose Pay { reason "Pay for hours worked" uses Hours.person, Hours.amount to Payroll }
screen Month for Pay {
  form Hours
  list Hours {
    text person
    button "Send" { send Payroll { person: person hours: amount } }
  }
}
```

```reject
P040 | to Payroll => DELETE
E184 | send Payroll => send Elsewhere
E186 | hours: amount => DELETE
E050 | hours: amount => hours: person
```

Only a button can send. Give every field once with its declared type.
Reading a record to send it requires the same ownership proof as displaying it.
A protected value, a protected decision to send (including a surrounding
list or change, and what can make the button fail), or a restricted record read by the action requires
`to` followed by that receiver in the purpose. Repeat `to` for another
destination. Permission to log never grants permission to send. Unused
destinations are errors. Apps with spaces cannot declare receivers yet.

The button stores the outgoing message in its own transaction. A rollback
discards it. Sending can itself make the button fail: too many messages can be
waiting, and one can be too large. So a protected value in a message, or one that
decides whether it is sent, also decides what the button logs (P003) and what it
sends to others (P040). Delivery happens later. The response never enters the app.
See [operating receivers](receivers.md) for the limits, duplicate handling
and what happens after a restore.

### Other purposes and row counts

7. **Check the destination's other purposes.** For a protected store
   of a protected or conditionally selected value, collect protected
   fields read throughout the button and its enclosing screen conditions.
   Every purpose listing the destination must cover these sources. This
   deliberately includes unrelated button reads. For asks use only
   deciding screen sources. Exempt a condition-only source along the
   destination's changed by path if used solely to compare with me.
   For a link offered for selection, include protected picker filter
   reads and row-set dependencies of its target and counted data.
   They require a protected link and coverage by all its purposes.
   Showing the picker also charges its label reads to the collecting
   screen.

```skimra
app Notes
data Note { draft: Text final: Text keep 90 days }
purpose Edit { reason "Prepare both versions" uses Note.draft, Note.final }
purpose Read { reason "Read the final version" uses Note.final }
screen Write for Edit {
  form Note
  list Note { text draft button "Reset" { final = "" } }
}
screen Result for Read { list Note { text final } }
```

```reject
P007 | final = "" => final = draft
```

   The filter of a link that someone chooses is a source of the link.
   A public link may not have a protected source, and not one that
   depends on me either: the chosen row would tell who chose it (P007).

8. **Track who decides which rows exist.** Start each data's source set
   empty. Record protected screen conditions around forms, add and
   removal, and protected sources of a named removal filter. Union these
   into the affected data's set. Track the set of fields ever assigned,
   asked or explicitly supplied by add. Repeat the check with both sets
   until neither grows. Every screen observing that data through lists,
   exports, folds, pickers or triggered rules must cover its sources.
   An anyone screen cannot cover them. On the true side of a screen
   guard, ignore for same-row removal and asks a conjunct equating me
   with a bare or it-qualified field defaulted to me and never rewritten.
   Do not extend this exception to else, another row or an arbitrary or.

9. **Protect aggregates and iteration.** Outside rules, count and sum
   inherit the row-set sources and are protected if the data has such
   an entry, the filter is protected, or the summand is protected.
   Treat affected change iteration as a protected decision. In a list
   over affected data, protect logging and propagate the decision to
   deeper lists and bulk changes. A write to that same row does not
   acquire the bit solely from membership. Its own filter still matters.

```skimra
app Queue
data Request { note: Text keep 90 days }
purpose Review { reason "Review and clear requests" uses Request.note }
screen Work for Review {
  form Request
  list Request { text note }
  button "Clear" { remove Request where note == "withdrawn" }
  button "Report" { log(mask(count(Request))) }
}
```

```reject
P007 | app Queue => app Queue screen Other { text count(Request) }
P001 | mask(count(Request)) => count(Request)
```

### Access and ownership

10. **Resolve viewers.** Without roles, no sign-in is required and
    explicit who anyone is invalid. With roles, each purpose needs who.
    A private screen takes its purpose's roles or names its own, never
    both. Button and export who may narrow this set to a proper subset.
    An anyone screen admits anonymous visitors. It cannot have buttons,
    search or exports. A purpose there requires a form. Allow protected
    collection under that purpose, never ordinary protected field reads.
    Show the reason. No submitted link or Person picker, Person default
    me, or rule watching other rows and reading protected fields. Unique
    watches its own data. A fold watches its selected data.

```skimra
app Requests
roles Staff
data Request { question: Text keep 90 days }
purpose Answer { reason "Respond to questions" uses Request.question who Staff }
screen Ask for Answer who anyone { form Request }
screen Desk for Answer { list Request { text question } }
```

```reject
P006 | form Request => form Request list Request { text question }
P020 | form Request => form Request export Request { question }
E074 | question: Text => question: Text unique question "Already sent."
E028 | Desk for Answer => Desk for Answer who Staff
```

**Open first.** A purpose with open for 1 to 12 hours keeps its screens
and apis closed: nothing on them is drawn, searched, exported, sent in or
pressed. Somebody with one of its roles opens it, for that login alone,
after seeing the reason. It closes after the hours, at logout, when the
role changes and when a new version or a new server starts. Opening it
while it is open changes nothing. Each opening is logged for the operator,
but not what was read. It needs roles and no space, and no screen for
anyone can have such a purpose. It limits when, not who: the checks of
what a screen may show are the same, and another purpose with the same
fields is not closed by it.

```skimra
app Clinic
roles Nurse
data Visit { patient: Text note: Text done: Bool = false keep 365 days }
purpose Treat { reason "Care for those who are here" uses Visit.patient, Visit.note who Nurse }
purpose Look {
  reason "Read an earlier visit when it matters"
  uses Visit.patient, Visit.note who Nurse open for 1 hours
}
screen Desk for Treat {
  form Visit
  list Visit where not done { text patient text note button "Done" { done = true } }
}
screen Earlier for Look { form Visit list Visit where done { text patient text note } }
screen Again for Look { list Visit where done { text patient } }
```

```reject
E214 | open for 1 hours => open for 0 hours
E214 | open for 1 hours => open for 13 hours
E010 | open for 1 hours => open for 1 days
E215 | Look { form Visit list Visit where done { text patient text note } } => Look who anyone { form Visit }
```

11. **Declare record audiences.** A Person field or either audience
    clause enables ownership for the entire app. Require account roles
    without spaces. Every data with protected fields needs seen by.
    It cannot hide only public fields. Each audience is a union of
    distinct roles and paths through links ending in Person (at most
    five components). Reject an ambiguous single role/field name.
    When both clauses exist each changer must occur literally among
    viewers. With ownership active, missing changed by grants no updates
    or deletions. Creation is separate.

12. **Prove each read and change.** For a nonpublic field require either
    all effective roles in seen by or proof of a path to me. Apply the
    same test to row existence for lists, exports, counts and choices
    when no field is explicitly public. For assignment, asks and deletion
    use changed by. For a Person picker require all effective roles in
    the data's role audience (seen, else changed). Checking incoming
    references on deletion may assume the link equals the deleted row.
    Rule checks can see all rows. Their success or refusal is observable.

```skimra
app Cases
roles Member, Board
data Case { subject: Text owner: Person = me seen by owner, Board changed by owner keep 90 days }
purpose Handle { reason "Read cases and correct them" uses Case.subject, Case.owner who Member, Board }
screen Mine for Handle {
  form Case
  list Case where owner == me { text subject button "Edit" asks subject }
}
```

```reject
E091 | seen by owner, Board => DELETE
E093 | changed by owner => changed by Member
P016 | where owner == me => DELETE
P017 | changed by owner => changed by Board
P019 | Person = me => Person
```

In particular, the following optional account field compiles. The
checker accepts absence both in the initializer and in the comparison.

```skimra
app Assignment
roles Staff
data Task { worker: optional Person = none seen by Staff changed by Staff keep 90 days }
purpose Assign { reason "Assign work to staff" uses Task.worker who Staff }
screen Jobs for Assign {
  button "New" { add Task {} }
  list Task { if worker == none { button "Take" { worker = me } } }
}
```

```reject
E070 | optional Person => Person
E096 | list Task { => list Task by worker {
```

13. **Derive identity facts conservatively.** Give each row and record
    parameter a fresh root. A term is a root followed by a field path.
    Track terms through aliases, it and bindings. Give me a distinct
    root. Learn equality pairs on true branches and filters. Combine
    `and` by Cartesian product and `or` by concatenation of alternatives.
    Over 16 alternatives discard that expression's facts. Other tests
    supply no facts. During evaluation of equality or inequality allow
    the equality itself for reading its operands. For and/or also use
    their cases during evaluation. Do not infer the opposite in else.
    Collect all single-case facts. Prove a viewer path equals me with
    those alone or with every case of one additional disjunction.
    Rewrite equal prefixes both ways, keeping suffixes, up to 64 names
    and six path components. Do not trust a receiver path through a
    link name reassigned by the action. In change include possible
    assignments in the entire repeated body in advance.

14. **Check who receives a write.** Gather nonpublic owned field reads
    in action code and enclosing conditions, excluding comparisons with
    me and display of old asks values. For each assignment, each field
    that a button asks for and each field of an added row, require the destination's roles to be a
    subset of every source's roles. Each destination person must be
    provably me or coincide with a source person. Use single-case
    facts and, for new rows, known initializer and default terms.
    An unrestricted destination requires every role in the source
    audience and no anyone screen. This check is separate from purpose
    coverage. At runtime a restricted view hides a foreign row entirely
    if it has no public fields. Otherwise it leaves the ID and public
    fields and substitutes type empties elsewhere. The server checks
    changes again against stored rows. Successful per-row read and
    change grants can persist for the rest of that action.

```skimra
app House
roles Member, Board
data Fault { title: Text place: public Text owner: Person = me seen by owner, Board keep 90 days }
data Notice { body: Text seen by Member, Board keep 90 days }
purpose Work { reason "Read reports and post notices" uses Fault.title, Fault.owner, Notice.body who Member, Board }
screen Wall for Work {
  form Fault
  list Fault as f {
    text place
    if f.owner == me {
      text f.title
      button "Post" { add Notice { body = "Reported" } }
    }
  }
  list Notice { text body }
}
```

```reject
P015 | if f.owner == me => if place != ""
P018 | body = "Reported" => body = f.title
```

15. **Follow steps.** A Choice with steps starts at its written default
    in every new record. For each write take the values that the
    surrounding conditions leave possible, and require a declared step
    from every one of them. A write must be a written-out value or asks.
    The server tests each step against the stored value and appends it
    to a history with the day, the time and the account, or the role in
    a space. Nothing in an app writes or removes that history, except
    that it goes with its record. `history` shows the latest 50 to those
    whom seen by admits, also when the field is public. The person needs
    `Data.field.person` in the purpose.

16. **Give places.** Store one turn for each record that the condition
    admits, in the order of saving. Derive `placed` and `waiting` at each
    read from the turns before it in the same line and the limit now.
    Leaving and returning, or moving to another line, gives a new turn.
    Reading either counts as reading every field in the places line,
    and those in other records are also tested against their seen by.
    When all of those are public everybody may read them, but in data
    with seen by only if something else in the record is public too.
    Your own `waiting` tells how many are ahead of you. That is meant.

17. **Limit receipts.** A form on an anyone screen answers with one code
    when its data has a receipt line. The code leads to that record and
    there to the fields without a default, except links and Person. No
    rule that a receipt can trigger, no write to such a field and no
    removal may depend on anything else that is protected, or on `me`.
    A button that asks for such a field writes it too. The server
    stores only a keyed hash of the code, and it can never be shown again.

```skimra
app Trips
roles Office
data Trip { name: public Text seats: public Int }
data Seat {
  day: public Choice("Mon", "Tue")
  guest: Text
  state: personal Choice("New", "Paid", "Back") = "New" steps {
    "New" to "Paid"
    "Paid" to "Back"
  }
  places 2 for each day
  receipt may change day and cancel
  keep 90 days
}
purpose Plan { reason "Know who comes along" uses Seat.guest, Seat.state, Seat.state.person who Office }
screen Join for Plan who anyone { form Seat list Trip { text name text seats } }
screen Desk for Plan {
  form Trip
  list Seat {
    text guest
    if waiting > 0 { text "Number {waiting}" }
    if state == "New" { button "Paid" { state = "Paid" } } else { history state with person }
    if state == "Paid" { button "Pay back" { state = "Back" } }
  }
}
```

```reject
E130 | "New" to "Paid" => "New" to "Gone"
E131 | = "New" steps => steps
E132 | if state == "New" { button => if waiting == 0 { button
E135 | button "Paid" { state = "Paid" } => text "Not paid"
E136 | else { history state with => else { history guest with
E140 | places 2 => places 0
E142 | each day => each guest
E151 | change day => change state
P006 | , Seat.state.person => DELETE
P031 | text guest => text guest if me == "Ann" { button "Edit" asks guest }
```

### Limits of the promise

The server seals protected scalar fields with AES-256-GCM and a separate
key. It does not seal link or Person IDs. A database copy alone exposes
schema, row counts, IDs, relationships, open values and ciphertext
lengths. A nonpublic default hidden by ownership need not be encrypted.
Whoever invites somebody has their link until it is used, and could use it
first. The rights report says so, and the model does not follow it further. The operator with the key and server access can read data. This model
also lets a button log a field that nobody has typed in, even one that
seen by hides: the log is for the operator, and seen by is about the
people in the app. It
trusts the operator, compiler, runtime, account and role assignments,
source declarations and the people receiving data. It does not prevent
inference from timing, errors, rule outcomes, resource exhaustion or
traffic. It cannot recall printouts, exports, logs or data sent to
external apps. It does not establish a legal basis or guarantee that
different secrets always give identical observable behavior.

## 5. Diagnostic index

Lexing stops at its first error. Parsing gives at most one error for each
declaration: after an error it goes on at the next line that starts, without
indentation, with the word of a declaration. Without a valid app line it
stops there. After any parse error nothing else is checked. Otherwise collect comment,
classification, checking and redundancy errors. Skip unused analysis on
checker errors and duplicate-function analysis on any prior error.
Sort by line, column and code. This index includes tool diagnostics.
Ordinary server input refusals have messages, not individual R codes.

| Code | Meaning |
| --- | --- |
| E001 | Unterminated string. |
| E002 | Unknown string escape. |
| E003 | Integer literal exceeds the safe range. |
| E004 | Unknown source character. |
| E005 | Missing, empty or commented interpolation. |
| E006 | Invalid calendar date. |
| E007 | Hidden character or isolated carriage return. |
| E008 | Invalid time of day. |
| E010 | Unexpected token or sum without a data name. |
| E011 | Repeated singleton declaration. |
| E012 | Reserved name. |
| E013 | Parser nesting or operator chain exceeds its limit. |
| E014 | Unsupported language or malformed theme color. |
| E015 | Both public and personal on one field. |
| E016 | Empty terms or front text. |
| E020 | No screen and no api. |
| E021 | Duplicate, ambiguous or unavailable name. |
| E022 | Unknown purpose destination. |
| E024 | Missing or short purpose reason. |
| E025 | Unknown purpose on a screen. |
| E026 | Required viewer roles missing. |
| E027 | Unknown or unavailable role. |
| E028 | Roles specified both by screen and purpose. |
| E029 | Invalid anyone screen or button there. |
| E030 | Unknown type or data declaration. |
| E032 | Computed default. |
| E033 | Function can finish without its result. |
| E034 | Binding has no value. |
| E035 | Bare removal outside a row action or inside change. |
| E036 | No such assignable field or row to edit. |
| E037 | Return outside a function. |
| E040 | Wrong number of mask or log arguments. |
| E041 | Function logs without declaring the effect. |
| E042 | Log used as an expression. |
| E043 | Logging call during rendering or rule evaluation. |
| E050 | Type mismatch or unsupported operator for these types. |
| E051 | A scalar is required. |
| E052 | Field access on a nonrecord. |
| E053 | Unknown field in a field reference or declaration use. |
| E054 | Unbound value name. |
| E055 | Unknown function. |
| E056 | Wrong number of function arguments. |
| E057 | Direct or indirect recursion. |
| E058 | Me without account login. |
| E059 | Fold in a function. |
| E060 | Form inside a list. |
| E061 | No fields to fill in. |
| E062 | Third list level. |
| E063 | Invalid Choice declaration, value or assignment. |
| E064 | Unsupported optional type or default. |
| E065 | Divisor needs a zero fallback. |
| E066 | Invalid link filter or label source. |
| E067 | Rule lacks a local dependency or a message. |
| E068 | Database command outside action or excessive bulk nesting. |
| E069 | Required add field omitted. |
| E070 | None outside a supported comparison or store. |
| E071 | Space lacks roles or has invalid retention. |
| E072 | Ordinary creation of a space root. |
| E073 | Space creation asks for a link. |
| E074 | Anonymous form asks for a relation or reveals protected rule inputs. |
| E075 | Open points to itself, an unknown page or an inaccessible page. |
| E080 | Rights report exceeds comparison limit. |
| E081 | Rights analysis cannot resolve a record source. |
| E090 | Ownership without accounts. |
| E091 | Missing seen by in an ownership app. |
| E092 | Invalid, ambiguous, repeated or too long audience path. |
| E093 | Changer missing from viewers. |
| E094 | Seen by on entirely public data. |
| E095 | Anonymous form would default a Person to me. |
| E096 | Sorting by Person. |
| E100 | Wrong date-part argument count. |
| E101 | Searching a Bool. |
| E102 | Search on a nested list. |
| E103 | Search on an anyone screen. |
| E104 | Export inside a list. |
| E106 | Repeated search or export path. |
| E120 | Formatter found unmatched braces. |
| E121 | Formatting would change meaning. |
| E130 | Steps are not written as separate steps between the choices of a Choice. |
| E131 | Field with steps does not say where it starts. |
| E132 | Button could take a step that is not declared. |
| E133 | Step or start value is not written out. |
| E134 | Choice that no step leads to or from. |
| E135 | Declared step that no button takes. |
| E136 | No such history here. |
| E137 | History with person without roles. |
| E140 | Limit of places differs within a line or is not a positive number. |
| E141 | Condition for the line reads something outside the record. |
| E142 | Line for each value that cannot be compared. |
| E143 | Place in line used in a rule or function. |
| E144 | Place in line cannot be given or changed. |
| E150 | Receipt for data that nobody sends without logging in. |
| E151 | Receipt for a field that the form does not ask for. |
| E152 | Receipt may cancel a record that others can point to. |
| E160 | Something in an api that belongs to a screen, or lacks a name. |
| E161 | Name in an api used twice or taken. |
| E190 | Invites a role that does not exist. |
| E191 | Invites in an app with a space. |
| E180 | Receiver in an app with spaces. |
| E181 | Receiver without a label or fields. |
| E182 | Unsupported receiver field type. |
| E183 | Send outside a button. |
| E184 | Unknown receiver. |
| E185 | Unknown field in a send. |
| E186 | Missing field in a send. |
| E220 | Expected a file or image of this record. |
| E221 | File used as a scalar value, sorted, searched or exported. |
| E222 | File compared or used in a rule. |
| E200 | Decimal without 1 to 6 decimals. |
| E201 | A number with more than six decimals. |
| E202 | Round without a Decimal and 0 to 6 written-out decimals. |
| E203 | Steps on Choices. |
| E204 | A list ordered by Choices. |
| E205 | Wrong number of values for length or lower. |
| E206 | Least, most or average without else. |
| E210 | Time to keep is not from 1 to 3650 days. |
| E211 | Keep counts from a field that is not a Date. |
| E212 | Keep can never happen. |
| E213 | Keep on the data of a space, or until removed in an app with space. |
| E214 | A purpose is open for less than 1 or more than 12 hours. |
| E215 | A purpose to open in an app without accounts, or on a screen for anyone. |
| P001 | Protected value logged without permission. |
| P002 | Protected value stored in an open field. |
| P003 | Protected decision controls a forbidden effect. |
| P004 | Undeclared protected return value or decision. |
| P005 | Protected argument to an open parameter. |
| P006 | Protected use outside purpose or read on anyone screen. |
| P007 | Field, choice or membership reveals a source outside its purpose. |
| P015 | Field viewer not proved. |
| P016 | Record existence visible without proof. |
| P017 | Change or removal authority not proved. |
| P018 | Write, or removal by time, can extend the audience of a source. |
| P019 | Person picker would disclose accounts. |
| P020 | Export on an anyone screen. |
| P030 | Rule tells the holder of a receipt about something they did not send. |
| P031 | Protected value decides a field that the holder of a receipt sees. |
| P032 | Protected value decides whether a record with a receipt is removed. |
| P040 | Protected value or decision sent without permission for this receiver. |
| P050 | Nothing says how long data with a protected field is kept. |
| R001 | Server failed to draw or prepare the app. |
| R002 | Latest app error hidden from the viewer. |
| S001 | Comment lacks a why reason. |
| S002 | Adjacent comment lines or overlong comment. |
| S010 | Unused declaration, binding, alias or display definition. |
| S011 | Field never read. |
| S012 | Unreachable statement after return. |
| S013 | Discarded result. |
| S014 | Mask of an open value. |
| S015 | Redundant public mark. |
| S016 | Unused purpose permission. |
| S017 | Open field listed in uses. |
| S018 | Blank or redundant label. |
| S019 | Fixed default with no possible write. |
| S020 | Duplicate function. |
| S021 | Function only forwards its arguments. |
| S030 | Required content missing from a block. |
| S031 | Constant condition. |
| S032 | Both branches simply return Boolean literals. |
| S033 | Redundant negation or Boolean operand. |
| S034 | Template around a single Text value. |
| S035 | Role restriction excludes nobody. |
| S036 | Fallback on a constant divisor. |
| S040 | Emoji in checked text. |
| S050 | Diff changes a declaration outside the requested set. |
| S051 | Diff nearly rewrites a declaration. |

## 6. How old apps keep working

Decided by the owner on 2026-12-29.

**Before 1.0 nothing is promised.** The language is still finding its
form. Any version may change what is accepted and what it means.

**From 1.0 an app that is accepted keeps working within the same major
version.** Its types, results, record identities, transaction boundaries,
access rules and the meaning of diagnostic codes stay the same. New
syntax is added only when existing programs keep their interpretation.
An audience is never widened silently.

**One exception: a hole in the protection.** Closing it may stop old
code. The release notes then say so, the compiler gives a diagnostic,
and both explain how to correct the code.

These may change in any version: wording, layout, generated JavaScript,
query plans, resource budgets, refresh timing, and how data is stored if
a tested migration comes with it. Runtime and locale versions are
published where collation matters. Other incompatible changes wait for a
new major version, which comes with a way to check existing apps and
stored data before switching.
