// Protected values in the database: nothing of them can be read without the key. node --test tests/secret.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { openAccounts } from "../runtime/accounts.mjs";
import { MAX_OPENED, openedSize, openSecret } from "../runtime/secret.mjs";
import { binary, sender, start, state } from "./server.mjs";

const app = (mark) => `app A
data P {
  title: public Text
  name: ${mark}Text
  born: ${mark}Date
  pay: ${mark}Int
  level: ${mark}Choice("Lowest", "Highest")
  member: ${mark}Bool
  unique name "The name is taken."
  keep 90 days
}
${mark ? "" : 'purpose W { reason "Needed for testing" uses P.name, P.born, P.pay, P.level, P.member }'}
screen S ${mark ? "" : "for W "}{
  heading "People"
  text "Sum {sum(P.pay)}"
  form P
  list P where pay > 100 and level == "Highest" by name {
    text title text name text "{born} {pay} {level}"
    if member { text "member" }
    button "Raise" { pay = pay + 1 }
  }
}`;
const PROTECTED = app("");
const PUBLIC = app("public ");

const PEOPLE = [
  { title: "Open one", name: "Örjan Hemlig", born: "1981-02-03", pay: "54321", level: "Highest", member: true },
  { title: "Open two", name: "Åsa Gömd", born: "1992-11-12", pay: "65432", level: "Highest", member: false },
  { title: "Open three", name: "Zoe Dold", born: "1973-07-08", pay: "7", level: "Lowest", member: false },
];
const SECRETS = ["Hemlig", "Gömd", "Dold", "1981-02-03", "1992-11-12", "Highest"];

const skimra = (...words) => {
  const { status, stdout, stderr } = spawnSync(binary, words, { encoding: "utf8", timeout: 20_000 });
  return { ok: status === 0, text: stdout + stderr };
};

async function folder(work) {
  const path = mkdtempSync(join(tmpdir(), "skimra-secret-"));
  const stops = [];
  const at = { path, file: join(path, "app.skim"), db: join(path, "app.db"), key: join(path, "app.key"), stops };
  writeFileSync(at.file, PROTECTED);
  try {
    await work(at);
  } finally {
    for (const stop of stops) await stop();
    rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function running(at) {
  const app = await start(at.file);
  const post = sender(app.url);
  let stopped = null;
  const stop = () => (stopped ??= (post.close(), app.stop()));
  at.stops.push(stop);
  const shown = () => state(app.url);
  const add = async (values) => post("/create", { data: "P", values, version: (await shown()).version }, "");
  return { ...app, post, shown, add, stop };
}

// Every byte of the databases, their logs and the copies.
function bytes(path) {
  return readdirSync(path, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.db(-wal|-shm)?$/.test(entry.name))
    .map((entry) => {
      for (let tries = 0; ; tries++) {
        try {
          return readFileSync(join(entry.parentPath, entry.name)).toString("latin1");
        } catch (error) {
          // SQLite removes a log when its database is closed.
          if (error.code === "ENOENT") return "";
          // Windows keeps others out while SQLite writes. A file is never skipped for that.
          if (error.code !== "EBUSY" || tries === 100) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        }
      }
    })
    .join("\n");
}
const written = (path, text) => bytes(path).includes(Buffer.from(text).toString("latin1"));
const listed = (shown) => shown.screens[0].nodes.find((node) => node.kind === "list").items;
const names = (shown) => listed(shown).map((item) => item.nodes[1].value);

async function eventually(check) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 25));
  }
  assert.fail("it never happened");
}

test("protected values are used as before, and are nowhere to be read in the files or a copy", () =>
  folder(async (at) => {
    const { post, shown, add } = await running(at);
    for (const person of PEOPLE) assert.equal((await add(person)).status, 204);
    // Capitals and Swedish letters are the same name to a rule, also when it is stored encrypted.
    assert.match((await add({ ...PEOPLE[1], name: "ÅSA GÖMD" })).text, /The name is taken/);

    const first = await shown();
    assert.deepEqual(names(first), ["Åsa Gömd", "Örjan Hemlig"], "filtered and sorted by what is protected");
    assert.equal(first.screens[0].nodes.find((n) => n.value?.startsWith("Sum")).value, "Sum 119760");
    assert.equal(listed(first)[1].nodes[2].value, "1981-02-03 54321 Highest");
    assert.equal(listed(first)[1].nodes[3].value, "member");
    const raise = listed(first)[0].nodes.find((n) => n.value === "Raise");
    assert.equal((await post("/act", { action: raise.action, id: raise.id, version: first.version }, "")).status, 204);
    assert.match(listed(await shown())[0].nodes[2].value, /65433/);

    assert.ok(skimra("backup", at.file, join(at.path, "copies")).ok);
    assert.ok(existsSync(`${at.db}-wal`), "the log is looked through too");
    for (const secret of SECRETS) assert.ok(!written(at.path, secret), secret);
    for (const open of ["Open one", "Open two"]) assert.ok(written(at.path, open), open);
    const db = new DatabaseSync(at.db, { readOnly: true });
    const kinds = db.prepare("SELECT DISTINCT typeof(name) || typeof(born) || typeof(pay) || typeof(level) || typeof(member) AS t FROM data_P").all();
    // The same value never looks the same twice.
    const { n } = db.prepare("SELECT COUNT(DISTINCT level) AS n FROM data_P").get();
    db.close();
    assert.deepEqual(kinds.map((row) => row.t), ["blob".repeat(5)]);
    assert.equal(n, 3);
    assert.ok(!written(at.path, readFileSync(at.key, "utf8").trim()), "the key is only in its own file");
  }));

