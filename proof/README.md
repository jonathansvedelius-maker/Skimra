# Proofs of the central rule

The rule has two halves, and each is proved for a small model of the language. Lean checks every step, and the last lines of each file make sure that nothing is assumed beyond what Lean itself is built on.

**What a purpose covers** (`Skimra.lean`, `no_leak`)

> Take an app that the check accepts. Start it twice, with stores that differ only in protected fields that the purpose of a screen does not list. Press the same buttons in both, in any order. Then that screen shows exactly the same in both, and so does the log.

**Whose the records are** (`Owners.lean`)

> `reads_only_own`: what a screen shows somebody depends only on what is public and on records that `seen by` lets them see. Not on anything else, not even through a count or a filter.
>
> `changes_only_own`: a button only changes and removes records that `changed by` lets the person who presses it change.

`Skimra.lean` also shows that its rule is needed: six buttons that the check stops, and what each would have told.

## What they cover

- `Skimra.lean`: fields, named values, calculations, `mask`, `count` and `sum` with `where`, `as`, `if`, `change`, `remove`, `add`, `log`, buttons in a list and inside an `if`, and lists on a screen. The codes are P001, P002, P003 and P007, and P006 for what a screen shows.
- `Owners.lean`: roles, `me`, links in several steps, `seen by` and `changed by`, `public`, conditions with `and`, `or` and `not`, `count` and `sum`, lists, and buttons with `if`, `change` and `remove`. The codes are P015, P016 and P017.

## What they take for granted

- Both stores in `no_leak` and `reads_only_own` are the same in everything that the person may see: the values, which records there are, and their order. They also agree on which records are the person's own, since everybody may know that about themselves.
- The same buttons are pressed in both, on the same records. That somebody chose to press a button because of what they saw is not the app telling.
- `no_leak` looks at one list at a time, with a condition and one value for each record. It says nothing about whether the screen with the button has a purpose that covers what the button reads. The compiler checks that by itself (P006), outside the proof.
- Which protected fields have decided which records there are (`thinned`) is given to the check, which tests that nothing is missing. How the compiler finds them is not in the proof.
- `changes_only_own` is about who may change a record at the moment when the button is pressed.
- That an app in the model is the one that was written, with its links, purposes and `seen by`, is not proved. The comparison below tests it.

## What they do not cover

- **The compiler itself.** The models are the same checks, written again. `tests/model.rs` gives 417 programs to the first and 408 to the second, and to the compiler. It fails when the compiler accepts something that the model stops. The other way around would only mean that the compiler is stricter. On 2026-12-29 the answers were the same, both ways, for 20 000 others each. That is a test, not a proof, and it only covers what the programs hold: at most three buttons, all on a screen that may use everything, and three links after each other.
- **The server**, SQLite, the browser and the JavaScript in between. The server tests whose the records are once more by itself, and that is not proved either.
- **The two halves together.** They are two models, so nothing is proved about an app that needs both at once.
- **A value that moves to a record that more people see** (P018), and a button that gives a record a new owner or link.
- Receipts, steps, places, functions, rules in the data, `asks`, forms, search, downloads and `to log`.
- What errors, refusals and the time something takes can tell.
- In the model `remove` happens at once. The server does it when the button is done.

## Run it

`cargo test --test model` compares the models with the compiler and needs nothing else. For the proofs, install [Lean](https://lean-lang.org) and then, in this folder:

```
lake build
lake env lean --run Compare.lean 5000 7 > more.txt
lake env lean --run CompareOwners.lean 5000 7 > more-owners.txt
```

The last two make 5000 other programs each from the number 7. Give the full paths in `MODEL` and `OWNERS` to `cargo test --test model` to compare them.

After a change to how protected values or owners are followed in `src/check/`, change the model in the same way. If the proof no longer holds, the change is probably a leak. The first 400 programs in `programs.txt` are from `Compare.lean 400 1`, and `owners.txt` is from `CompareOwners.lean 400 1`. The last 17 in `programs.txt` and the last 8 in `owners.txt` were kept because they notice holes in the compiler that the others miss.
