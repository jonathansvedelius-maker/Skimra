// Records that belong to people, against real servers: node --test tests/owners.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { running, swap } from "./people.mjs";
import { binary, root } from "./server.mjs";

const HOUSE = readFileSync(join(root, "apps", "house.skim"), "utf8");
const DAY = "9999-01-04";
const SLOT = "07:00-10:00";

async function neighbours(at) {
  for (const [name, role] of [["anna", "Resident"], ["bo", "Resident"], ["carl", "Board"]]) await at.add(name, role);
  assert.equal(await at.create("anna", "Laundry", { day: DAY, slot: SLOT }), "");
  assert.equal(await at.create("anna", "Fault", { title: "Dripping tap", place: "Flat 12", phone: "" }), "");
}

test("a neighbour sees that a time is taken, but not by whom", () =>
  running(HOUSE, async (at) => {
    await neighbours(at);
    const seen = await at.page("bo");
    assert.ok(seen.includes(SLOT) && seen.includes(DAY));
    for (const secret of ["anna", "Dripping", "Flat 12"]) assert.ok(!seen.includes(secret), `${secret} is sent to bo`);
    assert.ok((await at.page("carl")).includes("Dripping"));
    // The button is not there for bo, and asking for it anyway does not help.
    assert.match(await at.act("bo", 0, 1), /^409/);
    assert.equal((await at.list("anna", "Washing")).length, 1);
  }));

test("without the compiler, the server still keeps a record from others", () =>
  running(HOUSE, async (at) => {
    await neighbours(at);
    await at.bypass((code) => {
      // Everybody's names beside the taken times, as in a line that shows {owner}.
      const free = `columns: ["day", "slot"], order: [{field: "day", down: false, text: false}]}, "Everything is free.", (it) => {`;
      code = swap(code, free, `${free.replace(`["day", "slot"]`, "null")}\nui.text("by " + rt.person(it["owner"]) + it["owner"]);`);
      // All faults, instead of the person's own.
      code = swap(code, `{where: "(\\"owner\\" = ?)", params: [rt.stored(rt.self())]`, `{where: null, params: []`);
      // A question that only the other's record answers.
      const count = `{where: "(\\"title\\" = ?)", params: ["Dripping tap"], test: null, columns: null, order: []}`;
      return swap(code, `ui.heading("My faults");`, `ui.heading("My faults " + rt.fold("Fault", null, ${count}, null));`);
    });
    const seen = await at.page("bo");
    assert.ok(seen.includes("by 0"), seen);
    for (const secret of ["anna", "by 1", "Dripping", "Flat 12", "My faults 1"]) {
      assert.ok(!seen.includes(secret), `${secret} is sent to bo`);
    }
    // The same code shows it to those who may see it.
    for (const name of ["anna", "carl"]) {
      const own = await at.page(name);
      for (const text of ["by anna1", "Dripping", "My faults 1"]) assert.ok(own.includes(text), `${name}: ${text}`);
    }
  }));

test("without the compiler, the server still keeps a record from being changed", () =>
  running(HOUSE, async (at) => {
    await neighbours(at);
    await at.bypass((code) => {
      code = swap(code, `return ((it["owner"] === rt.self()) && rt.until(rt.today(), it["day"]));`, "return true;");
      code = swap(code, `return ((it["owner"] === rt.self()) && rt.until(rt.today(), it["leave"]));`, "return true;");
      // Cancelling a stay would now take all times and change all faults.
      const all = "{where: null, params: [], test: null, columns: null, order: []}";
      const stay = code.lastIndexOf("ctx.remove();");
      code = `${code.slice(0, stay)}ctx.change("Fault", ${all}, (it) => { it["status"] = "Fixed"; });${code.slice(stay)}`;
      return code.replaceAll(`who: ["Board"], render`, `who: ["Board", "Resident"], render`);
    });
    const refused = "403 You cannot use this button.";
    assert.equal(await at.act("bo", 0, 1), refused);
    assert.equal(await at.create("bo", "Stay", { arrive: DAY, leave: "9999-01-05" }), "");
    // Bo may remove the stay, and nothing of it is kept when the rest is refused.
    assert.equal(await at.act("bo", 1, 1), "", "A fault that bo cannot see is not there to change");
    // An owner sees the fault, but only the board changes it.
    assert.equal(await at.create("anna", "Stay", { arrive: DAY, leave: "9999-01-05" }), "");
    assert.equal(await at.act("anna", 1, 2), refused);
    assert.ok((await at.page("anna")).includes("9999-01-05"));
    assert.ok((await at.page("carl")).includes("New, reported by anna"));
    assert.equal(await at.act("anna", 0, 1), "");
  }));

