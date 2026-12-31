// How long things are kept, and what goes when the app no longer has it. node --test tests/keep.test.mjs
// The server is started as `skimra dev` and `skimra run` start it, with the hour between two sweeps made short.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { binary, loaded, page, root, sender } from "./server.mjs";

const SOON = `data:text/javascript,${encodeURIComponent(`
  import { registerHooks } from "node:module";
  registerHooks({
    load(url, context, next) {
      const loaded = next(url, context);
      if (url.endsWith("/runtime/backup.mjs") && process.env.UNCOPIED) {
        const source = String(loaded.source);
        const from = "function saveSpace(from, to) {";
        if (!source.includes(from)) throw new Error("Spaces are copied in another way.");
        return { ...loaded, source: source.replace(from, from + 'if (from.includes(process.env.UNCOPIED)) throw new Error("disk full");') };
      }
      if (url.endsWith("/runtime/backup.mjs") && process.env.SLOW) {
        const source = String(loaded.source);
        const from = "function save(db, path, main) {";
        if (!source.includes(from)) throw new Error("The database is copied in another way.");
        return { ...loaded, source: source.replace(from, from + "if (workerData || globalThis.saved) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.SLOW)); globalThis.saved = true;") };
      }
      if (!url.endsWith("/runtime/server.mjs")) return loaded;
      const source = String(loaded.source);
      const changed = source.replace("const HOURLY = 60 * 60 * 1000;", "const HOURLY = 100;");
      if (changed === source) throw new Error("The hour is written in another way.");
      return { ...loaded, source: changed };
    },
  });
`)}`;

