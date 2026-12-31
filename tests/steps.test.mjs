// Steps, their history, and lines for a limited number of places, against real servers:
// node --test tests/steps.test.mjs
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { running, swap } from "./people.mjs";
import { root } from "./server.mjs";

const HOUSE = readFileSync(join(root, "apps", "house.skim"), "utf8");
const COURSES = readFileSync(join(root, "apps", "courses.skim"), "utf8");
const STEPS = / steps \{[^}]*\}/g;

const every = (nodes) => nodes.flatMap((n) => [n, ...(n.items ?? []).flatMap((i) => every(i.nodes))]);
const nodesOf = async (at, name, screen) => every((await at.view(name)).screens.find((s) => s.name === screen).nodes);
const historyOf = async (at, name, screen) => (await nodesOf(at, name, screen)).filter((n) => n.kind === "history");
const press = async (at, name, screen, label, row = 0, values = undefined) => {
  const found = (await nodesOf(at, name, screen)).filter((n) => n.value === label && n.action !== undefined)[row];
  assert.ok(found, `${name} has no button ${label}`);
  const { action, id, outer } = found;
  return at.post(name, "/act", { action, id, outer, values });
};
// Looks in the file while the server is running, which only reads.
const stored = (at, sql) => {
  const db = new DatabaseSync(at.file.replace(/skim$/, "db"), { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
};

async function house(at) {
  for (const [name, role] of [["anna", "Resident"], ["bo", "Resident"], ["carl", "Board"]]) await at.add(name, role);
  assert.equal(await at.create("anna", "Fault", { title: "Dripping tap", place: "Flat 12", phone: "" }), "");
}

test("each step is written by itself, and only those who may see the record see it", () =>
  running(HOUSE, async (at) => {
    await house(at);
    assert.equal(await press(at, "carl", "Repair", "Accept"), "");
    assert.equal(await press(at, "carl", "Repair", "Order repair"), "");
    const [board] = await historyOf(at, "carl", "Repair");
    assert.deepEqual(board.steps.map((s) => [s.value, s.who]), [["New to Accepted", "carl"], ["Accepted to Ordered", "carl"]]);
    assert.match(board.steps[0].at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    // Whoever reported it sees the steps, and not who took them.
    const [own] = await historyOf(at, "anna", "MyFaults");
    assert.deepEqual(own.steps.map((s) => [s.value, s.who]), [["New to Accepted", undefined], ["Accepted to Ordered", undefined]]);
    assert.ok(!(await at.page("anna")).includes("carl"));
    assert.ok(!(await at.page("bo")).includes("Ordered"));
    at.user("remove", "carl");
    await at.add("dora", "Board");
    assert.equal((await historyOf(at, "dora", "Repair"))[0].steps[0].who, "Removed user");
  }));

test("without the compiler, the server still refuses a step that is not there", () =>
  running(HOUSE, async (at) => {
    await house(at);
    await at.bypass((code) => {
      code = swap(code, `it["status"] = "Rejected";`, `it["status"] = "Fixed";`);
      // Two steps in one press, where the second is not allowed.
      code = swap(code, `it["status"] = "Accepted";`, `it["status"] = "Accepted"; ctx.save(); it["status"] = "New";`);
      // A new record that has already come a long way.
      return code.replaceAll(`fill: () => "New"`, `fill: () => "Fixed"`);
    });
    assert.equal(await press(at, "carl", "Repair", "Reject"), "400 status cannot go from New to Fixed.");
    assert.equal(await press(at, "carl", "Repair", "Accept"), "400 status cannot go from Accepted to New.");
    // Nothing of a refused button is kept, not even the step before.
    assert.deepEqual((await historyOf(at, "carl", "Repair"))[0].steps, []);
    assert.ok((await at.page("carl")).includes("New, reported by anna"));
    assert.match(await at.create("anna", "Fault", { title: "Lamp", place: "Hall", phone: "" }), /^400 .*must be one of: New/);
  }));

test("without the compiler, the history is still only for those who may see the record", () =>
  running(HOUSE, async (at) => {
    await house(at);
    assert.equal(await press(at, "carl", "Repair", "Accept"), "");
    await at.bypass((code) => {
      const show = `ui.history(it._id, "Fault", "status", true);\nui.history(1, "Fault", "status", true);`;
      return swap(code, `ui.heading("Our house");`, `ui.heading("Our house");\n{ const it = { _id: 1 }; ${show} }`);
    });
    assert.equal((await historyOf(at, "bo", "Home")).length, 0);
    assert.ok(!(await at.page("bo")).includes("Accepted"));
    assert.equal((await historyOf(at, "anna", "Home")).length, 2);
  }));

test("a history goes with its record, and records from before there were steps have none", () => {
  const before = HOUSE.replaceAll(STEPS, "").replaceAll(/^ +history .*\n/gm, "").replace(", Fault.status.person", "");
  return running(before, async (at) => {
    await house(at);
    assert.equal(await press(at, "carl", "Repair", "Accept"), "");
    assert.equal(stored(at, "SELECT * FROM _steps").length, 0);
    const wash = HOUSE.replace("history status with person", `history status with person\n    button "Remove" { remove }`);
    await at.restart(wash);
    assert.deepEqual((await historyOf(at, "carl", "Repair"))[0].steps, []);
    assert.equal(await press(at, "carl", "Repair", "Order repair"), "");
    assert.equal(stored(at, "SELECT * FROM _steps").length, 1);
    assert.equal(await press(at, "carl", "Repair", "Remove"), "");
    assert.equal(stored(at, "SELECT * FROM _steps").length, 0);
    // A value that is no choice any more stays, and the terminal says so.
    assert.equal(await at.create("anna", "Fault", { title: "Lamp", place: "Hall", phone: "" }), "");
    await at.restart(HOUSE.replaceAll('"New"', '"Reported"'));
    assert.ok((await at.page("carl")).includes("New, reported by anna"));
    assert.match(at.output(), /Fault\.status: 1 with a value that has no steps/);
  });
});

const ASKED = `app Asked
roles Guest, Staff
data Case {
  title: Text
  owner: Person = me
  state "Stage": personal Choice("New", "Open", "Done") = "New" steps { "New" to "Open" "Open" to "Done", "New" }
  seen by owner, Staff
  changed by Staff
  keep 90 days
}
purpose Follow { reason "Follow your own case" uses Case.title, Case.owner, Case.state who Guest }
purpose Handle { reason "Handle the cases" uses Case.title, Case.owner, Case.state, Case.state.person who Staff }
screen Mine for Follow { form Case list Case where owner == me { text title text state } }
screen All for Handle { list Case { text title text owner button "Move" asks state history state with person } }`;

test("a person who chooses a step only gets those there are, and it is sealed like the field", () =>
  running(ASKED, async (at) => {
    await at.add("gia", "Guest");
    await at.add("sam", "Staff");
    assert.equal(await at.create("gia", "Case", { title: "Lost key" }), "");
    const offered = async () => (await nodesOf(at, "sam", "All")).find((n) => n.kind === "ask").fields[0].choices.map((c) => c.value);
    assert.deepEqual(await offered(), ["New", "Open"]);
    assert.equal(await press(at, "sam", "All", "Move", 0, { state: "Done" }), "400 Stage cannot go from New to Done.");
    // To leave it as it is takes no step.
    assert.equal(await press(at, "sam", "All", "Move", 0, { state: "New" }), "");
    assert.equal(await press(at, "sam", "All", "Move", 0, { state: "Open" }), "");
    assert.deepEqual(await offered(), ["New", "Open", "Done"]);
    assert.deepEqual((await historyOf(at, "sam", "All"))[0].steps.map((s) => s.value), ["New to Open"]);
    const [row] = stored(at, "SELECT was, became, person FROM _steps");
    assert.ok(row.was instanceof Uint8Array && row.became instanceof Uint8Array);
    // What is no longer protected is opened, and the other way around.
    await at.restart(ASKED.replace("personal Choice", "public Choice").replaceAll("Case.state,", "").replace(", Case.state who", " who"));
    await offered();
    assert.equal(stored(at, "SELECT was FROM _steps")[0].was, "New");
    await at.restart(ASKED);
    await offered();
    assert.ok(stored(at, "SELECT was FROM _steps")[0].was instanceof Uint8Array);
    assert.deepEqual((await historyOf(at, "sam", "All"))[0].steps.map((s) => s.value), ["New to Open"]);
  }));

async function courses(at, seats) {
  await at.add("lena", "Leader");
  await at.add("karin", "Office");
  const form = (await nodesOf(at, "karin", "Plan")).find((n) => n.kind === "form");
  const leader = form.fields.find((f) => f.name === "leader").choices.find((c) => c.label === "lena").value;
  for (const [name, count] of seats) {
    assert.equal(await at.create("karin", "Course", { name, leader, starts: "9999-02-01", seats: String(count) }), "");
  }
}
const enrol = (at, name, course = "1") => at.create(name, "Entry", { course, wish: "" });
// 0 for a place, or the number in line.
const place = async (at, name) => {
  const texts = (await nodesOf(at, name, "Mine")).map((n) => n.value ?? "");
  const waits = texts.map((t) => t.match(/nummer (\d+) i kön/)?.[1]).filter(Boolean);
  return waits.length ? Number(waits[0]) : texts.includes("Du har plats.") ? 0 : null;
};
const places = (at, names) => Promise.all(names.map((name) => place(at, name)));

test("two who press at the same time never get the same place, and the next moves up", () =>
  running(COURSES, async (at) => {
    await courses(at, [["Akvarell", 1], ["Bokbinderi", 2]]);
    const all = ["anna", "bo", "cia", "dan"];
    for (const name of all) await at.add(name, "Participant");
    assert.deepEqual(await Promise.all(all.map((name) => enrol(at, name))), ["", "", "", ""]);
    const got = await places(at, all);
    assert.deepEqual([...got].sort(), [0, 1, 2, 3]);
    const order = [...all].sort((a, b) => got[all.indexOf(a)] - got[all.indexOf(b)]);
    // Each course has a limit and a line of its own.
    for (const name of order.slice(0, 3)) assert.equal(await enrol(at, name, "2"), "");
    const text = (await nodesOf(at, order[2], "Open")).map((n) => n.value ?? "").join("|");
    assert.match(text, /2 av 2 platser är tagna\|1 i kö.*1 av 1 platser är tagna\|3 i kö/);
    // Nobody learns who the others are.
    for (const name of all) {
      const page = await at.page(name);
      for (const other of all) if (other !== name) assert.ok(!page.includes(`"${other}"`), `${name} sees ${other}`);
    }
    assert.equal(await press(at, order[0], "Mine", "Avboka", 1), "");
    assert.deepEqual(await places(at, order.slice(1, 2)), [0]);
    assert.equal(await press(at, "karin", "Plan", "Ändra antal platser", 1, { seats: "3" }), "");
    assert.equal(await place(at, order[3]), 0);
    // Fewer places puts the last ones back in line, in the same order.
    assert.equal(await press(at, "karin", "Plan", "Ändra antal platser", 1, { seats: "1" }), "");
    assert.equal(await place(at, order[3]), 2);
    // Whoever comes back is last.
    assert.equal(await enrol(at, order[0]), "");
    assert.equal(await at.restart(COURSES), undefined);
    assert.equal(await place(at, order[3]), 2);
  }));

const TABLE = `app Table
roles Guest, Staff
data Booking {
  people: public Int
  owner: Person = me
  left: public Bool = false
  arm: public Bool = false
  seen by owner, Staff
  changed by Staff
  places 1 where not left
  keep 90 days
}
purpose Eat { reason "Know if there is a table" uses Booking.owner who Guest }
purpose Serve { reason "Seat the guests" uses Booking.owner who Staff }
screen Mine for Eat { form Booking list Booking where owner == me { text people text "{placed} {waiting}" } }
screen All for Serve {
  text "{count(Booking where placed)} of {count(Booking)}"
  list Booking by waiting {
    text "{owner} {placed} {waiting}"
    button "Leave" { left = true arm = placed }
    button "Return" { left = false arm = placed }
    if arm { text "armed" }
  }
}`;

test("who leaves the line and comes back is last, and a button sees the line as it is now", () =>
  running(TABLE.replace(" places 1 where not left", "").replaceAll(/placed|waiting/g, "left"), async (at) => {
    for (const name of ["ada", "ben", "cy"]) {
      await at.add(name, "Guest");
      assert.equal(await at.create(name, "Booking", { people: "2" }), "");
    }
    await at.add("sam", "Staff");
    // Those from before there was a line stand in the order they came.
    await at.restart(TABLE);
    const lines = async () => (await nodesOf(at, "sam", "All")).filter((n) => n.kind === "text").map((n) => n.value);
    assert.deepEqual(await lines(), ["1 of 3", "ada Yes 0", "ben No 1", "cy No 2"]);
    assert.equal(await press(at, "sam", "All", "Leave", 0), "");
    assert.deepEqual((await lines()).sort(), ["1 of 3", "ada No 0", "ben Yes 0", "cy No 1"]);
    const row = (await at.list("sam", "All")).findIndex((i) => i.nodes[0].value === "ada No 0");
    assert.equal(await press(at, "sam", "All", "Return", row), "");
    assert.deepEqual(await lines(), ["1 of 3", "ben Yes 0", "cy No 1", "ada No 2"]);
    // An account that is removed leaves its record, which keeps its place until somebody frees it.
    at.user("remove", "ben");
    assert.deepEqual((await lines())[1], "Removed user Yes 0");
  }));

const HIDDEN = `app Hidden
roles Member, Admin
data Course { title: public Text seats: Int owner: Person = me seen by owner, Admin changed by Admin keep 90 days }
data Entry { course: public Course places course.seats for each course keep 90 days }
purpose P { reason "Needed for testing" uses Course.seats, Course.owner who Member, Admin }
screen S for P { form Course form Entry list Course where owner == me { text title text seats } }
screen T for P { list Entry where course.owner == me { text course.title text "{placed} {waiting}" } }`;

test("without the compiler, the server still keeps the number of places from those who may not see it", () =>
  running(HIDDEN, async (at) => {
    await at.add("anna", "Member");
    await at.add("bo", "Member");
    await at.add("carl", "Admin");
    assert.equal(await at.create("anna", "Course", { title: "Pottery", seats: "1" }), "");
    for (let i = 0; i < 2; i++) assert.equal(await at.create("anna", "Entry", { course: "1" }), "");
    // Everybody gets the whole list.
    const own = `(it) => (rt.get("Course", it["course"])["owner"] === rt.self())`;
    await at.bypass((code) => swap(code, own, "null"));
    const lines = async (name) => (await nodesOf(at, name, "T")).filter((n) => / \d$/.test(n.value)).map((n) => n.value).sort();
    assert.deepEqual(await lines("anna"), ["No 1", "Yes 0"]);
    assert.deepEqual(await lines("carl"), ["No 1", "Yes 0"]);
    assert.deepEqual(await lines("bo"), ["No 0", "No 0"]);
  }));

// Copies the first record until there are so many. They stand in the line in the order they were made.
async function many(at, source, count) {
  const db = new DatabaseSync(at.file.replace(/skim$/, "db"));
  const { name } = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('data_Entry', 'data_Booking')").get();
  const columns = db.prepare(`PRAGMA table_info("${name}")`).all().map((c) => `"${c.name}"`).filter((c) => c !== '"_id"');
  const values = columns.map((c) => (c === '"_turn"' ? "0" : c)).join(", ");
  const copy = db.prepare(`INSERT INTO "${name}" (${columns.join(", ")}) SELECT ${values} FROM "${name}" ORDER BY _id LIMIT 1`);
  db.exec("BEGIN");
  for (let n = db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n; n < count; n++) copy.run();
  db.exec("COMMIT");
  db.close();
  await at.restart(source);
}

test("a long line gives the same numbers as a short one, also to somebody who may not see all of it", () =>
  running(TABLE, async (at) => {
    for (const [name, role] of [["ada", "Guest"], ["ben", "Guest"], ["sam", "Staff"]]) await at.add(name, role);
    assert.equal(await at.create("ada", "Booking", { people: "2" }), "");
    await many(at, TABLE, 450);
    assert.equal(await at.create("ben", "Booking", { people: "2" }), "");
    const lines = async (name, screen) => (await nodesOf(at, name, screen)).filter((n) => n.kind === "text").map((n) => n.value);
    const all = await lines("sam", "All");
    assert.deepEqual(all.slice(0, 4), ["1 of 451", "ada Yes 0", "ada No 1", "ada No 2"]);
    assert.deepEqual(await lines("ben", "Mine"), ["2", "No 450"]);
    // The first leaves, and everybody moves up at once.
    assert.equal(await press(at, "sam", "All", "Leave", 0), "");
    assert.deepEqual(await lines("ben", "Mine"), ["2", "No 449"]);
    assert.ok(!(await at.page("ben")).includes("ada"));
  }));

test("without the compiler, a long line does not tell the number of places either", () =>
  running(HIDDEN, async (at) => {
    for (const [name, role] of [["anna", "Member"], ["bo", "Member"]]) await at.add(name, role);
    assert.equal(await at.create("anna", "Course", { title: "Pottery", seats: "3" }), "");
    assert.equal(await at.create("anna", "Entry", { course: "1" }), "");
    await many(at, HIDDEN, 300);
    const own = `(it) => (rt.get("Course", it["course"])["owner"] === rt.self())`;
    await at.bypass((code) => swap(code, own, "null"));
    const lines = async (name) => (await nodesOf(at, name, "T")).filter((n) => / \d+$/.test(n.value)).map((n) => n.value);
    // The newest are shown first.
    assert.deepEqual((await lines("anna")).slice(0, 2), ["No 297", "No 296"]);
    assert.deepEqual([...new Set(await lines("bo"))], ["No 0"]);
  }));

const TWICE = `app Twice
roles Staff
data Row { n: public Int }
screen S who Staff { form Row list Row { text n } button "All" { change Row { n = n + 1 change Row { n = n + 1 } } } }`;

test("a change that reaches a record that is still to come is not lost", () =>
  running(TWICE, async (at) => {
    await at.add("sam", "Staff");
    for (let i = 0; i < 2; i++) assert.equal(await at.create("sam", "Row", { n: "0" }), "");
    assert.equal(await press(at, "sam", "S", "All"), "");
    const rows = (await nodesOf(at, "sam", "S")).filter((n) => n.kind === "text").map((n) => n.value);
    assert.deepEqual(rows, ["3", "3"]);
  }));
