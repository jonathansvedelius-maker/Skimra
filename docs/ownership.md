# Whose record it is

Records belong to people. The data says who may see and change them, so a forgotten filter on a screen is an
error and not a leak.

```skimra
data Task {
  title: Text
  day: public Date
  team: Team
  owner: Person = me
  seen by owner, team.leader, Board
  changed by owner, Board
  keep 365 days after day
}
```

- `Person` is an account, kept as a number that is never used again. A new account with an old name gets nothing.
- `seen by` and `changed by` take roles, and ways to a `Person` through links.
- As soon as one data has a `Person`, `seen by` or `changed by`, every data with protected fields must have `seen by`
  (E091). Without `changed by`, nobody changes or removes the records. Adding one is always allowed.
- Only fields marked `public` are for everybody. A status with a default value is not. If no field is public, others
  do not even learn that the record exists.

## The decision

Owner and roles alone are not enough: "the leader of this group" is common. Owner, roles and ways through links are
enough for the apps we tried. We rewrote ten: laundry-slots, volunteer-tasks, school-trip, parent-meetings, conference,
whistleblower, home-care, grant-review, apprenticeship and foster-animals. Two more were written for a team with a
leader and for a household that shares a flat. The compiler accepts all twelve. Only `apps/house.skim` is in the repo.

## What did not fit

| Case | What to do now |
|---|---|
| A group with any number of members | A household of two is `seen by flat.first, flat.second`. There is no list of members. |
| Rights through a link that points the other way: a carer may see a client because a visit points to both | `Client` is `seen by Planner, Carer`, which is wider than it should be |
| Different rights for different fields of one record: a volunteer may change the hours but not the approval | `changed by` covers the whole record. The screens and buttons keep them apart, and the server does not. |
| How many places are left, for somebody who may not see the bookings | The link that is counted has to be `public` |
| Totals for a role that may not see the records | Not possible. Give the role the records, and let the purpose leave out the names. |

A list of members would solve the first two. It is left out until an app needs it, because the check must then follow
records in both directions.

## Counts and rules

**A count or sum on a screen is a way to read.** It may use public fields of everybody's records, and other fields only
of records that the person may see. Otherwise `count(Fault where title == "x")` would answer questions about others.

**`unique` and `check` may look at every record.** Double bookings and "two times a week" cannot be stopped otherwise,
and the pressure would be to mark fields `public`. They are written in the data, next to `seen by`, and only answer
with their own fixed message. That still tells something: "This name is known" says that somebody has it.
`skimra contract` lists each rule that looks at fields others may not see. Purposes and E074 hold as before.

**A choice in a form shows records**, so its `where` and `shown` are checked like a list. Choosing a `Person` shows
everybody with an account, so only roles that see every record may do it (P019).

## Somebody without an account

`receipt may change phone and cancel` gives whoever sent the form a code for that one record. They are neither a role
nor a `Person`, and the code is sent with each request instead of letting them in.

- They see the fields that the form asked for, with what is there now. Never a field with a default, even if it is
  `public`, because that is where a role writes.
- `src/check/receipts.rs` stops what would tell them more: the answer of a rule (P030), a protected value that decides
  what a button writes in their fields (P031), or which records are removed (P032). `runtime/receipts.mjs` keeps the
  fields and the one record without trusting that.
- The database has a mark of the code, made with the key, next to the records. A space has its own.
- A wrong code, a cancelled record and one that a role removed get the same answer. Wrong codes are counted for each
  place and in total.
- The app that runs decides, not the one that gave the receipt. If a field is taken from the line, old receipts cannot
  change it either.
- Moving a record to other data with `add` and `remove` ends its receipt.

## The two locks

1. `src/check/owners.rs` needs a proof for each record that is read or changed: the role is named, or a condition like
   `owner == me` leads to that person. With `or`, each side must prove it. A link that was changed proves nothing.
2. `runtime/owners.mjs` does not trust the first. Records are read through a view where the rest is empty, and each
   change is tested before it is stored. `tests/owners.test.mjs` runs code that the compiler has not accepted.

## Good to know

- Giving a record a new owner, or a link to another team, gives away all that is in it. Only `changed by` stops that.
- When a record is seen through a link, whoever fills in the form decides who sees it by choosing. Give the link a
  `where owner == me` if it should be one's own.
- A value may not move to a record that more people see (P018). The check is coarse: from one person's record to
  another's is always stopped for a protected value, also when it would have been fine. A button that also gives the
  record away is judged by who owns it when the button is done, whatever comes first in it.
- Whoever runs the server can read everything. This is about people who use the app.
- Turning `name: Text` into a `Person` finds the account with that name. Records without one are nobody's own, and the
  terminal says how many. The old names stay in a column `_was_<field>` until the record is removed.
- Not for an app with `space`, which has codes and no people (E090).
- Reading through the view cannot use an index on a hidden field. With 5,000 protected records in each of three data, a page took 30-36 ms for somebody who owns 100 of them, and 65 ms the first time.
