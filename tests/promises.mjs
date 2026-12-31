// What Skimra promises, one mistake at a time. docs/niche.md says why these and not others.
// node tests/promises.mjs
//
// Each promise starts from an app that is accepted, makes one mistake in it, and says what has to happen.
// A promise with `waits` is not kept yet. It was written before the code, and it fails the run when it
// starts to hold, so that nobody forgets to say so. A test here is never changed to fit the code.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const skimra = join(root, "target/release", process.platform === "win32" ? "skimra.exe" : "skimra");
const folder = mkdtempSync(join(tmpdir(), "skimra-promises-"));

const trips = `app Trips
roles Guest, Leader

data Trip {
  title: public Text
  note: Text = ""
}

data Signup {
  trip: public Trip
  name: Text
  phone: Text
  owner: Text = me
  keep 90 days
}

purpose Mine {
  reason "Let people handle their own signup"
  uses Signup.name, Signup.owner
  who Guest
}

purpose Calling {
  reason "Call people about the trip"
  uses Signup.name, Signup.phone
  who Leader
}

screen Start for Mine {
  heading "My trips"
  list Signup where owner == me empty "None yet." {
    text name
    button "Cancel" { remove }
  }
}

screen Calls for Calling {
  heading "Signups"
  form Signup "Add"
  list Signup empty "None yet." {
    text name
    phone phone
    text trip.title
  }
}

screen Plan who Leader {
  heading "Trips"
  form Trip "Add"
  list Trip empty "None yet." {
    text title
    text note
    button "Clear" { note = "" }
  }
}
`;

// The same app where the data itself says whose the records are.
const owned = trips
  .replace("owner: Text = me", "owner: Person = me\n  seen by owner, Leader\n  changed by owner")
  .replace("note: Text = \"\"", "note: Text = \"\"\n  seen by Leader\n  changed by Leader");

const stepped = `app Faults
roles Guest, Leader

data Fault {
  title: Text
  owner: Person = me
  state: Choice("New", "Accepted", "Fixed") = "New" steps {
    "New" to "Accepted"
    "Accepted" to "Fixed"
  }
  seen by owner, Leader
  changed by Leader
  keep 90 days
}

purpose Follow {
  reason "Follow what was reported"
  uses Fault.title, Fault.owner
  who Guest
}

purpose Repair {
  reason "Repair what was reported"
  uses Fault.title
  who Leader
}

screen Mine for Follow {
  form Fault "Send"
  list Fault where owner == me empty "None yet." {
    text title
    history state
  }
}

screen Work for Repair {
  list Fault empty "None yet." {
    text title
    if state == "New" {
      button "Accept" { state = "Accepted" }
    }
    if state == "Accepted" {
      button "Fixed" { state = "Fixed" }
    }
  }
}
`;

// The same app with a page of its own. docs/api.md says what an `api` is.
const own = `${owned}
api Page for Mine {
  signups: list Signup where owner == me {
    name
    cancel: button { remove }
  }
}
`;

const swap = (from, to) => (app) => {
  if (!app.includes(from)) throw new Error(`The app has no ${from}`);
  return app.replace(from, to);
};
const calls = "    text trip.title\n";
const mine = "    text name\n    button \"Cancel\"";

