// Purposes that somebody has to open: node --test tests/openings.test.mjs
// Nothing behind one may be read or done before that, by any way in, and it closes by itself.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { clockBeside } from "../runtime/trial-clock.mjs";
import { running } from "./people.mjs";
import { binary } from "./server.mjs";

const HOUR = 3_600_000;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

const source = `app Clinic
roles Nurse, Doctor, Porter

data Visit {
  note: Text
  scan: optional Image
  extra: personal Text = ""
  keep 365 days
}

purpose Treat { reason "Care for those who are here" uses Visit.extra who Nurse, Doctor, Porter }
purpose Look {
  reason "Read an earlier visit when it matters"
  uses Visit.note, Visit.scan
  who Nurse, Doctor
  open for 1 hours
}
purpose Count { reason "Plan how many have to work" uses Visit.note who Doctor open for 2 hours }

screen Desk for Treat { text "Welcome" list Visit { text extra button "Write" asks extra } }
screen Earlier "Earlier visits" for Look {
  form Visit
  export Visit { note }
  list Visit search note { text note image scan button "Remove" { remove } }
}
purpose Alone { reason "Read what is only on a screen" uses Visit.note who Nurse open for 1 hours }
screen Single for Alone { list Visit { text note } }
screen Sizes for Count { list Visit { text length(note) } }
api Visits for Look {
  all: list Visit { note away: button { remove } }
  add: form Visit
}
`;

const later = join(mkdtempSync(join(tmpdir(), "skimra-openings-")), "app.skim");
const clock = clockBeside(later);
const before = { ...process.env };
Object.assign(process.env, clock.env);
after(() => Object.assign(process.env, { NODE_OPTIONS: before.NODE_OPTIONS ?? "" }));

function ways(at) {
  const headers = (name) => ({ origin: at.url(), cookie: name ? at.cookie(name) : "" });
  const get = async (name, path) => {
    const answer = await fetch(at.url() + path, { headers: headers(name) });
    const text = await answer.text();
    return { status: answer.status, text, json: () => JSON.parse(text) };
  };
  const post = async (name, path, body) => {
    const answer = await fetch(at.url() + path, { method: "POST", headers: headers(name), body: JSON.stringify(body) });
    const text = await answer.text();
    return { status: answer.status, ...(text ? JSON.parse(text) : {}) };
  };
  const upload = async (name, body, files) => {
    const { version } = await at.view(name);
    const sizes = Object.entries(files).map(([field, bytes]) => [field, bytes.length]);
    const values = { ...body.values, ...Object.fromEntries(sizes.map(([field]) => [field, null])) };
    const content = Buffer.concat([Buffer.from(`${JSON.stringify([{ ...body, version, values }, sizes])}\n`), ...Object.values(files)]);
    return fetch(`${at.url()}/create`, { method: "POST", headers: { ...headers(name), "content-type": "application/x-skimra-files" }, body: content });
  };
  return { get, post, upload };
}

const names = ({ screens }) => screens.map((s) => s.name);
const open = (at, name, purpose = "Look") => at.post(name, "/open", { purpose });