test("a new account with the name of someone who was removed gets nothing of theirs", () =>
  running(HOUSE, async (at) => {
    await neighbours(at);
    at.user("remove", "anna");
    assert.ok((await at.page("carl")).includes("reported by Removed user"));
    await at.add("anna", "Resident");
    assert.equal((await at.list("anna", "MyFaults")).length, 0);
    assert.equal((await at.list("anna", "Washing")).length, 0);
    assert.ok(!(await at.page("anna")).includes("Dripping"));
    assert.match(await at.act("anna", 0, 1), /^409/);
  }));

test("names from before become the people who have those accounts", async () => {
  const before = HOUSE.replaceAll(/^ {2}(seen|changed) by .*\n/gm, "")
    .replaceAll("owner: Person", "owner: Text")
    .replace("optional Person = none", `personal Text = ""`)
    .replace("handler != none", `handler != ""`);
  assert.ok(!before.includes("Person"));
  await running(before, async (at) => {
    await neighbours(at);
    await at.add("dora", "Resident");
    assert.equal(await at.create("dora", "Fault", { title: "Cold radiator", place: "Hall", phone: "" }), "");
    assert.equal(await at.act("carl", 2, 1), "");
    at.user("remove", "dora");
    await at.restart(HOUSE);
    assert.equal((await at.list("anna", "MyFaults")).length, 1);
    assert.equal((await at.list("anna", "Washing")).length, 1);
    assert.equal((await at.list("bo", "MyFaults")).length, 0);
    const board = await at.page("carl");
    for (const text of ["Handled by carl", '"who":"carl"', "Cold radiator"]) assert.ok(board.includes(text), text);
    assert.match(at.output(), /Fault\.owner: 1 without an account/);
    await at.add("dora", "Resident");
    assert.equal((await at.list("dora", "MyFaults")).length, 0);
    // And it stays that way the next time the app starts.
    await at.restart(HOUSE);
    assert.equal((await at.list("anna", "MyFaults")).length, 1);
  });
});

const TEAMS = `app Teams
roles Board, Leader
data Team {
  name: public Text
  leader: Person
  next: optional Person = none
  given: personal Bool = false
  seen by leader, Board
  changed by leader, Board
  keep until removed "The leader decides when a team is over"
}
data Member {
  team: Team where leader == me
  phone: Text
  came: personal Int = 0
  seen by team.leader
  changed by team.leader
  keep 90 days
}
data Log { team: Team day: Date = today seen by team.leader, Board keep 90 days }
purpose Setup { reason "Give each team a leader" uses Team.leader, Team.next, Team.given, Log.team who Board }
purpose Lead { reason "Follow and reach your own team" uses Team.leader, Team.next, Team.given, Member.team, Member.phone, Member.came, Log.team who Leader }
screen Teams for Setup {
  form Team "Add"
  list Team by name { text "{name}: {leader}" if given { text "Given away" } button "Next" asks next }
  list Log { text "{day}: {team.name}" }
}
screen Mine for Lead {
  form Member "Add"
  list Team as t where leader == me by name {
    text name
    list Member where team == t {
      text "{phone} came {came}"
      button "Came" { came = came + 1 }
    }
    button "Hand over" {
      leader = next
      add Log { team = it }
      given = true
    }
    button "Remove" { remove }
  }
}`;