// `stops`: the check refuses it, with one of these codes. `tells`: the comparison with the app before the
// mistake says that somebody can do more, and names these. `quiet`: the comparison finds nothing.
const promises = [
  { id: "A1", story: "A role is shown a field that its purpose does not have", app: trips,
    mistake: swap(mine, `    text name\n    text phone\n    button "Cancel"`), stops: ["P006"] },
  { id: "A2", story: "A protected field ends up on a page for anyone", app: trips,
    mistake: (app) => `${app}\nscreen Out who anyone {\n  heading "Trips"\n  list Signup empty "None yet." { text phone }\n}\n`, stops: ["P006"] },
  { id: "A3", story: "A new field is added and nobody decides who may see it", app: trips,
    mistake: swap("  phone: Text\n", "  phone: Text\n  allergy: Text\n"), stops: ["P006", "S011"] },
  { id: "A4", story: "A protected value is written to the log", app: trips,
    mistake: swap(calls, `${calls}    button "Called" { log(phone) }\n`), stops: ["P001"] },
  { id: "A5", story: "A condition gives away a protected value that is never shown", app: trips,
    mistake: swap(calls, `${calls}    button "Called" { if name == "Anna" { log("yes") } }\n`), stops: ["P003"] },
  { id: "A6", story: "A protected value is copied to an open field", app: trips,
    mistake: swap(calls, `${calls}    button "Note" { let copied = phone change Trip where title != "" { note = copied } }\n`), stops: ["P002", "P003"] },
  { id: "A7", story: "A number on a page for anyone gives away a protected value", app: trips,
    mistake: (app) => `${app}\nscreen Out who anyone {\n  heading "Trips"\n  let known = count(Signup where name == "Anna")\n  text "{known} called Anna"\n}\n`, stops: ["P006"] },
  { id: "A8", story: "A value collected for one purpose moves to a field that another purpose shows", app: trips,
    mistake: swap(calls, `${calls}    button "Swap" { name = phone }\n`), stops: ["P007"] },

  { id: "B1", story: "An edit lets a role see one more field, with the purpose widened to match", app: trips,
    mistake: (app) => swap(mine, `    text name\n    text phone\n    button "Cancel"`)(swap("uses Signup.name, Signup.owner", "uses Signup.name, Signup.owner, Signup.phone")(app)),
    tells: ["Guest", '"Phone"'] },
  { id: "B2", story: "An edit turns only my records into everybody's", app: trips,
    mistake: swap("list Signup where owner == me empty", "list Signup empty"), tells: ["Guest", '"Name"', "Before: only their own"],
    // The owner is still used, so nothing else stops it.
    also: swap("    button \"Cancel\"", "    text owner\n    button \"Cancel\"") },
  { id: "B3", story: "An edit lets one more role open a screen", app: trips,
    mistake: swap("uses Signup.name, Signup.phone\n  who Leader", "uses Signup.name, Signup.phone\n  who Leader, Guest"),
    tells: ["Guest", '"Phone"'] },
  { id: "B4", story: "An edit marks a protected field as public", app: trips,
    mistake: swap("  phone: Text\n", "  phone: public Text\n"),
    also: swap("uses Signup.name, Signup.phone", "uses Signup.name"), tells: ['"Phone"'] },
  { id: "B5", story: "An edit starts to log what the purpose now allows", app: trips,
    mistake: swap(calls, `${calls}    button "Called" { log(phone) }\n`),
    also: swap("uses Signup.name, Signup.phone", "uses Signup.name, Signup.phone to log"), tells: ['"Phone"', "log"] },
  { id: "B6", story: "Only spaces and a comment change", app: trips,
    mistake: swap("  heading \"My trips\"", "\n  // why: people look here first\n  heading \"My trips\""), quiet: true },

  { id: "C1", story: "Somebody forgets that a list is only mine", app: owned,
    mistake: swap("list Signup where owner == me empty", "list Signup empty"), stops: "P" },
  { id: "C2", story: "A role that may see records also removes them", app: owned,
    mistake: swap(calls, `${calls}    button "Remove" { remove }\n`), stops: "P" },
  { id: "C3", story: "The number of other people's records with some value is shown", app: owned,
    mistake: swap("  heading \"My trips\"", "  heading \"My trips\"\n  let known = count(Signup where name == \"Anna\")\n  text \"{known} called Anna\""), stops: "P" },
  { id: "C4", story: "Records have an owner but nobody has said who sees them", app: owned,
    mistake: swap("\n  seen by owner, Leader\n  changed by owner", ""), stops: "" },

  { id: "E1", story: "A button skips a step", app: stepped,
    mistake: swap('button "Accept" { state = "Accepted" }', 'button "Accept" { state = "Fixed" }'), stops: ["E132"] },
  { id: "E1b", story: "An edit allows one more step", app: stepped,
    mistake: swap('"New" to "Accepted"\n', '"New" to "Accepted", "Fixed"\n'),
    also: swap('button "Accept" { state = "Accepted" }', 'button "Accept" { state = "Accepted" }\n      button "Skip" { state = "Fixed" }'),
    tells: ["Leader", '"New" to "Fixed"'] },
  { id: "E1c", story: "Who took the steps is shown to somebody whose purpose does not have it", app: stepped,
    mistake: swap("    history state\n", "    history state with person\n"), stops: ["P006"] },
  { id: "E2", story: "A place in line gives away what decides it", app: owned,
    mistake: swap("\n  seen by owner, Leader", "\n  places 1 where phone != \"none\"\n  seen by owner, Leader"),
    also: swap(mine, "    text name\n    text waiting\n    button \"Cancel\""), stops: ["P006"] },

  { id: "G1", story: "A page of your own is given a field that the purpose does not have", app: own,
    mistake: swap("    cancel: button", "    phone\n    cancel: button"), stops: ["P006"] },
  { id: "G2", story: "A page of your own is given everybody's records", app: own,
    mistake: swap("signups: list Signup where owner == me {", "signups: list Signup {"), stops: ["P015"] },
  { id: "G3", story: "A number for a page of your own is decided by a protected value", app: own,
    mistake: swap("  signups: list", "  known: count(Signup where phone == \"1\")\n  signups: list"), stops: "P" },
  { id: "G4", story: "A page of your own that anyone can read is given a protected field", app: own,
    mistake: (app) => `${app}\napi Out who anyone {\n  trips: list Trip {\n    title\n    note\n  }\n}\n`, stops: "P" },
  { id: "G5", story: "An app that only had its own pages starts to give data to another page", app: owned,
    mistake: () => own, tells: ["Guest", '"Name"', "page of your own"] },
  { id: "G6", story: "A page of your own gets one more field, with the purpose widened to match", app: own,
    mistake: swap("    cancel: button", "    phone\n    cancel: button"),
    also: swap("uses Signup.name, Signup.owner", "uses Signup.name, Signup.owner, Signup.phone"),
    tells: ["Guest", '"Phone"', "page of your own"] },
  { id: "G7", story: "A button for a page of your own skips a step", app: `${stepped}
api Board for Repair {
  faults: list Fault {
    title
    if state == "New" { accept: button { state = "Accepted" } }
  }
}
`,
    mistake: swap('{ state = "Accepted" } }\n  }', '{ state = "Fixed" } }\n  }'), stops: ["E132"] },
];

