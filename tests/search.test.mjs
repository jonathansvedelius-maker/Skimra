// Searching in a list, tried against real servers: node --test tests/search.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { running } from "./everyday.mjs";

const CLUB = `app Club
roles Staff, Board
data Team { title: public Text }
data Member { team: public Team name: Text phone: Text born: public Int gone: Bool = false keep 90 days }
purpose Contact { reason "Reach the members" uses Member.name, Member.phone who Staff }
screen Members for Contact {
  heading "{count(Member)} members"
  form Team
  form Member
  list Member where not gone search name, phone, team.title, born by name { text name text phone button "Leave" { gone = true } }
}
screen Teams who Staff, Board { list Team by title { text title } }`;

const names = (list) => list.items.map((item) => item.nodes[0].value);

test("each page searches for itself, in protected fields, links and numbers, beyond what is shown", () =>
  running(CLUB, async ({ open, signIn, app, file }) => {
    const cookie = await signIn("anna", "Staff");
    const [one, two] = [await open(cookie), await open(cookie)];
    for (const title of ["Eagles", "Bears"]) assert.equal((await one.send("/create", { data: "Team", values: { title } })).message, null);
    const add = async (name, phone, team = "1", born = "1990") =>
      assert.equal((await one.send("/create", { data: "Member", values: { name, phone, team, born } })).message, null);
    for (let i = 100; i < 230; i++) await add(`Member ${i}`, `070-${i}`);
    await add("Åsa Öberg", "+46 (0)70", "2", "1985");
    await add("100% _Eva_", "'; DROP", "2", "2001");
    await one.until(() => one.state.screens[0].nodes[0].value === "132 members");
    assert.equal(one.list().items.length, 100);
    assert.equal(one.list().search.found, undefined);
    assert.equal(one.list().search.by, "Name, Phone, Team: Title, Born");

    // Not among the hundred that are shown.
    for (const [text, wanted] of [
      ["member 229", ["Member 229"]],
      ["  ÅSA  ", ["Åsa Öberg"]],
      ["A\u030asa", ["Åsa Öberg"]],
      ["bears", ["100% _Eva_", "Åsa Öberg"]],
      ["bears 1985", ["Åsa Öberg"]],
      ["0% _", ["100% _Eva_"]],
      ["'; drop", ["100% _Eva_"]],
      [".*", []],
      ["bears eagles", []],
    ]) {
      assert.equal(await one.search(text), null);
      assert.deepEqual(names(one.list()), wanted, text);
      assert.equal(one.list().search.found, wanted.length, text);
    }
    assert.equal(await one.search("member"), null);
    assert.equal(one.list().items.length, 100);
    assert.equal(one.list().search.found, 130);
    assert.equal(two.list().search.text, "", "The other page got the search too");

    // What others change shows up without the search being lost.
    await one.search("bears");
    const id = one.list().items[0].id;
    assert.equal((await two.send("/act", { action: one.list().items[0].nodes.at(-1).action, id })).message, null);
    await one.until(() => one.list().items.length === 1);
    assert.equal(one.list().search.text, "bears");
    await add("Bo", "1", "2");
    await one.until(() => one.list().items.length === 2);
    await one.search("");
    assert.equal(one.list().items.length, 100);

    // It is kept nowhere: not in the log, the database or for the next page.
    await one.search("zebrafish");
    assert.ok(!app.output().includes("zebrafish"), app.output());
    for (const end of ["", "-wal"]) assert.ok(!readFileSync(file.replace(/\.skim$/, `.db${end}`)).includes("zebrafish"));
    assert.equal((await open(cookie)).list().search.text, "");
  }));

test("the server refuses a search that the page would not send", () =>
  running(CLUB, async ({ open, signIn, post }) => {
    const staff = await signIn("anna", "Staff");
    const [anna, board, stranger] = [await open(staff), await open(await signIn("bo", "Board")), await open()];
    const wrong = "The search did not work. Try again soon.";
    const look = (seen, body) => seen.send("/search", { page: seen.id, list: 0, text: "a", ...body }).then((r) => r.message);
    assert.equal(await look(board, {}), "You cannot search here.");
    assert.equal(await look(stranger, {}), "You cannot search here.");
    // Someone else's page, also when its number has got out.
    assert.equal(await look(board, { page: anna.id }), wrong);
    assert.equal(await look(stranger, { page: anna.id }), wrong);
    for (const page of [undefined, null, "", 1]) assert.equal(await look(anna, { page }), wrong);
    for (const list of [1, -1, "0x", null, "__proto__", "length"]) assert.equal(await look(anna, { list }), "You cannot search here.", String(list));
    for (const text of ["x".repeat(101), 5, null, undefined, { a: 1 }]) assert.equal(await look(anna, { text }), "The search is too long.");
    assert.equal(await look(anna, { version: "old" }), "The app has been updated. Try again.");
    assert.equal((await post("/search", { page: anna.id, list: 0, text: "a", version: anna.state.version }, "")).status, 409);
    assert.equal(anna.list().search.text, "");
    // Logging out ends it.
    assert.equal(await anna.search("a"), null);
    await anna.send("/logout", {});
    await anna.until(() => !anna.state.user);
    assert.equal(await look(anna, {}), "You cannot search here.");
  }));

const EVENT = `app Day
roles Organiser, Crew
space Event who anyone as Organiser keep 30 days
data Event { name: public Text }
data Team { name: public Text }
screen Plan who Organiser, Crew { list Event { text name } form Team list Team search name { text name } }`;

test("in a space a search stays in that space, and pages that search take turns", () =>
  running(EVENT, async ({ open, post, entered }) => {
    const front = await open();
    const made = async (name) => {
      const response = await post("/new", { values: { name }, version: front.state.version }, "");
      return [entered(response), `/s/${JSON.parse(response.text).id}`];
    };
    const [cup, other] = [await made("Cup"), await made("Other")];
    const pages = await Promise.all(Array.from({ length: 12 }, () => open(...cup)));
    const theirs = await open(...other);
    for (const name of ["Eagles", "Bears", "Beavers"]) assert.equal((await pages[0].send("/create", { data: "Team", values: { name } })).message, null);
    await Promise.all(pages.map((seen, i) => seen.search(["eag", "be", "bea bears"][i % 3], 0, 1)));
    const team = (seen) => seen.state.screens[0].nodes.filter((n) => n.kind === "list")[1];
    for (const [i, seen] of pages.entries()) {
      await seen.until(() => team(seen).search.text && team(seen).items.length === [1, 2, 1][i % 3]);
    }
    assert.equal((await theirs.send("/search", { page: pages[0].id, list: 0, text: "a" })).status, 409);
    // All of them are still told what is new.
    await pages[1].send("/create", { data: "Team", values: { name: "Beagles" } });
    for (const [i, seen] of pages.entries()) await seen.until(() => team(seen).items.length === [2, 3, 1][i % 3]);
  }));
