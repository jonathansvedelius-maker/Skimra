# Apps

Each app is a `.skim` file and a `.json` file with the steps that prove it works. `skimra test library.skim` runs the steps in `library.json`, or in a file that is named after the app, against a server and an empty database of its own. `--json` answers a program. `node --test tests/apps.mjs` runs all the apps here with the same runner, and `APP=library` one.

| Step | Does |
|---|---|
| `["add", "Book", {"title": "Emma"}]` | Submits the form. All values are texts, except `true` and `false` for Bool and a list for Choices, `{"days": ["Mon", "Tue"]}`. A record is named by the text people choose it by. A file is `{"photo": {"file": "files/lamp.png"}}`, in the folder of the steps or one inside it |
| `["refuse", "Book", {"title": ""}, "Fill in"]` | Submits the form and expects this message |
| `["press", "Shelf", "Emma", "Lend"]` | Presses the button in the row that shows the text. `null` means that no row is named |
| `["press", "Shelf", "Emma", "Lend", {"borrower": "Anna"}]` | Presses a button that `asks`, with these values |
| `["stop", "Shelf", "Emma", "Remove", "it is used"]` | Presses the button and expects this message. Values can follow |
| `["see", "Shelf", "Emma", "Lent"]` | The screen shows every text |
| `["not", "Shelf", "Emma"]` | The screen shows none of the texts, and none of them can be chosen or is filled in there |
| `["search", "Shelf", "emm"]` | Types in the search fields of the screen, until another `search`. `""` clears them |
| `["opens", "Repairs", "Lamp", "photo"]` | This user can open the picture or file with this label in the row that shows the text |
| `["missing", "Shelf", "Emma", "Remove"]` | There is no such button, download or file for this user in the row that shows the text. `null` means anywhere |
| `["download", "Shelf", "Download the list", "Emma"]` | Presses the download, whose file holds every text |
| `["log", "Lent: Emma"]` | The line was logged since the last step that did something |
| `["later", "30 days"]` | Moves the clock of the app forward, and lets the server remove what is over. Also `"2 hours"` and `"5 minutes"`, or a day and a time, `"2099-05-01 09:30"`. A day alone is the middle of that day |
| `["as", "anna", "Staff"]` | Continues as this user, who is created the first time. In a space they get a code for the role |
| `["visitor"]` | Continues without logging in or a code |
| `["receipt", "Eva"]` | Names the receipt that the last form gave |
| `["sent", "Eva", "0701234567"]` | The receipt opens and shows every text |
| `["alter", "Eva", {"phone": "1"}, "Fill in"]` | Changes with the receipt, and expects this message when there is one |
| `["cancel", "Eva"]` | Cancels with the receipt |
| `["lapsed", "Eva"]` | The receipt opens nothing any more |
| `["start", "anna", {"name": "Cup"}]` | Starts a space from the front page and continues in it, as whoever started it |
| `["unstarted", {"name": ""}, "Fill in"]` | Starts a space and expects this message |
| `["gone"]` | The space has been removed |
| `["open", "Records"]` | Opens the purpose `Records`, which says `open for`. Until then its screens are absent |
| `["absent", "Admin"]` | The current user has no such screen, or has not opened it |
| `["gives", "Trips", "Lake"]` | What the api `Trips` gives holds every text. The name of a value is not enough |
| `["hides", "Trips", "Lake"]` | It holds none of the texts, also not inside a word: `Jo` is in `Joinery` |
| `["do", "Trips", "Lake", "bookings.cancel"]` | Presses a button of the api, or sends a form, in the row that holds the text. `null` means that no row is named. Values can follow |
| `["deny", "Trips", null, "book", {"name": ""}, "Fill in"]` | Does the same and expects this message |

A step must mean one thing. When a text is in several rows that differ, the step fails and lists them: write more of the row, also over several of its texts, `"Emma | Lent"`. All of a text goes before a part of it. When a name can still be chosen in a form, `not` cannot say that a list has lost it: say with `see` what the list shows instead, such as the text for an empty list. `absent` and `missing` must name something that the app has.

`["later", "2099-05-01"]` as the first step makes `today` the same every time the steps are run. Everybody who was logged in is still logged in after a `later`, also when their login has ended. Only `skimra test` can move a clock: nothing in the server can.

Every button of the apps here must be pressed at least once. `skimra test` only says how many were not.