test("nothing is read or done before it is opened, and only whoever opened it gets in", () =>
  running(source, async (at) => {
    const { get, post, upload } = ways(at);
    for (const [name, role] of [["anna", "Nurse"], ["bo", "Nurse"], ["per", "Porter"]]) await at.add(name, role);

    const closed = await at.view("anna");
    assert.deepEqual(names(closed), ["Desk"]);
    assert.deepEqual(closed.closed.filter((one) => one.purpose === "Look"), [{ at: 1, name: "Earlier", label: "Earlier visits", purpose: "Look", reason: "Read an earlier visit when it matters", hours: 1 }]);
    assert.deepEqual(closed.open, []);
    // Who is let in by nothing is not told that there is something to open.
    assert.deepEqual((await at.view("per")).closed, []);
    assert.equal(closed.user.open, undefined);

    assert.equal(await open(at, "anna"), "");
    assert.equal((await upload("anna", { data: "Visit", values: { note: "Migraine again" } }, { scan: png })).status, 204);
    const opened = await at.view("anna");
    assert.deepEqual(names(opened), ["Desk", "Earlier"]);
    assert.deepEqual(opened.closed.map((one) => one.purpose), ["Alone"]);
    assert.equal(opened.open.length, 1);
    const nodes = opened.screens[1].nodes;
    const row = nodes.find((n) => n.kind === "list").items[0];
    const button = row.nodes.find((n) => n.kind === "button");
    const image = row.nodes.find((n) => n.kind === "image").value;
    const file = nodes.find((n) => n.kind === "export").id;
    assert.equal((await get("anna", image)).status, 200);
    assert.match((await get("anna", "/api?of=Visits")).text, /Migraine again/);

    // The same role, right after, so that what was drawn for one is there to be shared.
    const seen = await at.open("bo");
    assert.ok(!JSON.stringify(seen.seen.state).includes("Migraine"));
    assert.deepEqual(names(seen.seen.state), ["Desk"]);
    const list = nodes.find((n) => n.kind === "list").search.id;
    const search = await post("bo", "/search", { page: seen.seen.id, list, text: "Mig", version: seen.seen.state.version });
    assert.equal(search.status, 403);
    seen.close();
    assert.equal((await get("bo", image)).status, 404);
    assert.match(await at.create("bo", "Visit", { note: "In" }), /^400 The form does not exist/);
    assert.match(await at.act("bo", button.action, row.id), /^403/);
    assert.match(await at.post("bo", "/export", { export: file }), /^403/);
    for (const path of ["/api?of=Visits", "/api/events?of=Visits"]) {
      const refused = await get("bo", path);
      assert.equal(refused.status, 403);
      assert.equal(refused.json().field, "open");
    }
    for (const sent of [{ do: "add", values: { note: "In" } }, { do: "all.away", id: row.id }]) {
      assert.equal((await post("bo", "/api", { api: "Visits", ...sent })).status, 403);
    }
    assert.match(await at.act("anna", button.action, row.id), /^$/);
    assert.equal((await at.view("anna")).screens[1].nodes.find((n) => n.kind === "list").items.length, 0);

    // An api that is closed says so only to those who may open it.
    assert.equal((await get("per", "/api?of=Visits")).json().field, undefined);
  }));

test("only somebody with the role opens it, in the version that they have read", () =>
  running(source, async (at) => {
    const { get, post } = ways(at);
    await at.add("anna", "Nurse");
    await at.add("per", "Porter");
    const missing = await open(at, "anna", "Nothing");
    assert.match(missing, /^403/);
    assert.equal(await open(at, "per"), missing);
    assert.equal(await open(at, "anna", "Treat"), missing);
    assert.equal(await open(at, "anna", "Count"), missing);
    assert.equal(await open(at, "anna", "toString"), missing);
    assert.equal(await open(at, "anna", ["Look"]), missing);
    const { version } = await at.view("anna");
    assert.equal((await post("", "/open", { purpose: "Look", version })).status, 401);
    assert.equal((await post("anna", "/open", { purpose: "Look", version: "0" })).status, 409);
    assert.equal((await post("anna", "/open", { purpose: "Look" })).status, 409);
    const other = await fetch(`${at.url()}/open`, { method: "POST", headers: { origin: "http://localhost:1", cookie: at.cookie("anna") }, body: JSON.stringify({ purpose: "Look", version }) });
    assert.equal(other.status, 403);
    assert.deepEqual(names(await at.view("anna")), ["Desk"]);
    assert.ok(!at.user("log").includes("opened"));

    // A page of its own.
    const me = (await get("anna", "/api/me")).json();
    assert.deepEqual(me.closed.map(({ name, purpose, hours }) => ({ name, purpose, hours })), [{ name: "Visits", purpose: "Look", hours: 1 }]);
    assert.equal((await post("anna", "/open", { purpose: "Look", contract: "other" })).status, 409);
    // The contract says nothing about a purpose that only a screen has.
    assert.equal((await post("anna", "/open", { purpose: "Alone", contract: me.contract })).status, 403);
    assert.equal((await post("anna", "/open", { purpose: "Look", contract: me.contract })).status, 204);
    assert.equal((await get("anna", "/api?of=Visits")).status, 200);
    const then = (await get("anna", "/api/me")).json();
    assert.deepEqual(then.closed, []);
    assert.equal(then.open[0].purpose, "Look");
    // The numbers of accounts and their ends are not for the page.
    assert.deepEqual(Object.keys(then.user).sort(), ["label", "name", "role"]);
  }));