test("the leader of a team sees its members, and gives them away with the team", () =>
  running(TEAMS, async (at) => {
    for (const [name, role] of [["ada", "Board"], ["lo", "Leader"], ["mi", "Leader"]]) await at.add(name, role);
    const { screens } = await at.view("ada");
    const people = screens[0].nodes.find((n) => n.kind === "form").fields.find((f) => f.name === "leader").choices;
    assert.deepEqual(people.map((p) => p.label), ["ada", "lo", "mi"]);
    const id = (name) => people.find((p) => p.label === name).value;
    assert.equal(await at.create("ada", "Team", { name: "Red", leader: id("lo") }), "");
    assert.match(await at.create("ada", "Team", { name: "Blue", leader: "99" }), /cannot be chosen/);
    assert.ok(!(await at.page("lo")).includes("ada"), "A leader does not get the list of accounts");
    assert.equal(await at.create("lo", "Member", { team: "1", phone: "070-100" }), "");
    assert.match(await at.create("mi", "Member", { team: "1", phone: "070-200" }), /cannot be chosen/);
    assert.ok((await at.page("lo")).includes("070-100 came 0"));
    assert.ok(!/Red|070/.test(await at.page("mi").then((p) => p.replace(/"name":"\w+"/g, ""))));
    const buttons = (await at.list("lo", "Mine"))[0].nodes;
    const came = buttons.find((n) => n.kind === "list").items[0].nodes[1];
    const send = (name, { action, id, outer }, values) => at.post(name, "/act", { action, id, outer, values });
    assert.equal(await send("lo", came), "");
    assert.match(await send("mi", came), /^409/);
    const next = (await at.list("ada", "Teams"))[0].nodes.find((n) => n.kind === "ask");
    assert.equal(await send("ada", next, { next: id("mi") }), "");
    const over = buttons.find((n) => n.value === "Hand over");
    // The record is not lo's any more when the button does the rest, and it may still finish.
    assert.equal(await send("lo", over), "");
    assert.ok((await at.page("ada")).includes("Given away"));
    assert.ok((await at.page("mi")).includes("070-100 came 1"));
    assert.ok(!(await at.page("lo")).includes("070-100"));
    assert.match(await send("lo", came), /^409/);
  }));

