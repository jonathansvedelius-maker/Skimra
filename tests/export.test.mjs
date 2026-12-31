// Downloading data, tried against real servers: node --test tests/export.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { running } from "./everyday.mjs";
import { binary } from "./server.mjs";

const app = (language) => `app Club "The club"
language "${language}"
roles Board, Staff
data Team { title "Team name": public Text }
data Member { team: public Team name: Text debt: public Int born: public optional Date paid: public Bool gone: Bool = false keep 90 days }
purpose Contact { reason "Reach the members" uses Member.name who Board, Staff }
purpose Money { reason "Collect the fees" uses Member.name who Board }
screen Members "All members" for Contact {
  form Team
  form Member
  let some = count(Member) > 1
  if some { export Member where not gone by name who Board { name, team.title, debt, born, paid } }
  list Member { text name text paid text debt text born text team.title button "Leave" { gone = true } }
}
screen Debts for Money { export Member where debt > 0 "Debts" { name } }`;

const buttons = (seen) => seen.state.screens.flatMap((s) => s.nodes).filter((n) => n.kind === "export").map((n) => `${n.value} ${n.id}`);
const body = (answer) => JSON.parse(answer.text).text;

test("a download has every record that the filter allows, and no cell that is run", () =>
  running(app("en"), async ({ open, signIn }) => {
    const board = await open(await signIn("anna", "Board"));
    const get = (id) => board.send("/export", { export: id });
    const add = async (data, values) => assert.equal((await board.send("/create", { data, values })).message, null);
    await add("Team", { title: "=Eagles" });
    const member = (name, debt = "0", born = "", paid = false) => add("Member", { team: "1", name, debt, born, paid });
    await member("Åsa \"Ö\"", "-5", "1990-02-01", true);
    // One is too few for the condition around the button.
    assert.deepEqual(buttons(board), ["Debts 1"]);
    const early = await get(0);
    assert.deepEqual([early.status, early.message], [409, "The download is no longer there."]);

    const risky = {
      "=1+1": "'=1+1", "+46 70": "'+46 70", "-2": "'-2", "@SUM(A1)": "'@SUM(A1)", "x;=1": "x;'=1", "a, -b": "a, '-b",
      "＝1": "'＝1", "x\n =1": "x\n '=1", "\u200b1-2": "\u200b1-2", 'q"=1': 'q""=1',
    };
    for (const name of Object.keys(risky)) await member(name, "3");
    for (let i = 0; i < 100; i++) await member(`Member ${i}`);
    await board.until(() => buttons(board).length === 2);
    const leave = board.state.screens[0].nodes.find((n) => n.kind === "list").items[0];
    assert.equal((await board.send("/act", { action: leave.nodes.at(-1).action, id: leave.id })).message, null);

    const answer = await get(0);
    assert.equal(answer.status, 200);
    const { name, text } = JSON.parse(answer.text);
    assert.match(name, /^The club, All members \d{4}-\d\d-\d\d\.csv$/);
    assert.ok(text.startsWith('\ufeff"Name","Team: Team name","Debt","Born","Paid"\r\n'), text.slice(0, 80));
    assert.ok(text.includes(`"Åsa ""Ö""","'=Eagles",-5,"1990-02-01","Yes"\r\n`), text);
    for (const cell of Object.values(risky)) assert.ok(text.includes(`"${cell}","'=Eagles",3,"","No"\r\n`), cell);
    // The one that left is not there, and the list shows only a hundred.
    assert.equal(text.split("\r\n").length, 1 + 110 + 1);
    assert.equal(body(await get(1)).split("\r\n").length, 1 + 10 + 1);
  }));

test("the server refuses a download to those who do not see it", () =>
  running(app("sv"), async ({ open, signIn, app, post }) => {
    const board = await open(await signIn("anna", "Board"));
    const staff = await open(await signIn("bo", "Staff"));
    const stranger = await open();
    const get = (seen, id, more) => seen.send("/export", { export: id, ...more });
    await board.send("/create", { data: "Team", values: { title: "Örnar" } });
    for (const name of ["Bo", "Cia"]) {
      assert.equal((await board.send("/create", { data: "Member", values: { team: "1", name, debt: "1", born: "", paid: true } })).message, null);
    }
    await staff.until(() => JSON.stringify(staff.state).includes("Cia"));
    await board.until(() => buttons(board).length === 2);
    assert.deepEqual([buttons(board), buttons(staff)], [["Ladda ner 0", "Debts 1"], []]);
    assert.equal(body(await get(board, 0)), '\ufeff"Name";"Team: Team name";"Debt";"Born";"Paid"\r\n"Bo";"Örnar";1;"";"Ja"\r\n"Cia";"Örnar";1;"";"Ja"\r\n');
    // Staff sees the screen of the first and not the screen of the second.
    for (const id of [0, 1, 2, -1, "0", null, "length"]) {
      const answer = await get(staff, id);
      assert.deepEqual([answer.status, answer.message], [403, "Du kan inte ladda ner det här."], String(id));
    }
    assert.equal((await get(stranger, 0)).status, 401);
    assert.equal((await get(board, 0, { version: "old" })).status, 409);
    const foreign = await fetch(`${app.url}/export`, { method: "POST", headers: { origin: "http://evil.example", cookie: board.cookie }, body: "{}" });
    assert.equal(foreign.status, 403);
    // Never at an address.
    assert.equal((await fetch(`${app.url}/export`, { headers: { cookie: board.cookie } })).status, 404);
    assert.ok(!app.output().includes("Cia"), app.output());
  }));

test("a download from a space holds only what is in that space", () =>
  running(
    `app Day
roles Organiser, Crew
space Event who anyone as Organiser keep 30 days
data Event { name: public Text }
data Team { name: public Text }
screen Plan who Organiser, Crew { list Event { text name } form Team list Team { text name } export Team who Organiser { name } }`,
    async ({ open, post, entered }) => {
      const front = await open();
      const start = async (name) => {
        const response = await post("/new", { values: { name }, version: front.state.version }, "");
        return open(entered(response), `/s/${JSON.parse(response.text).id}`);
      };
      const [cup, other] = [await start("Cup"), await start("Other")];
      await cup.send("/create", { data: "Team", values: { name: "Eagles" } });
      await other.send("/create", { data: "Team", values: { name: "Bears" } });
      assert.equal(body(await cup.send("/export", { export: 0 })), '\ufeff"Name"\r\n"Eagles"\r\n');
      assert.equal(body(await other.send("/export", { export: 0 })), '\ufeff"Name"\r\n"Bears"\r\n');
      assert.equal((await front.send("/export", { export: 0 })).status, 404);
    },
  ));

test("the contract lists what can be downloaded, and by whom", () =>
  running(app("en"), async ({ file }) => {
    const { stdout } = spawnSync(binary, ["contract", file], { encoding: "utf8" });
    assert.ok(
      stdout.includes(
        "  download on Members, line 12\n    who        Board\n    records    chosen Member\n    fields     Member.born, Member.debt, Member.name, Member.paid, Member.team, Team.title\n",
      ),
      stdout,
    );
    assert.ok(stdout.includes("  download on Debts, line 15\n    who        Board\n"), stdout);
  }));