test("what was stored before is encrypted at the next start, and opened again if it is made public", () =>
  folder(async (at) => {
    writeFileSync(at.file, PUBLIC);
    const before = await running(at);
    for (const person of PEOPLE) assert.equal((await before.add(person)).status, 204);
    await eventually(() => written(at.path, "Hemlig"));
    await before.stop();

    writeFileSync(at.file, PROTECTED);
    const after = await running(at);
    assert.deepEqual(names(await after.shown()), ["Åsa Gömd", "Örjan Hemlig"]);
    for (const secret of SECRETS) assert.ok(!written(at.path, secret), secret);

    // The code changes while the app runs.
    writeFileSync(at.file, PUBLIC);
    await eventually(() => written(at.path, "Hemlig"));
    assert.deepEqual(names(await after.shown()), ["Åsa Gömd", "Örjan Hemlig"]);
    writeFileSync(at.file, PROTECTED);
    await eventually(() => !written(at.path, "Hemlig"));
    assert.deepEqual(names(await after.shown()), ["Åsa Gömd", "Örjan Hemlig"]);
  }));

test("without the right key the app does not start, and nothing is written over", () =>
  folder(async (at) => {
    const first = await running(at);
    assert.equal((await first.add(PEOPLE[0])).status, 204);
    await first.stop();
    const aside = join(at.path, "aside.key");
    renameSync(at.key, aside);
    const attempt = () => skimra("dev", at.file, "--port", "0", "--no-open");
    const missing = attempt();
    assert.match(missing.text, /app\.key is missing/);
    assert.ok(!existsSync(at.key), "a new key would hide that the old one is gone");

    writeFileSync(at.key, `${Buffer.alloc(32, 7).toString("base64")}\n`);
    assert.match(attempt().text, /is not the one/);
    writeFileSync(at.key, "too short");
    assert.match(attempt().text, /does not hold a key/);

    copyFileSync(aside, at.key);
    const again = await running(at);
    assert.deepEqual(names(await again.shown()), ["Örjan Hemlig"]);
  }));

test("a copy can only be put back where its key is", () =>
  folder(async (at) => {
    const first = await running(at);
    assert.equal((await first.add(PEOPLE[0])).status, 204);
    const copy = skimra("backup", at.file).text.match(/Saved (.+\.db)/)[1];
    await first.stop();

    // Another computer, first without the key and then with it.
    const other = join(at.path, "other");
    mkdirSync(other);
    const there = { ...at, path: other, file: join(other, "app.skim") };
    writeFileSync(there.file, PROTECTED);
    const refused = skimra("restore", there.file, copy);
    assert.ok(!refused.ok && refused.text.includes("needs another key"), refused.text);
    assert.ok(!existsSync(join(other, "app.db")));
    copyFileSync(at.key, join(other, "app.key"));
    const restored = skimra("restore", there.file, copy);
    assert.ok(restored.ok, restored.text);
    assert.deepEqual(names(await (await running(there)).shown()), ["Örjan Hemlig"]);
  }));

test("a value that is moved to another field or has been changed is not shown", () =>
  folder(async (at) => {
    const { shown, add } = await running(at);
    for (const person of PEOPLE) assert.equal((await add(person)).status, 204);
    const db = new DatabaseSync(at.db, { timeout: 5000 });
    db.exec("UPDATE data_P SET name = level WHERE title = 'Open one'");
    db.close();
    const seen = await shown();
    assert.equal(seen.errors.length, 1);
    assert.ok(!JSON.stringify(seen).includes("Örjan"));
  }));

test("values that have been opened share one limit in memory", () =>
  folder(async (at) => {
    const main = new DatabaseSync(at.db);
    openAccounts(main);
    const secret = openSecret(main, at.db);
    for (let space = 0; space < 5; space++) {
      const vault = secret.vault(`space${space}`);
      for (let i = 0; i < 500; i++) {
        const text = `${i} `.padEnd(9999, "語");
        assert.equal(vault.open(vault.seal(text, "a.b"), "a.b"), text);
      }
    }
    assert.ok(openedSize() <= MAX_OPENED && openedSize() > MAX_OPENED / 2, `${openedSize()}`);
    main.close();
  }));