const folder = () => mkdtempSync(join(tmpdir(), "skimra-keep-"));
const clean = (path) => rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
const today = () => {
  const at = new Date();
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
};
const ago = (days) => new Date(Date.parse(`${today()}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

function code(at, source) {
  const file = join(at, "app.skim");
  writeFileSync(file, source);
  const made = spawnSync(binary, ["js", file], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  return made.stdout;
}

// The app's own server, with `settings` as `skimra run` gives them.
// `uncopied` is a space that the disk has no room for a copy of, and `slow` how long the daily copy of one file takes,
// which is not the one that is made at the start.
async function serve(at, source, { uncopied = "", slow = "", ...settings } = {}) {
  const made = code(at, source);
  const child = spawn(process.execPath, ["--import", SOON, join(root, "runtime", "server.mjs"), join(at, "app.db"), "0", "quiet", JSON.stringify(settings)], { env: { ...process.env, UNCOPIED: uncopied, SLOW: slow } });
  let output = "";
  child.stderr.on("data", (data) => (output += data));
  const url = await new Promise((resolve, reject) => {
    child.once("close", () => reject(new Error(`Did not start: ${output}`)));
    child.stdout.on("data", (data) => {
      output += data;
      const found = output.match(/http:\/\/localhost:\d+/);
      if (found) resolve(found[0]);
    });
    child.stdin.write(`${JSON.stringify({ code: made })}\n`);
  });
  await loaded(url);
  const post = sender(url);
  return {
    url,
    post,
    output: () => output,
    stop: () => {
      post.close();
      return new Promise((done) => {
        if (child.exitCode !== null) return done();
        child.once("close", done);
        child.stdin.end();
      });
    },
  };
}

const open = (at, work) => {
  const db = new DatabaseSync(join(at, "app.db"), { timeout: 5000 });
  try {
    return work(db);
  } finally {
    db.close();
  }
};
const count = (at, table) => open(at, (db) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
async function until(done, what) {
  for (let i = 0; i < 100; i++) {
    if (done()) return;
    await new Promise((next) => setTimeout(next, 50));
  }
  assert.fail(`Still waiting for ${what}`);
}
// Long enough for several sweeps.
const rest = () => new Promise((next) => setTimeout(next, 500));
// Everything in the database files, to look for what should not be there any more.
const bytes = (at) =>
  readdirSync(at, { recursive: true })
    .filter((name) => /\.db(-wal|-journal)?$/.test(name) && !name.includes("backups"))
    .map((name) => readFileSync(join(at, name)).toString("latin1"))
    .join("");

const add = async (app, data, values, version) =>
  assert.equal((await app.post("/create", { data, values, version }, "")).status, 204);
const version = async (app) => {
  const seen = await page(app.url, "");
  const { version } = seen.state;
  seen.close();
  return version;
};

const STAYS = `app A
data Stay { guest: public Text left: public optional Date keep 30 days after left }
screen S { form Stay list Stay { text guest text left button "Gone" { left = today } } }`;

test("a record goes when its time is over, with nobody there and nothing left in the file", async () => {
  const at = folder();
  const app = await serve(at, STAYS);
  try {
    const now = await version(app);
    await add(app, "Stay", { guest: "ZEBRAOLD", left: ago(31) }, now);
    await add(app, "Stay", { guest: "stillthirty", left: ago(30) }, now);
    await add(app, "Stay", { guest: "coming", left: ago(-5) }, now);
    await add(app, "Stay", { guest: "noday", left: "" }, now);
    await until(() => count(at, "data_Stay") === 3, "the old one to go");
    await rest();
    const names = open(at, (db) => db.prepare("SELECT guest FROM data_Stay ORDER BY _id").all().map((r) => r.guest));
    assert.deepEqual(names, ["stillthirty", "coming", "noday"]);
    assert.ok(!bytes(at).includes("ZEBRAOLD"), "it is still in the file");
  } finally {
    await app.stop();
    clean(at);
  }
});

const DAYS = `app A
data Note { text: public Text keep 7 days }
screen S { form Note list Note { text text } }`;
const PLAIN = `app A
data Note { text: public Text }
screen S { form Note list Note { text text } }`;

test("records from before count from when the version with keep first ran", async () => {
  const at = folder();
  let app = await serve(at, PLAIN);
  try {
    await add(app, "Note", { text: "from before" }, await version(app));
    await app.stop();
    app = await serve(at, DAYS);
    await rest();
    assert.equal(count(at, "data_Note"), 1);
    assert.equal(open(at, (db) => db.prepare("SELECT _made FROM data_Note").get()._made), today());
    await add(app, "Note", { text: "new" }, await version(app));
    assert.equal(open(at, (db) => db.prepare("SELECT _made FROM data_Note WHERE text = 'new'").get()._made), today());
    open(at, (db) => db.prepare("UPDATE data_Note SET _made = ? WHERE text = 'new'").run(ago(8)));
    await until(() => count(at, "data_Note") === 1, "the one made eight days ago to go");
    await app.stop();
    // Also when it starts.
    open(at, (db) => db.prepare("UPDATE data_Note SET _made = ?").run(ago(8)));
    app = await serve(at, DAYS);
    await until(() => count(at, "data_Note") === 0, "it to go at the start");
  } finally {
    await app.stop();
    clean(at);
  }
});

const CHAIN = `app A
data Room { title: public Text keep 1 days }
data Visit { room: public Room who: public Text day: public Date keep 1 days after day }
data Reply { text: public Text parent: public optional Reply keep 1 days }
screen S { form Room form Visit form Reply list Room { text title } list Visit { text who text room.title text day }
  list Reply { text text button "Answers" { if parent == none { parent = it } } } }`;

test("a record that others link to waits, and records that only point to each other go together", async () => {
  const at = folder();
  const app = await serve(at, CHAIN);
  try {
    const now = await version(app);
    await add(app, "Room", { title: "linked" }, now);
    await add(app, "Room", { title: "free" }, now);
    await add(app, "Visit", { room: "1", who: "Ann", day: ago(-3) }, now);
    open(at, (db) => db.exec(`UPDATE data_Room SET _made = '${ago(3)}'`));
    await until(() => count(at, "data_Room") === 1, "the free room to go");
    await rest();
    assert.equal(count(at, "data_Room"), 1);
    open(at, (db) => db.prepare("UPDATE data_Visit SET day = ?").run(ago(3)));
    await until(() => count(at, "data_Visit") === 0 && count(at, "data_Room") === 0, "the visit and then the room to go");

    await add(app, "Reply", { text: "one", parent: "" }, now);
    await add(app, "Reply", { text: "two", parent: "1" }, now);
    open(at, (db) => db.exec(`UPDATE data_Reply SET parent = 2 WHERE _id = 1; UPDATE data_Reply SET _made = '${ago(3)}'`));
    await until(() => count(at, "data_Reply") === 0, "the two that point to each other to go");
  } finally {
    await app.stop();
    clean(at);
  }
});

const PEOPLE = `app A
roles Boss
data Request {
  text: Text
  day: public Date
  state: personal Choice("New", "Done") = "New" steps { "New" to "Done" }
  seen by Boss changed by Boss
  places 1 for each day
  receipt may see
  keep 30 days after day
}
purpose P { reason "Needed for testing" uses Request.text, Request.state who Boss }
screen Out for P who anyone { form Request }
screen In for P { list Request { text text text day text state text waiting button "Done" { state = "Done" } } }`;

function login(at, app, name, role) {
  const token = randomBytes(32).toString("base64url");
  open(at, (db) => {
    db.prepare("INSERT OR IGNORE INTO _users (name, role) VALUES (?, ?)").run(name, role);
    db.prepare("INSERT OR IGNORE INTO _people (name) VALUES (?)").run(name);
    db.prepare("INSERT INTO _sessions VALUES (?, ?, ?)").run(createHash("sha256").update(token).digest(), name, Date.now() + 1e9);
  });
  return `skimra_${new URL(app.url).port}=${token}`;
}

test("history, receipts and places go with a record, as with the remove of a button", async () => {
  const at = folder();
  const app = await serve(at, PEOPLE);
  try {
    const cookie = login(at, app, "boss", "Boss");
    const seen = await page(app.url, cookie);
    const { version } = seen.state;
    seen.close();
    const sent = async (day) => {
      const answer = await app.post("/create", { data: "Request", values: { text: "x", day }, version }, "");
      assert.equal(answer.status, 200, answer.text);
      return JSON.parse(answer.text).receipt;
    };
    const receipt = await sent(ago(40));
    await sent(ago(-1));
    await until(() => count(at, "data_Request") === 1, "the old request to go");
    assert.equal(count(at, "_receipts"), 1);
    const held = await app.post("/receipt", { code: receipt, version }, "");
    assert.equal(held.status, 401, held.text);
    // A step was taken on the one that stays, and none is left of one that is gone.
    assert.equal((await app.post("/act", { action: 0, id: 2, version }, cookie)).status, 204);
    assert.equal(count(at, "_steps"), 1);
  } finally {
    await app.stop();
    clean(at);
  }
});

const SPACES = `app A
roles Host, Guest
space Hall who anyone as Host keep 3000 days
data Hall { venue: public Text }
data Note { text: public Text keep 1 days }
screen Start who Host, Guest { form Note list Note { text text } list Hall { text venue } }`;

test("in an app with space it works in each space, and keeps none of them alive", async () => {
  const at = folder();
  const app = await serve(at, SPACES);
  try {
    const seen = await page(app.url, "");
    const { version } = seen.state;
    seen.close();
    const made = await app.post("/new", { values: { venue: "Hall" }, version }, "");
    assert.equal(made.status, 200, made.text);
    const { id } = JSON.parse(made.text);
    const cookie = made.headers["set-cookie"][0].split(";")[0];
    assert.equal((await app.post(`/s/${id}/create`, { data: "Note", values: { text: "old" }, version }, cookie)).status, 204);
    const space = join(at, "app.spaces", `${id}.db`);
    const inside = (work) => {
      const db = new DatabaseSync(space, { timeout: 5000 });
      try {
        return work(db);
      } finally {
        db.close();
      }
    };
    // Some time ago, so that a later time would show.
    const changed = Date.now() - 100_000;
    open(at, (db) => db.prepare("UPDATE _spaces SET changed = ?").run(changed));
    inside((db) => db.prepare("UPDATE data_Note SET _made = ?").run(ago(3)));
    await until(() => inside((db) => db.prepare("SELECT COUNT(*) AS n FROM data_Note").get().n) === 0, "the note to go");
    assert.equal(open(at, (db) => db.prepare("SELECT changed FROM _spaces").get().changed), changed);
  } finally {
    await app.stop();
    clean(at);
  }
});

const BEFORE = `app A
roles Boss
data Person { name: public Text nick: public Text = "" state: Choice("New", "Done") = "New" steps { "New" to "Done" } keep 90 days }
data Gone { what: public Text }
screen S who Boss { form Person list Person { text name text nick text state button "Done" { state = "Done" } button "Nick" asks nick } form Gone list Gone { text what } }`;
const AFTER = `app A
roles Boss
data Person { name: public Text }
screen S who Boss { form Person list Person { text name } }`;

const columns = (at, table) => open(at, (db) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
const tables = (at) => open(at, (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'data%'").all().map((t) => t.name));

test("what the app no longer has is deleted by run, after a copy, and by nothing else", async () => {
  const at = folder();
  let app = await serve(at, BEFORE);
  try {
    const cookie = login(at, app, "boss", "Boss");
    const seen = await page(app.url, cookie);
    const { version } = seen.state;
    seen.close();
    const create = async (data, values) => assert.equal((await app.post("/create", { data, values, version }, cookie)).status, 204);
    await create("Person", { name: "Ann" });
    await create("Gone", { what: "QUAGGATABLE" });
    open(at, (db) => db.exec("UPDATE data_Person SET nick = 'OKAPIFIELD'"));
    assert.equal((await app.post("/act", { action: 0, id: 1, version }, cookie)).status, 204);
    await app.stop();

    app = await serve(at, AFTER);
    await app.stop();
    assert.ok(columns(at, "data_Person").includes("nick"), "dev deleted something");
    assert.ok(tables(at).includes("data_Gone"));

    app = await serve(at, AFTER, { address: "https://app.example.test" });
    await app.stop();
    assert.deepEqual(columns(at, "data_Person"), ["_id", "name", "_made"]);
    assert.deepEqual(tables(at), ["data_Person"]);
    assert.equal(count(at, "_steps"), 0);
    assert.match(app.output(), /Deleted from the database: Person\.nick/);
    assert.match(app.output(), /Deleted from the database: Gone/);
    for (const word of ["OKAPIFIELD", "QUAGGATABLE"]) assert.ok(!bytes(at).includes(word), `${word} is still in the file`);
    // The copy from before has all of it.
    const copies = join(at, "backups");
    assert.ok(existsSync(copies));
    const [copy] = readdirSync(copies);
    const db = new DatabaseSync(join(copies, copy), { readOnly: true });
    assert.equal(db.prepare("SELECT nick FROM data_Person").get().nick, "OKAPIFIELD");
    db.close();
  } finally {
    await app.stop();
    clean(at);
  }
});

test("files go with a record whose time is over, and with a field that the app no longer has", async () => {
  // A letter that is one character to SQLite and two to JavaScript.
  const PHOTOS = `app A
data 𐐀tay { guest: public Text left: public Date photo: public optional Image pass: public optional Image keep 30 days after left }
screen S { form 𐐀tay list 𐐀tay { text guest image photo image pass } }`;
  const at = folder();
  let app = await serve(at, PHOTOS);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const files = () => open(at, (db) => db.prepare("SELECT field, record FROM _files ORDER BY field").all().map((f) => `${f.field} ${f.record}`));
  try {
    const now = await version(app);
    const send = async (guest, left) => {
      const values = { guest, left, photo: null, pass: null };
      const sizes = [["photo", png.length], ["pass", png.length]];
      const body = Buffer.concat([Buffer.from(`${JSON.stringify([{ data: "𐐀tay", values, version: now }, sizes])}\n`), png, png]);
      const headers = { origin: app.url, "content-type": "application/x-skimra-files" };
      assert.equal((await fetch(`${app.url}/create`, { method: "POST", headers, body })).status, 204);
    };
    await send("new", today());
    await send("old", ago(31));
    await until(() => count(at, "data_𐐀tay") === 1 && files().length === 2, "the old one and its files to go");
    assert.deepEqual(files(), ["𐐀tay.pass 1", "𐐀tay.photo 1"]);
    await app.stop();
    const roles = (source) => source.replace("app A", "app A\nroles Boss").replace("screen S", "screen S who Boss");
    app = await serve(at, roles(PHOTOS).replace(" pass: public optional Image", "").replace(" image pass", ""), { address: "https://app.example.test" });
    await app.stop();
    assert.deepEqual(files(), ["𐐀tay.photo 1"]);
  } finally {
    await app.stop();
    clean(at);
  }
});

test("a space that could not be copied keeps what the app no longer has", async () => {
  const app = (more, shown) => `app A
roles Boss
space Cup who anyone as Boss keep 30 days
data Cup { name: public Text }
data Note { t: public Text${more} }
screen S who Boss { form Note list Cup { text name } list Note { text t${shown} } }`;
  const at = folder();
  const settings = { address: "https://app.example.test" };
  const made = [];
  let running = await serve(at, app(" old: public Text", " text old"));
  try {
    for (const name of ["One", "Two"]) {
      const answer = await fetch(`${running.url}/new`, { method: "POST", headers: { origin: running.url }, body: JSON.stringify({ values: { name } }) });
      assert.equal(answer.status, 200);
      made.push((await answer.json()).id);
    }
    await running.stop();
    const kept = (id) => {
      const db = new DatabaseSync(join(at, "app.spaces", `${id}.db`));
      try {
        return db.prepare("PRAGMA table_info(data_Note)").all().some((column) => column.name === "old");
      } finally {
        db.close();
      }
    };
    const visit = (id) => fetch(`${running.url}/s/${id}/api/me`).then((answer) => answer.text());
    running = await serve(at, app("", ""), { ...settings, uncopied: made[0] });
    await visit(made[0]);
    await visit(made[1]);
    // A form in them brings them up to date.
    for (const id of made) await fetch(`${running.url}/s/${id}/events`).then((answer) => answer.body.cancel());
    await until(() => !kept(made[1]), "the space that has a copy");
    assert.ok(kept(made[0]), "it was deleted without a copy");
    assert.match(running.output(), new RegExp(`${made[0]} keeps what is no longer in the code`));
    await running.stop();

    running = await serve(at, app("", ""), settings);
    await fetch(`${running.url}/s/${made[0]}/events`).then((answer) => answer.body.cancel());
    await until(() => !kept(made[0]), "it to go when there is a copy");
  } finally {
    await running.stop();
    clean(at);
  }
});

// Makes the copies older than a day, so that the next hour makes another.
const older = (at) => {
  const old = new Date(Date.now() - 2 * 86_400_000);
  for (const name of copiesIn(at)) utimesSync(join(at, "backups", name), old, old);
};
const copiesIn = (at) => readdirSync(join(at, "backups")).filter((name) => !name.includes(".half"));
const halves = (at) => readdirSync(join(at, "backups")).filter((name) => name.includes(".half"));
const RUN = { address: "https://app.example.test" };

test("the app answers while the daily copy is made, and what is over goes when it is done", async () => {
  const at = folder();
  const app = await serve(at, STAYS, { ...RUN, slow: "3000" });
  try {
    // Left by a server that was stopped halfway, and one that may still be made.
    writeFileSync(join(at, "backups", "app-2020-01-01T000000.db.half"), "");
    writeFileSync(join(at, "backups", "other-2020-01-01T000000.db.half"), "");
    const [first] = copiesIn(at);
    // A copy is named after the second it was made.
    await new Promise((next) => setTimeout(next, 1100));
    older(at);
    const making = () => halves(at).some((name) => !name.includes("2020")) || copiesIn(at).length > 1;
    const started = Date.now();
    // Nothing is in the folder until the wait is over, so this is before the copy is read.
    await rest();
    open(at, (db) => db.prepare("INSERT INTO data_Stay (guest, left) VALUES ('ZEBRACOPY', ?)").run(ago(31)));
    assert.ok(!making(), "the copy was not slow");
    const asked = Date.now();
    await loaded(app.url);
    assert.ok(Date.now() - asked < 700, "the app waited for the copy");
    await rest();
    if (Date.now() - started < 2600) assert.equal(count(at, "data_Stay"), 1, "it was removed while the copy was made");
    await until(() => copiesIn(at).length === 2, "the copy");
    await until(() => count(at, "data_Stay") === 0, "what is over to go");
    assert.ok(!bytes(at).includes("ZEBRACOPY"), "it is still in the file");
    await until(() => !halves(at).some((name) => name.startsWith("app-2020")), "what was left halfway to go");
    assert.deepEqual(halves(at), ["other-2020-01-01T000000.db.half"]);
    const made = new DatabaseSync(join(at, "backups", copiesIn(at).find((name) => name !== first)), { readOnly: true });
    assert.equal(made.prepare("SELECT COUNT(*) AS n FROM data_Stay").get().n, 1);
    made.close();
    // One is enough for a day.
    await rest();
    assert.equal(copiesIn(at).length, 2);
    assert.doesNotMatch(app.output(), /could not|No backup|not removed/);
  } finally {
    await app.stop();
    clean(at);
  }
});

test("a space that is removed while the daily copy is made does not come back, and the others are copied", async () => {
  const at = folder();
  const source = `app A
roles Boss
space Cup who anyone as Boss keep 30 days
data Cup { name: public Text }
screen S who Boss { list Cup { text name } }`;
  const made = [];
  let app = await serve(at, source);
  try {
    for (const name of ["One", "Two"]) {
      const answer = await fetch(`${app.url}/new`, { method: "POST", headers: { origin: app.url }, body: JSON.stringify({ values: { name } }) });
      made.push((await answer.json()).id);
    }
    await app.stop();
    app = await serve(at, source, { ...RUN, slow: "700" });
    await new Promise((next) => setTimeout(next, 1100));
    const [first] = copiesIn(at);
    older(at);
    await until(() => halves(at).length, "the copy to begin");
    // Too old, so the next hour removes it.
    open(at, (db) => db.prepare("UPDATE _spaces SET changed = 0 WHERE id = ?").run(made[1]));
    await until(() => copiesIn(at).length === 2, "the copy");
    const files = readdirSync(join(at, "backups", copiesIn(at).find((name) => name !== first)));
    assert.ok(files.includes("app.db") && files.includes(`${made[0]}.db`), files.join());
    await until(() => !existsSync(join(at, "app.spaces", `${made[1]}.db`)), "the space to go");
    assert.doesNotMatch(app.output(), /not in the copy|No backup/);
  } finally {
    await app.stop();
    clean(at);
  }
});

test("a daily copy that fails is told, and the app goes on", async () => {
  const at = folder();
  const app = await serve(at, STAYS, { ...RUN, backups: join(at, "backups") });
  try {
    // A file stands where the folder was.
    clean(join(at, "backups"));
    writeFileSync(join(at, "backups"), "");
    await until(() => app.output().includes("No backup was made"), "it to be told");
    await loaded(app.url);
  } finally {
    await app.stop();
    clean(at);
  }
});