test("the contract says who sees and changes the records, and which rules look at others", () => {
  const { stdout } = spawnSync(binary, ["contract", join(root, "apps", "house.skim")], { encoding: "utf8" });
  assert.match(stdout, /records of Fault\n    seen by    owner, Board\n    changed by Board\n/);
  assert.match(stdout, /steps of Fault\.status, each kept with who and when\n    New to Accepted, Rejected\n/);
  assert.match(stdout, /the rule on line \d+ looks at everybody's Laundry\.owner\n/);
});

const FAULTS = `app Faults
roles Resident, Board
data Fault { title: Text place: public Text owner: Person = me seen by owner, Board changed by Board keep 90 days }
purpose Follow { reason "Follow the faults" uses Fault.title, Fault.owner who Resident, Board }
screen Mine for Follow {
  form Fault
  list Fault where owner == me search title, owner by title { text title text owner }
  export Fault where owner == me by title { title, place, owner }
}`;

test("searching and downloading reach only what the person may see, with and without the compiler", () =>
  running(FAULTS, async (at) => {
    for (const [name, role] of [["anna", "Resident"], ["bo", "Resident"], ["carl", "Board"]]) await at.add(name, role);
    assert.equal(await at.create("anna", "Fault", { title: "Dripping tap", place: "Flat 12" }), "");
    assert.equal(await at.create("bo", "Fault", { title: "Cold radiator", place: "Hall" }), "");
    const look = async (name) => {
      const seen = await at.open(name);
      try {
        const { text } = await seen.download(0);
        const found = [];
        for (const word of ["dripping", "cold", "anna", "bo"]) found.push(await seen.search(word));
        return { text, found };
      } finally {
        seen.close();
      }
    };
    const rows = (text) => text.trim().split("\r\n").slice(1);
    const bo = await look("bo");
    assert.deepEqual(rows(bo.text), ['"Cold radiator","Hall","bo"']);
    assert.deepEqual(bo.found, [0, 1, 0, 1]);

    await at.bypass((code) => {
      const own = `where: "(\\"owner\\" = ?)", params: [rt.stored(rt.self())]`;
      assert.equal(code.split(own).length, 3);
      return code.replaceAll(own, "where: null, params: []");
    });
    // The place is public, so it is there without the rest.
    const open = await look("bo");
    assert.deepEqual(rows(open.text).sort(), ['"","Flat 12",""', '"Cold radiator","Hall","bo"']);
    assert.deepEqual(open.found, [0, 1, 0, 1]);
    const board = await look("carl");
    assert.deepEqual(board.found, [1, 1, 1, 1]);
    assert.equal(rows(board.text).length, 2);
  }));

test("without the compiler, what is drawn for many at once still keeps a record from others", () =>
  running(FAULTS, async (at) => {
    for (const name of ["cindy", "anna", "bo"]) await at.add(name, "Resident");
    assert.equal(await at.create("anna", "Fault", { title: "Dripping tap", place: "Flat 12" }), "");
    await at.bypass((code) => {
      const own = `where: "(\\"owner\\" = ?)", params: [rt.stored(rt.self())]`;
      assert.equal(code.split(own).length, 3);
      return code.replaceAll(own, "where: null, params: []");
    });
    const [cindy, anna, bo] = (await Promise.all(["cindy", "anna", "bo"].map(at.open))).map((page) => page.seen);
    try {
      const counts = [cindy.count, anna.count, bo.count];
      assert.equal(await at.create("bo", "Fault", { title: "Cold radiator", place: "Hall" }), "");
      await Promise.all([cindy.reach(counts[0] + 1), anna.reach(counts[1] + 1), bo.reach(counts[2] + 1)]);
      const textOf = (seen) => JSON.stringify(seen.state.screens);
      assert.ok(textOf(anna).includes("Dripping tap") && !textOf(anna).includes("Cold radiator"));
      assert.ok(textOf(bo).includes("Cold radiator") && !textOf(bo).includes("Dripping tap"));
      assert.ok(!textOf(cindy).includes("Dripping tap") && !textOf(cindy).includes("Cold radiator"));
    } finally {
      cindy.close();
      anna.close();
      bo.close();
    }
  }));

// Everybody is drawn in one go when something changes, and what does not depend on the person is drawn once.
// On each screen here, one thing is all that tells two of them apart.
const DESK = `app Desk roles Staff, Boss
data Note {
  title: public Text
  by: public Person = me
  state: public Choice("New", "Done") = "New" steps { "New" to "Done" }
  phone: Text
  seen by by, Boss
  changed by by, Boss
  keep 90 days
}
purpose Work { reason "Call back whoever wrote it" uses Note.phone who Staff, Boss }
screen Name who Staff, Boss { text "Hello {me}" }
screen Mine for Work { form Note text "Mine: {count(Note where by == me)}" }
screen Past who Staff, Boss { list Note where by == me { text title history state } }
screen Phone for Work { list Note where by == me { text title text phone } }
screen Finish who Staff, Boss { list Note { text title if state == "New" { button "Finish" who Boss { state = "Done" } } } }`;

test("what is drawn for many at once is what each of them gets alone, with and without the compiler", () =>
  running(DESK, async (at) => {
    const names = ["anna", "bo", "carl", "dora"];
    for (const [index, name] of names.entries()) await at.add(name, index < 2 ? "Staff" : "Boss");
    for (const name of ["anna", "bo"]) {
      assert.equal(await at.create(name, "Note", { title: `From ${name}`, phone: `070-${name}` }), "");
    }
    assert.equal(await at.act("carl", 0, 1), "");
    const together = async (title) => {
      const pages = await Promise.all(names.map(at.open));
      try {
        const counts = pages.map(({ seen }) => seen.count);
        assert.equal(await at.create("bo", "Note", { title, phone: "070-bo" }), "");
        await Promise.all(pages.map(({ seen }, index) => seen.reach(counts[index] + 1)));
        const shown = pages.map(({ seen }) => seen.state.screens);
        for (const [index, name] of names.entries()) {
          assert.deepEqual(shown[index], (await at.view(name)).screens, name);
          assert.ok(JSON.stringify(shown[index]).includes(`Hello ${name}`));
        }
        return shown.map((screens) => JSON.stringify(screens));
      } finally {
        for (const { close } of pages) close();
      }
    };
    const [anna, bo] = await together("Second");
    assert.ok(anna.includes("070-anna") && !anna.includes("070-bo"));
    assert.ok(bo.includes("070-bo") && !bo.includes("070-anna"));

    // Now both lists hold every record, so that only the server's own check tells whose they are.
    await at.bypass((code) => {
      const own = `where: "(\\"by\\" = ?)", params: [rt.stored(rt.self())]`;
      const parts = code.split(own);
      assert.equal(parts.length, 4);
      // The first one is the number of one's own, which stays.
      return `${parts[0]}${own}${parts.slice(1).join("where: null, params: []")}`;
    });
    const [first, second] = await together("Third");
    assert.ok(first.includes("070-anna") && !first.includes("070-bo"));
    assert.ok(second.includes("070-bo") && !second.includes("070-anna"));
  }));