function run(command, ...args) {
  const { status, stdout, stderr } = spawnSync(skimra, [command, ...args], { encoding: "utf8" });
  return { ok: status === 0, said: `${stdout}${stderr}` };
}

function file(name, text) {
  const path = join(folder, name);
  writeFileSync(path, text);
  return path;
}

/** Why the promise does not hold, or nothing. */
function broken({ id, app, mistake, also = (a) => a, stops, tells }) {
  const before = file(`${id}-before.skim`, app);
  const start = run("check", before);
  if (!start.ok) return `the app is stopped before the mistake: ${start.said.split("\n")[0]}`;
  const after = file(`${id}-after.skim`, also(mistake(app)));
  const checked = run("check", after);
  if (stops !== undefined) {
    if (checked.ok) return "the mistake is accepted";
    const codes = checked.said.match(/^[EPSR]\d{3}/gm) ?? [];
    const right = typeof stops === "string" ? codes.some((c) => c.startsWith(stops)) : codes.some((c) => stops.includes(c));
    return right ? undefined : `stopped for another reason: ${codes.join(", ")}`;
  }
  if (!checked.ok) return `the changed app is stopped: ${checked.said.split("\n")[0]}`;
  const compared = run("contract", after, "--from", before);
  if (compared.said.includes("Unknown option")) return "there is no comparison";
  if (!tells) return compared.ok ? undefined : "a change of only spaces is reported";
  if (compared.ok) return "nobody is told";
  const missing = tells.filter((word) => !compared.said.includes(word));
  return missing.length ? `the comparison does not say ${missing.join(", ")}` : undefined;
}

let failed = 0;
let kept = 0;
for (const promise of promises) {
  const why = broken(promise);
  const wrong = promise.waits ? !why : why;
  if (wrong) failed++;
  if (!why) kept++;
  const state = why ? (promise.waits ? `waits for ${promise.waits}` : "BROKEN") : promise.waits ? "KEPT NOW, remove waits" : "kept";
  console.log(`${promise.id}  ${state.padEnd(23)} ${promise.story}${why ? `\n    ${why}` : ""}`);
}
rmSync(folder, { recursive: true, force: true });
console.log(`\n${kept} of ${promises.length} promises are kept.`);
process.exit(failed ? 1 : 0);