test("it closes at logout, with another role, in another login and when the server starts again", () =>
  running(source, async (at) => {
    const { get, post } = ways(at);
    await at.add("anna", "Nurse");
    const login = async () => {
      const answer = await fetch(`${at.url()}/login`, { method: "POST", headers: { origin: at.url() }, body: JSON.stringify({ name: "anna", password: "correct horse battery" }) });
      return answer.headers.get("set-cookie").split(";")[0];
    };
    const visits = (cookie) => fetch(`${at.url()}/api?of=Visits`, { headers: { cookie } }).then((answer) => answer.status);
    const second = await login();
    assert.equal(await open(at, "anna"), "");
    assert.equal(await visits(at.cookie("anna")), 200);
    assert.equal(await visits(second), 403);

    at.user("role", "anna", "Doctor");
    assert.equal((await get("anna", "/api?of=Visits")).status, 403);
    at.user("role", "anna", "Nurse");
    assert.equal((await get("anna", "/api?of=Visits")).status, 403);
    // Also when nobody has asked for anything in between.
    assert.equal(await open(at, "anna"), "");
    at.user("role", "anna", "Doctor");
    at.user("role", "anna", "Nurse");
    assert.equal((await get("anna", "/api?of=Visits")).status, 403);

    assert.equal(await open(at, "anna"), "");
    await at.restart(source);
    assert.deepEqual(names(await at.view("anna")), ["Desk"]);

    assert.equal(await open(at, "anna"), "");
    const old = at.cookie("anna");
    assert.equal((await post("anna", "/logout", {})).status, 204);
    assert.equal(await visits(old), 401);
  }));

test("it closes when the time is over, also on pages that are open, and the log says so once", () =>
  running(source, async (at) => {
    const { get } = ways(at);
    await at.add("dan", "Doctor");
    assert.equal(await open(at, "dan"), "");
    assert.equal(await at.create("dan", "Visit", { note: "Migraine" }), "");
    const [{ until }] = (await at.view("dan")).open;
    assert.ok(Math.abs(new Date(until) - clock.now() - HOUR) < 20_000, until);
    // Pressing again gives no more time and says nothing more in the log.
    await clock.move(clock.now() + 30 * 60_000);
    assert.equal(await open(at, "dan"), "");
    assert.equal(await open(at, "dan", "Count"), "");
    assert.equal((await at.view("dan")).open.find((one) => one.purpose === "Look").until, until);

    const { seen, close } = await at.open("dan");
    assert.deepEqual(names(seen.state), ["Desk", "Earlier", "Sizes"]);
    const stream = await fetch(`${at.url()}/api/events?of=Visits`, { headers: { cookie: at.cookie("dan") } });
    const all = stream.text();
    await clock.move(new Date(until).getTime() + 1000);
    while (names(seen.state).includes("Earlier")) await seen.reach(seen.count + 1);
    // What was opened later is still open, and only that.
    assert.deepEqual(names(seen.state), ["Desk", "Sizes"]);
    assert.ok(!JSON.stringify(seen.state).includes("Migraine"));
    close();
    // The stream has ended by itself.
    assert.match(await all, /Migraine/);
    assert.equal((await get("dan", "/api?of=Visits")).json().field, "open");
    assert.match(await at.create("dan", "Visit", { note: "Late" }), /^400 The form does not exist/);

    const log = at.user("log").split("\n").filter((line) => line.includes("opened"));
    assert.equal(log.length, 2, log.join("\n"));
    assert.match(log[0], /dan opened Look as Doctor until \d{4}-\d\d-\d\d \d\d:\d\d$/);
    assert.ok(!log.join().includes("Migraine"));
    const said = spawnSync(binary, ["person", at.file, "dan"], { encoding: "utf8" });
    const about = JSON.parse(readFileSync(said.stdout.match(/Written to (.*)/)[1].trim(), "utf8"));
    assert.deepEqual(about.permissions.filter((one) => one.what === "opened").map((one) => one.purpose), ["Look", "Count"]);
  }));

test("nothing is opened when it cannot be written down, or when the role is another by then", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { openAccounts } = await import("../runtime/accounts.mjs");
  const db = new DatabaseSync(":memory:");
  const accounts = openAccounts(db);
  accounts.add("anna", "Nurse");
  const token = accounts.session("anna");
  // What opens it is only used once the transaction is stored.
  assert.equal(typeof accounts.open(token, "Look", 1, () => true), "function");
  assert.deepEqual(accounts.who(token).open, {});
  accounts.setRole("anna", "Porter");
  assert.equal(accounts.open(token, "Look", 1, (user) => user.role === "Nurse"), null);
  assert.equal(accounts.given().filter((one) => one.what === "opened").length, 1);
  accounts.open(token, "Look", 1, () => true)();
  assert.deepEqual(Object.keys(accounts.who(token).open), ["Look"]);
  db.close();
});
