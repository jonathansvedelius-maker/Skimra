# Skimra in colour

Made by `node brand/code/build.mjs`. Kvasir colours the code when this file is open as a page.

## A whole app: what is collected, why, and who sees it

```skimra
app DayTrip

roles Organiser, Driver

data Guest {
  name: public Text
  number: Text
  keep 90 days
}

purpose Contact {
  reason "Call if the bus is late"
  uses Guest.number
  who Organiser, Driver
}

screen Contacts for Contact {
  form Guest "Add a guest"
  list Guest by name {
    text name
    phone number
  }
}
```

## Each booking belongs to somebody, and goes after 30 days

```skimra
app Laundry

roles Resident, Board

data Slot {
  day: public Date
  owner: Person = me
  seen by owner, Board
  changed by owner
  unique day "That day is taken."
  keep 30 days after day
}

purpose Booking {
  reason "Share the laundry room"
  uses Slot.owner
  who Resident, Board
}

screen Days for Booking {
  form Slot "Book"
  list Slot where owner == me by day {
    text "{day} is yours"
    button "Cancel" { remove }
  }
}
```

## A protected number on a page for anyone is stopped

```skimra
screen Seats who anyone {
  list Guest { text number }
}
```

Skimra answers:

```text
P006: number is protected, so a screen for anyone cannot read it.
= Show something open, or move it to a screen for a role.
```

## What a change means, before anybody approves it

```skimra
screen Mine "Min grupp" for Training {
  heading "Barnen i min grupp"
  list Child by name empty "Du har inga barn i din grupp." {
    text name
    text "{team.name}, tränare {team.trainer}"
    phone phone
    text health
  }
}
```

Skimra answers:

```text
MER Tränare på "Min grupp"
  Kan se "Barnets namn", "Telefon till vårdnadshavare" och "Hälsa och allergier". Gäller alla Barn. Förut: bara Barn där den inloggade är "Tränare" för "Grupp". (rad 50, 52, 53)
  Kan se "Grupp", "Gruppens namn" för "Grupp" och "Tränare" för "Grupp". Gäller alla Barn. (rad 51)
MER Vilka som får se Barn: alla med rollen Tränare och alla med rollen Kansliet. Förut: alla med rollen Kansliet och den som står som "Tränare" för "Grupp".
Dessutom 4 mer tekniskt om samma uppgifter. Allt visas med --json.
```