test("commands that make the key at the same time agree on it", () =>
  folder(async (at) => {
    const from = (name) => JSON.stringify(new URL(`../runtime/${name}`, import.meta.url).href);
    const code = `import { DatabaseSync } from "node:sqlite";
      import { openAccounts } from ${from("accounts.mjs")};
      import { openSecret } from ${from("secret.mjs")};
      const db = new DatabaseSync(process.argv[1], { timeout: 5000 });
      openAccounts(db);
      openSecret(db, process.argv[1]);`;
    const main = new DatabaseSync(at.db);
    main.exec("PRAGMA journal_mode = WAL");
    openAccounts(main);
    main.close();
    const one = () =>
      new Promise((done) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", code, at.db]);
        let text = "";
        child.stderr.on("data", (chunk) => (text += chunk));
        child.once("close", (status) => done([status, text]));
      });
    for (const [status, text] of await Promise.all(Array.from({ length: 8 }, one))) assert.equal(status, 0, text);
  }));

const SPACES = (mark) => `app A
roles Boss
space Cup who anyone as Boss keep 30 days
data Cup { name: public Text }
data P { name: ${mark}Text }
${mark ? "" : 'purpose W { reason "Needed for testing" uses P.name who Boss }'}
screen Out who anyone { list Cup { text name } }
screen In ${mark ? "who Boss" : "for W"} { form P list P { text name } }`;

// Spaces with a name in each, from before it was protected.
async function spaces(at, count) {
  writeFileSync(at.file, SPACES("public "));
  const app = await running(at);
  const { version } = await app.shown();
  const made = [];
  for (let i = 0; i < count; i++) {
    const response = await app.post("/new", { values: { name: "Cup" }, version }, "");
    const { id } = JSON.parse(response.text);
    const cookie = response.headers["set-cookie"][0].split(";")[0];
    const values = { name: `Hemlig ${i}` };
    assert.equal((await app.post(`/s/${id}/create`, { data: "P", values, version }, cookie)).status, 204);
    made.push({ id, cookie, file: join(at.path, "app.spaces", `${id}.db`) });
  }
  return { app, made };
}

test("spaces that nobody opens are encrypted too, and one with a damaged value does not stop the rest", () =>
  folder(async (at) => {
    const { app, made } = await spaces(at, 3);
    await app.stop();
    assert.ok(written(at.path, "Hemlig 1"));
    writeFileSync(at.file, SPACES(""));
    const sealed = await running(at);
    await eventually(() => !written(at.path, "Hemlig"));
    await sealed.stop();

    const db = new DatabaseSync(made[0].file);
    db.exec("UPDATE data_P SET name = x'0102030405'");
    db.close();
    writeFileSync(at.file, SPACES("public "));
    const again = await running(at);
    assert.deepEqual((await again.shown()).errors, [], again.output());
    assert.ok(again.output().includes(made[0].id));
    // The name of the cookie holds the port, which is another one now.
    const cookie = `skimra_${new URL(again.url).port}=${made[1].cookie.split("=")[1]}`;
    const other = await state(`${again.url}/s/${made[1].id}`, cookie);
    assert.ok(JSON.stringify(other).includes("Hemlig 1"));
    // A code that is not a text is only a wrong code.
    assert.equal((await again.post(`/s/${made[1].id}/enter`, { code: { toString: 1 } }, "")).status, 401);
  }));

test("a restore that fails leaves everything as it was", () =>
  folder(async (at) => {
    const { app, made } = await spaces(at, 1);
    const copy = skimra("backup", at.file).text.match(/Saved (.+)/)[1].trim();
    const { version } = await app.shown();
    const late = JSON.parse((await app.post("/new", { values: { name: "Late" }, version }, "")).text).id;
    await app.stop();
    mkdirSync(`${at.db}.new`);
    assert.ok(!skimra("restore", at.file, copy).ok);
    for (const id of [made[0].id, late]) assert.ok(existsSync(join(at.path, "app.spaces", `${id}.db`)), id);
  }));

test("the key can be kept somewhere else, and only its owner can read it", () =>
  folder(async (at) => {
    const elsewhere = join(at.path, "keys");
    mkdirSync(elsewhere);
    process.env.SKIMRA_KEY = join(elsewhere, "mine");
    try {
      const { add } = await running(at);
      assert.equal((await add(PEOPLE[0])).status, 204);
      assert.ok(!existsSync(at.key));
      assert.equal(Buffer.from(readFileSync(process.env.SKIMRA_KEY, "utf8"), "base64").length, 32);
      if (process.platform !== "win32") assert.equal(statSync(process.env.SKIMRA_KEY).mode & 0o777, 0o600);
    } finally {
      delete process.env.SKIMRA_KEY;
    }
  }));
