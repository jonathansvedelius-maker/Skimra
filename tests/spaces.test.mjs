// Apps that anyone can start a copy of: the copies, their links and their limits. node --test tests/spaces.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { openAccounts } from "../runtime/accounts.mjs";
import { openSecret } from "../runtime/secret.mjs";
import { MAX_VISITS, openSpaces } from "../runtime/spaces.mjs";
import { binary, page, sender, start, state } from "./server.mjs";

const APP = `app A
roles Boss, Hand
space Cup who anyone as Boss keep 30 days
data Cup { name: public Text }
data Note { t: public Text unique t "Already there" }
screen Out who anyone { list Cup { text name } list Note { text t } }
screen In who Boss, Hand { form Note list Note { text t button "Remove" { remove } } }
screen End who Boss { list Cup { text name button "Close" { remove } } }`;

// An app that asks strangers to accept its terms.
const TERMS = `app A
roles Boss
space Cup who anyone as Boss keep 30 days
terms "Terms" { "Be kind." "help@example.org" }
data Cup { name: public Text }
data Note { t: public Text }
screen Out who anyone { form Note list Cup { text name } list Note { text t } }
screen In who Boss { form Note list Note { text t } }`;

const skimra = (...words) => {
  const { status, stdout, stderr } = spawnSync(binary, words, { encoding: "utf8" });
  return { ok: status === 0, text: stdout + stderr };
};

async function folder(work) {
  const path = mkdtempSync(join(tmpdir(), "skimra-spaces-"));
  const file = join(path, "app.skim");
  writeFileSync(file, APP);
  const stops = [];
  try {
    await work({ path, file, stops, spaces: join(path, "app.spaces") });
  } finally {
    for (const stop of stops) await stop();
    rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const cookieOf = (response) => response.headers["set-cookie"][0].split(";")[0];

// A visitor of the development server.
function client(app) {
  const post = sender(app.url);
  const version = async () => (await state(app.url)).version;
  const create = async (name) => {
    const response = await post("/new", { values: { name }, version: await version() }, "");
    assert.equal(response.status, 200, response.text);
    const { id, code } = JSON.parse(response.text);
    return { id, code, cookie: cookieOf(response), path: `/s/${id}`, headers: response.headers };
  };
  return {
    post,
    version,
    create,
    state: (space, cookie = "") => state(app.url + space.path, cookie),
    add: async (space, text, cookie = space.cookie) =>
      post(`${space.path}/create`, { data: "Note", values: { t: text }, version: await version() }, cookie),
    link: async (space, role, cookie = space.cookie) =>
      post(`${space.path}/code`, { role, version: await version() }, cookie),
    enter: (space, code) => post(`${space.path}/enter`, { code }, ""),
  };
}

const texts = (shown, screen) => JSON.stringify(shown.screens.find((s) => s.name === screen));

async function dev(work) {
  await folder(async (at) => {
    const app = await start(at.file);
    at.stops.push(app.stop);
    const visitor = client(app);
    at.stops.push(async () => visitor.post.close());
    await work({ ...at, app, visitor });
  });
}

test("two spaces never see or change each other", () =>
  dev(async ({ app, visitor }) => {
    const front = await state(app.url);
    assert.deepEqual([front.front.days, front.screens, front.front.fields.map((f) => f.name)], [30, [], ["name"]]);

    const one = await visitor.create("First cup");
    const two = await visitor.create("Second cup");
    assert.notEqual(one.id, two.id);
    assert.equal((await visitor.add(one, "only in one")).status, 204);
    assert.equal((await visitor.add(two, "only in two")).status, 204);
    // The same text is unique in each space, not across them.
    assert.equal((await visitor.add(two, "only in one")).status, 204);

    const seen = JSON.stringify(await visitor.state(one));
    assert.ok(seen.includes("First cup") && seen.includes("only in one"));
    assert.ok(!seen.includes("Second cup") && !seen.includes("only in two"));
    assert.ok(!JSON.stringify(await state(app.url)).includes("cup"), "the front page lists nothing");

    // The owner of one is a stranger in the other, whatever cookie is sent there.
    assert.equal((await visitor.add(two, "intruder", one.cookie)).status, 401);
    assert.equal((await visitor.link(two, "Hand", one.cookie)).status, 401);
    assert.equal((await visitor.state(two, one.cookie)).user, null);
    assert.equal((await visitor.enter(two, one.code)).status, 401);
  }));

test("open pages keep to their own space when all are drawn again", () =>
  dev(async ({ app, file, visitor }) => {
    const one = await visitor.create("First cup");
    const two = await visitor.create("Second cup");
    const pages = [await page(app.url + one.path, ""), await page(app.url + two.path, "")];
    // The same role in both, which is where a shared drawing would leak.
    writeFileSync(file, APP.replace("list Cup { text name } list Note", "list Cup { text name text name } list Note"));
    for (const seen of pages) await seen.reach(2);
    const [first, second] = pages.map((seen) => JSON.stringify(seen.state));
    for (const seen of pages) seen.close();
    assert.ok(first.includes("First cup") && !first.includes("Second cup"), first);
    assert.ok(second.includes("Second cup") && !second.includes("First cup"), second);
  }));

test("without a link a space can only be looked at", () =>
  dev(async ({ app, visitor }) => {
    const space = await visitor.create("Cup");
    const outside = await visitor.state(space);
    assert.deepEqual([outside.user, outside.login, outside.enter, outside.screens.map((s) => s.name)], [null, false, true, ["Out"]]);
    assert.equal((await visitor.add(space, "x", "")).status, 401);
    const version = await visitor.version();
    assert.equal((await visitor.post(`${space.path}/act`, { action: 0, version }, "")).status, 401);
    assert.equal((await visitor.enter(space, "guess")).status, 401);
    // Nothing of accounts, and nothing outside a space.
    for (const path of ["/login", "/setup", "/create", "/act", `${space.path}/login`, "/s/aaaaaaaa/create", "/s/aaaaaaaa/enter"]) {
      assert.equal((await visitor.post(path, { version }, space.cookie)).status, 404, path);
    }
    assert.equal((await state(`${app.url}/s/aaaaaaaa`)).gone, true);
    const page = await fetch(app.url + space.path);
    assert.equal(page.headers.get("x-robots-tag"), "noindex");
    assert.match(space.headers["set-cookie"][0], new RegExp(`HttpOnly; SameSite=Strict; Path=${space.path}; Max-Age=2592000$`));
  }));

test("a new link stops the old one and those who came by it", () =>
  dev(async ({ visitor }) => {
    const space = await visitor.create("Cup");
    const first = JSON.parse((await visitor.link(space, "Hand")).text).code;
    const helper = cookieOf(await visitor.enter(space, first));
    assert.equal((await visitor.state(space, helper)).user.role, "Hand");
    assert.equal((await visitor.state(space, helper)).links, undefined);
    assert.equal((await visitor.add(space, "from a hand", helper)).status, 204);
    assert.equal((await visitor.link(space, "Boss", helper)).status, 403, "only the owner makes codes");
    assert.equal((await visitor.link(space, "Nobody")).status, 403);

    await visitor.link(space, "Hand");
    assert.equal((await visitor.enter(space, first)).status, 401);
    assert.equal((await visitor.add(space, "too late", helper)).status, 401);

    // A new link for the owner: the one who made it stays, the others do not.
    const other = cookieOf(await visitor.enter(space, space.code));
    const mine = cookieOf(await visitor.enter(space, space.code));
    const fresh = JSON.parse((await visitor.link(space, "Boss", mine)).text).code;
    assert.equal((await visitor.enter(space, space.code)).status, 401);
    assert.equal((await visitor.state(space, other)).user, null);
    assert.equal((await visitor.state(space, mine)).user.role, "Boss");
    assert.equal((await visitor.state(space, cookieOf(await visitor.enter(space, fresh)))).user.role, "Boss");

    const out = await visitor.post(`${space.path}/logout`, {}, mine);
    assert.equal(out.status, 204);
    assert.equal((await visitor.state(space, mine)).user, null);
  }));

test("removing the record of a space removes everything of it", () =>
  dev(async ({ visitor, spaces, path }) => {
    const space = await visitor.create("Short cup");
    const kept = await visitor.create("Long cup");
    const shown = await visitor.state(space, space.cookie);
    const close = shown.screens.find((s) => s.name === "End").nodes[0].items[0].nodes.find((n) => n.kind === "button");
    const pressed = await visitor.post(`${space.path}/act`, { action: close.action, id: close.id, version: shown.version }, space.cookie);
    assert.equal(pressed.status, 204, pressed.text);
    assert.equal((await visitor.state(space)).gone, true);
    assert.equal((await visitor.enter(space, space.code)).status, 404);
    assert.deepEqual(readdirSync(spaces).filter((name) => name.startsWith(space.id)), []);
    assert.ok(existsSync(join(spaces, `${kept.id}.db`)));
    const db = new DatabaseSync(join(path, "app.db"), { readOnly: true });
    for (const table of ["_spaces", "_keys", "_visits"]) {
      const column = table === "_spaces" ? "id" : "space";
      assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).get(space.id).n, 0, table);
    }
    db.close();
  }));

test("a version that would hide or mix up the spaces is refused", () =>
  dev(async ({ app, file, visitor }) => {
    const space = await visitor.create("Cup");
    for (const [change, message] of [
      [APP.replace("space Cup who anyone as Boss keep 30 days\n", "").replace("button \"Close\" { remove }", "button \"Close\" { name = \"x\" }"), "hide"],
      [APP.replace("space Cup who", "space Note who").replace("form Note ", "form Cup "), "Keep space Cup"],
      [APP.replace("data Note { t: public Text", "data Note { t: public Int"), "another type"],
    ]) {
      writeFileSync(file, change);
      let shown;
      for (let i = 0; i < 100; i++) {
        shown = await visitor.state(space, space.cookie);
        if (shown.errors.some((error) => error.message.includes(message))) break;
        await new Promise((done) => setTimeout(done, 25));
      }
      assert.ok(shown.errors.some((error) => error.message.includes(message)), `${message}: ${app.output()}`);
      // The version before stays, with everything that was stored.
      assert.ok(texts(shown, "End").includes("Cup"));
      writeFileSync(file, APP);
      for (let i = 0; i < 100 && (await visitor.state(space, space.cookie)).errors.length; i++) {
        await new Promise((done) => setTimeout(done, 25));
      }
    }
  }));

test("the owner of the server can list, link and remove spaces", () =>
  dev(async ({ file, visitor }) => {
    const space = await visitor.create("Name\u001b[31m with tricks");
    const listed = skimra("spaces", file, "list");
    assert.ok(listed.ok && listed.text.includes(space.id) && listed.text.includes("Name [31m with tricks"), listed.text);

    const made = skimra("spaces", file, "code", space.id);
    const key = made.text.match(/Code: (\S+)/)[1];
    assert.equal((await visitor.enter(space, space.code)).status, 401);
    assert.equal((await visitor.enter(space, key)).status, 204);
    assert.ok(!skimra("spaces", file, "code", space.id, "Nobody").ok);
    assert.ok(!skimra("spaces", file, "remove", "aaaaaaaa").ok);
    assert.ok(!skimra("user", file, "add", "anna", "Boss").ok);

    assert.ok(skimra("spaces", file, "remove", space.id).ok);
    assert.equal((await visitor.state(space)).gone, true);
    assert.equal((await visitor.add(space, "x")).status, 404);
  }));

// `run`, as others reach it through Cloudflare.
const ADDRESS = "https://app.example.test";
async function live(at, ...words) {
  const child = spawn(binary, ["run", at.file, "--port", "0", "--address", ADDRESS, "--cloudflare", ...words]);
  let output = "";
  const closed = new Promise((done) => child.once("close", done));
  const stop = () => (child.kill(), closed);
  at.stops.push(stop);
  await new Promise((resolve, reject) => {
    const read = (chunk) => (output += chunk).includes("running at") && resolve();
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("close", () => reject(new Error(output)));
  });
  return { port: output.match(/http:\/\/localhost:(\d+)/)[1], stop };
}

const ask = (port, path, ip, body, cookie = "") =>
  new Promise((resolve, reject) => {
    const headers = { host: "app.example.test", origin: ADDRESS, "x-forwarded-proto": "https", "cf-connecting-ip": ip, cookie };
    const options = { method: body ? "POST" : "GET", headers, agent: false };
    const sent = http.request(`http://127.0.0.1:${port}${path}`, options, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        text += chunk;
        const found = path.endsWith("/events") && text.match(/data: (.*"name":"A".*)\n\n/);
        if (!found) return;
        resolve({ status: response.statusCode, state: JSON.parse(found[1]) });
        sent.destroy();
      });
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, text }));
    });
    sent.setTimeout(10_000, () => sent.destroy(new Error(`No answer from ${path}`)));
    sent.on("error", reject);
    sent.end(body && JSON.stringify(body));
  });

async function make(port, ip, name) {
  const version = (await ask(port, "/events", ip)).state.version;
  const response = await ask(port, "/new", ip, { values: { name }, version });
  return { ...response, ...(response.status === 200 ? JSON.parse(response.text) : {}) };
}

test("one place cannot start spaces without end, and the live cookie is only for its space", () =>
  folder(async (at) => {
    const { port } = await live(at);
    const first = await make(port, "203.0.113.5", "Cup 0");
    assert.match(first.headers["set-cookie"][0], new RegExp(`^__Secure-skimra=\\S+; HttpOnly; SameSite=Strict; Path=/s/${first.id}; Secure; Max-Age=2592000$`));
    for (let i = 1; i < 10; i++) assert.equal((await make(port, "203.0.113.5", `Cup ${i}`)).status, 200);
    assert.equal((await make(port, "203.0.113.5", "One too many")).status, 429);
    assert.equal((await make(port, "198.51.100.7", "Another place")).status, 200);
    // A refused form does not count.
    for (let i = 0; i < 12; i++) assert.equal((await make(port, "198.51.100.8", "")).status, 400);
    assert.equal((await make(port, "198.51.100.8", "Still fine")).status, 200);
  }));

test("a space is removed when it has not changed for as long as it is kept", () =>
  folder(async (at) => {
    const running = await live(at);
    const old = await make(running.port, "203.0.113.5", "Old");
    const fresh = await make(running.port, "203.0.113.5", "Fresh");
    await running.stop();
    const db = new DatabaseSync(join(at.path, "app.db"));
    db.prepare("UPDATE _spaces SET changed = ? WHERE id = ?").run(Date.now() - 31 * 24 * 60 * 60 * 1000, old.id);
    db.close();
    const { port } = await live(at);
    assert.equal((await ask(port, `/s/${old.id}/events`, "203.0.113.5")).state.gone, true);
    assert.equal((await ask(port, `/s/${fresh.id}/events`, "203.0.113.5")).state.gone, undefined);
    assert.ok(!existsSync(join(at.spaces, `${old.id}.db`)));
  }));

test("a copy holds every space, without anyone's visit, and can be restored", () =>
  folder(async (at) => {
    const running = await live(at);
    const space = await make(running.port, "203.0.113.5", "Cup to keep");
    const made = skimra("backup", at.file, join(at.path, "copies"));
    assert.ok(made.ok, made.text);
    const copy = join(at.path, "copies", readdirSync(join(at.path, "copies"))[0]);
    assert.deepEqual(readdirSync(copy).sort(), ["app.db", `${space.id}.db`].sort());
    const db = new DatabaseSync(join(copy, "app.db"), { readOnly: true });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM _visits").get().n, 0);
    db.close();
    assert.match(skimra("restore", at.file, copy).text, /Stop it first/);
    await running.stop();

    assert.ok(skimra("spaces", at.file, "remove", space.id).ok);
    assert.ok(!existsSync(join(at.spaces, `${space.id}.db`)));
    const restored = skimra("restore", at.file, copy);
    assert.ok(restored.ok, restored.text);
    assert.ok(existsSync(join(at.spaces, `${space.id}.db`)));

    // The link still works, the visit does not.
    const { port } = await live(at);
    const shown = await ask(port, `/s/${space.id}/events`, "203.0.113.5", undefined, `__Secure-skimra=x`);
    assert.ok(JSON.stringify(shown.state).includes("Cup to keep"));
    assert.equal((await ask(port, `/s/${space.id}/enter`, "203.0.113.5", { code: space.code })).status, 204);
    assert.ok(readdirSync(join(at.path, "backups")).some((name) => name.endsWith("-before-restore")));
  }));

test("an address for a lost code is only shown on the command line, and is stored encrypted", () =>
  dev(async ({ app, visitor, file, path }) => {
    const version = await visitor.version();
    const make = (mail) => visitor.post("/new", { values: { name: "Cup" }, mail, version }, "");
    for (const wrong of ["anna", "a@b.se\u001b[31m", "a@b.se, c@d.se", 5, { a: 1 }, `${"a".repeat(200)}@b.se`]) {
      const refused = await make(wrong);
      assert.equal(refused.status, 400, JSON.stringify(wrong));
      assert.equal(JSON.parse(refused.text).field, "_mail");
    }
    const made = await make(" anna.berg@example.se ");
    assert.equal(made.status, 200, made.text);
    const { id } = JSON.parse(made.text);
    for (const cookie of ["", cookieOf(made)]) {
      assert.ok(!JSON.stringify(await state(`${app.url}/s/${id}`, cookie)).includes("anna.berg"));
    }
    assert.ok(skimra("backup", file).ok);
    const files = readdirSync(path, { recursive: true }).filter((name) => /\.db(-wal)?$/.test(name));
    assert.ok(files.length >= 4);
    for (const name of files) assert.ok(!readFileSync(join(path, name), "latin1").includes("anna.berg"), name);

    assert.ok(!skimra("spaces", file, "list").text.includes("anna.berg"));
    assert.match(skimra("spaces", file, "code", id).text, /Send it to: anna\.berg@example\.se\./);
    const without = JSON.parse((await make("")).text).id;
    assert.match(skimra("spaces", file, "code", without).text, /make sure who is asking/);
    // It goes with the space.
    assert.ok(skimra("spaces", file, "remove", id).ok);
    const db = new DatabaseSync(join(path, "app.db"), { readOnly: true });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM _contacts").get().n, 0);
    db.close();
  }));

test("one space is brought back from a copy, and the others are left as they are", () =>
  folder(async (at) => {
    let app = await start(at.file);
    let visitor = client(app);
    const version = await visitor.version();
    const lost = JSON.parse((await visitor.post("/new", { values: { name: "Lost" }, mail: "a@example.se", version }, "")).text);
    const [kept, stays] = [await visitor.create("Kept"), await visitor.create("Stays")];
    for (const space of [kept, stays]) assert.equal((await visitor.add(space, "before")).status, 204);
    const copy = skimra("backup", at.file).text.match(/Saved (.+)/)[1].trim();

    for (const space of [kept, stays]) assert.equal((await visitor.add(space, "after")).status, 204);
    const code = JSON.parse((await visitor.link(kept, "Hand")).text).code;
    assert.ok(skimra("spaces", at.file, "remove", lost.id).ok);
    assert.ok(!skimra("spaces", at.file, "list").text.includes(lost.id));
    assert.match(skimra("spaces", at.file, "list", copy).text, new RegExp(`${lost.id} .* Lost`));
    assert.match(skimra("spaces", at.file, "restore", lost.id, copy).text, /Stop it first/);
    visitor.post.close();
    await app.stop();

    assert.ok(!skimra("spaces", at.file, "restore", "aaaaaaaa", copy).ok);
    assert.ok(!skimra("spaces", at.file, "restore", "../app", copy).ok);
    assert.ok(!skimra("spaces", at.file, "restore", lost.id, at.path).ok);
    const back = skimra("spaces", at.file, "restore", lost.id, copy);
    assert.ok(back.ok && back.text.includes("codes from the copy work again"), back.text);
    const over = skimra("spaces", at.file, "restore", kept.id, copy);
    assert.ok(over.ok && over.text.includes("keeps the codes"), over.text);
    const saved = new DatabaseSync(over.text.match(/kept in (.+)/)[1].trim(), { readOnly: true });
    assert.equal(saved.prepare("SELECT COUNT(*) AS n FROM data_Note").get().n, 2);
    saved.close();

    app = await start(at.file);
    at.stops.push(app.stop);
    visitor = client(app);
    at.stops.push(async () => visitor.post.close());
    const seen = async (space) => texts(await visitor.state(space), "Out");
    const found = { path: `/s/${lost.id}` };
    assert.ok((await seen(found)).includes("Lost"));
    assert.equal((await visitor.enter(found, lost.code)).status, 204);
    assert.ok((await seen(kept)).includes("before") && !(await seen(kept)).includes("after"));
    assert.equal((await visitor.enter(kept, code)).status, 204, "a code made after the copy still works");
    assert.ok((await seen(stays)).includes("before") && (await seen(stays)).includes("after"));
    assert.match(skimra("spaces", at.file, "code", lost.id).text, /a@example\.se/);
  }));

test("a copy that someone has changed cannot reach the other spaces or the terminal", () =>
  folder(async (at) => {
    const app = await start(at.file);
    const visitor = client(app);
    const version = await visitor.version();
    const lost = JSON.parse((await visitor.post("/new", { values: { name: "Lost" }, mail: "a@example.se", version }, "")).text);
    const kept = await visitor.create("Kept");
    const keptId = kept.path.slice(3);
    const copy = skimra("backup", at.file).text.match(/Saved (.+)/)[1].trim();
    visitor.post.close();
    await app.stop();
    assert.ok(skimra("spaces", at.file, "remove", lost.id).ok);
    const keys = () => {
      const db = new DatabaseSync(join(at.path, "app.db"), { readOnly: true });
      const found = JSON.stringify(db.prepare("SELECT hex(key) AS key, space, role FROM _keys ORDER BY key").all());
      db.close();
      return found;
    };
    let copies = 0;
    const changed = (sql, ...values) => {
      const path = join(at.path, `changed-${copies++}`);
      cpSync(copy, path, { recursive: true });
      const db = new DatabaseSync(join(path, "app.db"));
      for (const line of [sql].flat()) db.prepare(line).run(...values);
      db.close();
      return path;
    };
    const before = keys();
    for (const [path, message] of [
      [changed("DELETE FROM _settings WHERE name = 'key'"), /another key/],
      [changed("UPDATE _settings SET value = 'Other' WHERE name = 'space'"), /another app/],
      [changed("DROP TABLE _spaces"), /not a copy of an app with spaces/],
      [changed("UPDATE _spaces SET created = 1e300"), /There is no/],
      // The code of one space, said to be for another.
      [changed([`DELETE FROM _keys WHERE space = '${lost.id}'`, `UPDATE _keys SET space = '${lost.id}'`]), /codes in that copy are not right/],
    ]) {
      const refused = skimra("spaces", at.file, "restore", lost.id, path);
      assert.ok(!refused.ok && message.test(refused.text), refused.text);
      assert.equal(keys(), before);
      assert.ok(!existsSync(join(at.spaces, `${lost.id}.db`)));
    }
    const odd = changed("UPDATE _spaces SET id = ? WHERE id = ?", "../\u001b[31mred", lost.id);
    const listed = skimra("spaces", at.file, "list", odd);
    assert.ok(listed.ok && listed.text.includes("Kept") && !listed.text.includes("red"), listed.text);

    const steering = changed("UPDATE _contacts SET mail = ?", "a@example.se\u001b[31m");
    assert.ok(skimra("spaces", at.file, "restore", lost.id, steering).ok);
    const said = skimra("spaces", at.file, "code", lost.id);
    assert.ok(said.ok && !said.text.includes("\u001b"), JSON.stringify(said.text));

    // Whatever was there is kept, also when it is replaced twice within a second.
    const twice = [1, 2, 3].map(() => skimra("spaces", at.file, "restore", keptId, copy).text.match(/kept in (.+)/)[1].trim());
    assert.equal(new Set(twice).size, 3);
    for (const path of twice) assert.ok(existsSync(path), path);
    assert.ok(readdirSync(at.spaces).every((name) => /^[a-z0-9]{8}\.db$/.test(name)), readdirSync(at.spaces).join());
  }));

// Only Windows refuses to move a file that is in use.
test("a space that cannot be replaced is left as it was", { skip: process.platform !== "win32" }, () =>
  folder(async (at) => {
    const app = await start(at.file);
    const visitor = client(app);
    const space = await visitor.create("Cup");
    const copy = skimra("backup", at.file).text.match(/Saved (.+)/)[1].trim();
    assert.equal((await visitor.add(space, "after")).status, 204);
    visitor.post.close();
    await app.stop();
    const id = space.path.slice(3);
    const path = join(at.spaces, `${id}.db`);
    const count = () => {
      const db = new DatabaseSync(path, { readOnly: true });
      const { n } = db.prepare("SELECT COUNT(*) AS n FROM data_Note").get();
      db.close();
      return n;
    };
    const holding = new DatabaseSync(path);
    holding.prepare("SELECT COUNT(*) FROM data_Note").get();
    const refused = skimra("spaces", at.file, "restore", id, copy);
    holding.close();
    assert.ok(!refused.ok && refused.text.includes("nothing was changed"), refused.text);
    assert.equal(count(), 1);
    assert.ok(skimra("spaces", at.file, "restore", id, copy).ok);
    assert.equal(count(), 0);
  }));

test("a code alone finds its own space, until too many are wrong", () =>
  dev(async ({ visitor }) => {
    const [one, two] = [await visitor.create("One"), await visitor.create("Two")];
    const enter = (code) => visitor.post("/enter", { code }, "");
    for (const [space, code] of [[one, one.code], [two, two.code.replace("-", "").toLowerCase()]]) {
      const found = await enter(code);
      assert.equal(found.status, 200, found.text);
      assert.deepEqual(JSON.parse(found.text), { id: space.path.slice(3) });
      assert.match(found.headers["set-cookie"][0], new RegExp(`Path=${space.path}(;|$)`, "i"));
      assert.ok((await visitor.state(space, cookieOf(found))).screens.some((screen) => screen.name === "End"));
    }
    const { code } = JSON.parse((await visitor.link(one, "Hand")).text);
    assert.equal((await enter(code)).status, 200);
    // The one it replaces stops at once.
    await visitor.link(one, "Hand");
    for (const wrong of [code, "AAAA-AAAA", "", null, 5, { a: 1 }, "%", `${one.code}x`]) {
      const refused = await enter(wrong);
      assert.equal(refused.status, 401, JSON.stringify(wrong));
      assert.ok(!refused.headers["set-cookie"]);
    }
    let last;
    for (let left = 1000; left && last?.status !== 429; left--) last = await enter("AAAA-AAAA");
    assert.equal(last.status, 429);
    assert.equal((await enter(one.code)).status, 429, "a right guess does not show");
    assert.equal((await visitor.enter(one, one.code)).status, 204, "the link still works");
  }));

test("nothing but hashes of codes and visits is stored", () =>
  dev(async ({ visitor, path }) => {
    const space = await visitor.create("Cup");
    const token = space.cookie.split("=")[1];
    const bytes = ["app.db", "app.db-wal"].map((name) => (existsSync(join(path, name)) ? readFileSync(join(path, name), "latin1") : ""));
    const all = bytes.join("").toLowerCase();
    const code = space.code.toLowerCase();
    for (const kept of [code, code.replace("-", ""), token.toLowerCase()]) assert.ok(!all.includes(kept));
  }));

// What people without a link may send in.
const SEND = `app A
roles Boss
space Cup who anyone as Boss keep 30 days
data Cup { name: public Text signup: Bool = false }
data Entry { team: public Text phone: Text }
data Note { t: public Text }
purpose Contact { reason "Call the team leader back." uses Entry.phone who Boss }
screen Out for Contact who anyone { list Cup { text name } if count(Cup where signup) > 0 { form Entry "Send" } }
screen In for Contact { list Cup { button "Open" { signup = true } } list Entry { text team text phone button "Drop" { remove } } form Note list Note { text t } }`;

const entry = (team, phone = "070-000 00 00") => ({ data: "Entry", values: { team, phone } });
const changed = (path, id) => {
  const db = new DatabaseSync(join(path, "app.db"), { readOnly: true });
  const found = db.prepare("SELECT changed FROM _spaces WHERE id = ?").get(id).changed;
  db.close();
  return found;
};

test("anyone can send in a form from an open screen, and reads nothing back", () =>
  folder(async (at) => {
    writeFileSync(at.file, SEND);
    const app = await start(at.file);
    at.stops.push(app.stop);
    const visitor = client(app);
    at.stops.push(async () => visitor.post.close());
    const space = await visitor.create("Cup");
    const send = async (body, cookie = "") =>
      visitor.post(`${space.path}/create`, { ...body, version: await visitor.version() }, cookie);

    const closed = await send(entry("Early"));
    assert.equal(closed.status, 409, closed.text);
    const before = (await visitor.state(space, space.cookie)).screens.find((s) => s.name === "In");
    const button = before.nodes[0].items[0].nodes[0];
    const version = await visitor.version();
    assert.equal((await visitor.post(`${space.path}/act`, { action: button.action, id: button.id, version }, "")).status, 401);
    assert.equal((await visitor.post(`${space.path}/act`, { action: button.action, id: button.id, version }, space.cookie)).status, 204);

    const form = (await visitor.state(space)).screens[0].nodes.find((n) => n.kind === "form");
    assert.deepEqual(form.open, { reason: "Call the team leader back.", days: 30 });
    const last = changed(at.path, space.id);
    assert.equal((await send(entry("Oak", "070-111 11 11"))).status, 204);
    // A stranger cannot keep a space alive.
    assert.equal(changed(at.path, space.id), last);
    const outside = JSON.stringify(await visitor.state(space));
    assert.ok(!outside.includes("Oak") && !outside.includes("070-111"), outside);
    assert.ok(texts(await visitor.state(space, space.cookie), "In").includes("070-111 11 11"));

    // Only what an open screen asks for, and not without end.
    assert.equal((await send({ data: "Note", values: { t: "x" } })).status, 401);
    assert.equal((await send({ data: "Cup", values: { name: "x" } })).status, 401);
    assert.match((await send(entry("x".repeat(1001)))).text, /too long/);
    assert.equal((await send(entry("x".repeat(1001)), space.cookie)).status, 204, "a link holder is not held to it");

    const db = new DatabaseSync(join(at.spaces, `${space.id}.db`), { timeout: 5000 });
    const add = db.prepare("INSERT INTO data_Entry (team, phone) VALUES ('t', 'p')");
    for (let i = db.prepare("SELECT COUNT(*) AS n FROM data_Entry").get().n; i < 500; i++) add.run();
    db.close();
    assert.equal((await send(entry("One too many"))).status, 429);
  }));

test("what strangers send is limited for each place and for each space", () =>
  folder(async (at) => {
    writeFileSync(at.file, SEND);
    const { port } = await live(at);
    const open = async (name) => {
      const space = await make(port, "203.0.113.5", name);
      const cookie = cookieOf(space);
      const shown = (await ask(port, `/s/${space.id}/events`, "203.0.113.5", undefined, cookie)).state;
      const button = shown.screens.find((s) => s.name === "In").nodes[0].items[0].nodes[0];
      const pressed = await ask(port, `/s/${space.id}/act`, "203.0.113.5", { action: button.action, id: button.id, version: shown.version }, cookie);
      assert.equal(pressed.status, 204, pressed.text);
      return { id: space.id, version: shown.version };
    };
    const one = await open("One");
    const two = await open("Two");
    const send = async (space, ip) =>
      (await ask(port, `/s/${space.id}/create`, ip, { ...entry("t"), version: space.version })).status;

    for (let i = 0; i < 20; i++) assert.equal(await send(one, "198.51.100.1"), 204);
    assert.equal(await send(one, "198.51.100.1"), 429);
    for (let place = 2; place <= 5; place++) {
      for (let i = 0; i < 20; i++) assert.equal(await send(one, `198.51.100.${place}`), 204);
    }
    assert.equal(await send(one, "198.51.100.9"), 429, "a hundred an hour to one space");
    assert.equal(await send(two, "198.51.100.9"), 204);
  }));

const ACCOUNTS = `app A
roles Boss
data Entry { team: public Text phone: Text keep 90 days }
data Note { t: public Text }
purpose Contact { reason "Call the team leader back." uses Entry.phone who Boss }
screen Out for Contact who anyone { form Entry "Send" }
screen In for Contact { list Entry { text team text phone button "Drop" { remove } } form Note list Note { text t } }`;

test("an app with accounts takes forms from open screens too", () =>
  folder(async (at) => {
    writeFileSync(at.file, ACCOUNTS);
    const app = await start(at.file);
    at.stops.push(app.stop);
    const post = sender(app.url);
    at.stops.push(async () => post.close());
    const version = (await state(app.url)).version;
    assert.equal((await post("/create", { ...entry("Oak"), version }, "")).status, 204);
    assert.equal((await post("/create", { data: "Note", values: { t: "x" }, version }, "")).status, 401);
    assert.ok(!JSON.stringify(await state(app.url)).includes("Oak"));
    const db = new DatabaseSync(join(at.path, "app.db"), { readOnly: true });
    assert.equal(db.prepare("SELECT team FROM data_Entry").get().team, "Oak");
    db.close();
  }));

// What a stranger with a space of their own must not be able to do to the server or to the others.
const HEAVY = `app A
roles Boss
space Cup who anyone as Boss keep 30 days
data Cup { name: public Text check name != "no" "Not that name." }
data Note { n: public Int t: public Text }
screen Out who anyone { list Cup { text name text "{sum(Note.n)}" } }
screen In who Boss { form Note list Note { text n text t button "Remove" { remove } } }
screen All who Boss { list Cup { text name button "Pair" { change Note as a { change Note as b where b.n >= 0 { t = "{a.n}" } } } } }`;

const heavy = (work) =>
  folder(async (at) => {
    writeFileSync(at.file, HEAVY);
    await work(at);
  });

// Puts records straight into a space, faster than forms would.
function fill(at, id, count, n = 1, text = "x") {
  const db = new DatabaseSync(join(at.spaces, `${id}.db`), { timeout: 5000 });
  const add = db.prepare("INSERT INTO data_Note (n, t) VALUES (?, ?)");
  db.exec("BEGIN");
  for (let i = 0; i < count; i++) add.run(n, text);
  db.exec("COMMIT");
  db.close();
}

async function started(at) {
  const app = await start(at.file);
  at.stops.push(app.stop);
  const visitor = client(app);
  at.stops.push(async () => visitor.post.close());
  const space = await visitor.create("Cup");
  const note = async (t = "x") =>
    visitor.post(`${space.path}/create`, { data: "Note", values: { n: "1", t }, version: await visitor.version() }, space.cookie);
  const press = async (screen, label) => {
    const shown = await visitor.state(space, space.cookie);
    const button = shown.screens.find((s) => s.name === screen).nodes[0].items[0].nodes.find((n) => n.value === label);
    return visitor.post(`${space.path}/act`, { action: button.action, id: button.id, version: shown.version }, space.cookie);
  };
  return { app, visitor, space, note, press };
}

test("a sum too large to hold is shown as such, and the app still starts", () =>
  heavy(async (at) => {
    const running = await live(at);
    const space = await make(running.port, "203.0.113.5", "Cup");
    await running.stop();
    // Past the largest whole number that SQLite holds.
    fill(at, space.id, 1100, 9007199254740991);
    const { port } = await live(at);
    const shown = (await ask(port, `/s/${space.id}/events`, "203.0.113.5")).state;
    assert.deepEqual(shown.errors, []);
    assert.ok(texts(shown, "Out").includes("Too large"), texts(shown, "Out"));
  }));

test("a space holds only so much, and a button only works so long", () =>
  heavy(async (at) => {
    const { visitor, space, note, press } = await started(at);
    fill(at, space.id, 1999);
    assert.equal((await note()).status, 204);
    assert.match((await note()).text, /cannot hold more/);
    const before = Date.now();
    const pressed = await press("All", "Pair");
    assert.match(pressed.text, /takes too long/);
    assert.ok(Date.now() - before < 8000, `${Date.now() - before} ms`);
    // Nothing of the half done work is kept.
    const db = new DatabaseSync(join(at.spaces, `${space.id}.db`), { readOnly: true });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM data_Note WHERE t != 'x'").get().n, 0);
    db.close();
    assert.equal((await visitor.state(space, space.cookie)).errors.length, 0);
  }));

// A page that asks and then does not read.
const unread = (url, cookie) =>
  new Promise((resolve, reject) => {
    const sent = http.request(url, { headers: { cookie } }, (response) => resolve({ response, close: () => sent.destroy() }));
    sent.on("error", reject);
    sent.end();
  });

test("a page that does not read is not sent everything on the way, only the newest", () =>
  heavy(async (at) => {
    const { app, space, note } = await started(at);
    fill(at, space.id, 100, 1, "y".repeat(9000));
    const slow = await unread(`${app.url}${space.path}/events`, space.cookie);
    at.stops.push(async () => slow.close());
    for (let i = 0; i < 12; i++) assert.equal((await note(`change ${i}`)).status, 204);
    let text = "";
    slow.response.setEncoding("utf8");
    slow.response.on("data", (chunk) => (text += chunk));
    const newest = () => text.split("\n\n").findLast((part) => part.startsWith("data: "));
    for (let i = 0; i < 200 && !newest()?.includes('"112"'); i++) await new Promise((done) => setTimeout(done, 25));
    const sent = text.split("\n\n").filter((part) => part.startsWith("data: ")).length;
    assert.ok(sent < 12, `${sent} messages were kept for it`);
    assert.ok(newest().includes('"112"'), "the sum after the last change");
  }));

// A page that reads what it is sent. `ended` tells that the server has closed it.
async function opened(at, url, headers = {}) {
  const page = await new Promise((resolve, reject) => {
    const sent = http.request(url, { headers, agent: false }, (response) => {
      const page = { status: response.statusCode, text: "", ended: false, close: () => sent.destroy() };
      response.setEncoding("utf8");
      response.on("data", (chunk) => (page.text += chunk));
      response.on("end", () => (page.ended = true));
      response.on("error", () => (page.ended = true));
      resolve(page);
    });
    sent.on("error", reject);
    sent.end();
  });
  at.stops.push(async () => page.close());
  return page;
}

async function until(check) {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((done) => setTimeout(done, 25));
  assert.ok(check(), "it never happened");
}

// Told to come back later, with what there is now.
async function sentAway(page) {
  await until(() => page.ended);
  assert.match(page.text, /^retry: 30000\nevent: later\n/);
  assert.match(page.text, /data: \{.*"screens":\[\{/);
}

test("each role and those without a link have their own share of a space's open pages", () =>
  dev(async (at) => {
    const { app, visitor } = at;
    const space = await visitor.create("Cup");
    const open = (cookie) => opened(at, `${app.url}${space.path}/events`, { cookie });
    const hand = JSON.parse((await visitor.link(space, "Hand")).text).code;
    for (let i = 0; i < 5; i++) {
      const cookie = cookieOf(await visitor.enter(space, hand));
      for (let j = 0; j < 20; j++) await open(cookie);
    }
    await sentAway(await open(cookieOf(await visitor.enter(space, hand))));
    // The one who owns the space is not kept out by those with another link.
    const owner = await open(space.cookie);
    await until(() => owner.text.includes('"screens"'));
    assert.ok(!owner.ended && owner.text.startsWith("retry: 500\n"));

    const first = await open("");
    for (let i = 1; i < 300; i++) await open("");
    await sentAway(await open(""));
    // Nobody holds more than the newcomer would, so nobody is thrown out.
    assert.ok(!first.ended);
  }));

test("whoever holds many pages of a space gives way to someone who holds none", () =>
  folder(async (at) => {
    const { port } = await live(at);
    const space = await make(port, "203.0.113.5", "Cup");
    const open = (ip) => {
      const headers = { host: "app.example.test", "x-forwarded-proto": "https", "cf-connecting-ip": ip };
      return opened(at, `http://127.0.0.1:${port}/s/${space.id}/events`, headers);
    };
    const first = await open("198.51.100.1");
    for (let i = 1; i < 300; i++) await open("198.51.100.1");
    const other = await open("198.51.100.2");
    await until(() => first.ended && other.text.includes('"screens"'));
    assert.ok(!other.ended && other.text.startsWith("retry: 500\n"));
    await sentAway(await open("198.51.100.1"));
  }));

test("one connection holds one stream", () =>
  dev(async ({ app, visitor }) => {
    const space = await visitor.create("Cup");
    const { port } = new URL(app.url);
    const socket = connect(Number(port), "127.0.0.1");
    socket.on("error", () => {});
    const one = `GET ${space.path}/events HTTP/1.1\r\nhost: localhost:${port}\r\n\r\n`;
    const closed = new Promise((done) => socket.on("close", done));
    socket.resume();
    socket.write(one.repeat(50));
    await closed;
  }));

test("new code that would cost a role its links is refused, and a full space takes new code", () =>
  heavy(async (at) => {
    const { app, visitor, space, press } = await started(at);
    const settled = async (check) => {
      let shown;
      for (let i = 0; i < 200; i++) {
        shown = await visitor.state(space, space.cookie);
        if (check(shown)) return shown;
        await new Promise((done) => setTimeout(done, 25));
      }
      assert.fail(`${JSON.stringify(shown.errors)} ${app.output()}`);
    };
    writeFileSync(at.file, HEAVY.replaceAll("Boss", "Chief"));
    await settled((shown) => shown.errors.some((error) => error.message.includes("Codes have the role Boss")));
    writeFileSync(at.file, HEAVY);
    await settled((shown) => !shown.errors.length);

    // More than the limit, so the space cannot grow, but it can still be brought up to date.
    fill(at, space.id, 1900, 1, "z".repeat(6000));
    writeFileSync(at.file, HEAVY.replace("data Note", "data Extra { t: public Text }\ndata Note").replace("form Note", "form Extra list Extra { text t } form Note"));
    await settled((shown) => !shown.errors.length && shown.screens.find((s) => s.name === "In").nodes.some((n) => n.data === "Extra"));
    assert.equal((await press("All", "Pair")).status, 400);
    const shown = await visitor.state(space, space.cookie);
    const list = shown.screens.find((s) => s.name === "In").nodes.find((n) => n.kind === "list" && n.items.length);
    const remove = list.items[0].nodes.find((n) => n.value === "Remove");
    const removed = await visitor.post(`${space.path}/act`, { action: remove.action, id: remove.id, version: shown.version }, space.cookie);
    assert.equal(removed.status, 204, removed.text);
  }));

test("attempts at links are limited for each place, and a refused form does not use up the next", () =>
  heavy(async (at) => {
    const { port } = await live(at);
    for (let i = 0; i < 12; i++) assert.equal((await make(port, "203.0.113.5", "no")).status, 400);
    const space = await make(port, "203.0.113.5", "Cup");
    assert.equal(space.status, 200, space.text);
    const guess = async (ip) => (await ask(port, `/s/${space.id}/enter`, ip, { code: "guess" })).status;
    for (let i = 0; i < 100; i++) assert.equal(await guess("198.51.100.1"), 401);
    assert.equal(await guess("198.51.100.1"), 429);
    // A right code is refused there too, or guessing could go on. Other places are not affected.
    assert.equal((await ask(port, `/s/${space.id}/enter`, "198.51.100.1", { code: space.code })).status, 429);
    assert.equal((await ask(port, `/s/${space.id}/enter`, "198.51.100.2", { code: space.code })).status, 204);
  }));

test("no more than so many are signed in with one code", () =>
  folder(async (at) => {
    const main = new DatabaseSync(join(at.path, "main.db"));
    openAccounts(main);
    const spaces = openSpaces(main, join(at.path, "main.db"), openSecret(main, join(at.path, "main.db")));
    assert.equal(spaces.roleOf("aaaaaaaa", spaces.code("aaaaaaaa", "Boss").toLowerCase().replace("-", " ")), "Boss");
    const first = spaces.enter("aaaaaaaa", "Boss");
    for (let i = 0; i < MAX_VISITS; i++) spaces.enter("aaaaaaaa", "Boss");
    assert.equal(main.prepare("SELECT COUNT(*) AS n FROM _visits").get().n, MAX_VISITS);
    assert.equal(spaces.who("aaaaaaaa", first), null, "the one that has been in longest gives way");
    main.close();
  }));

test("a damaged space does not stop the copy of the others", () =>
  folder(async (at) => {
    const running = await live(at);
    const good = await make(running.port, "203.0.113.5", "Good");
    const bad = await make(running.port, "203.0.113.5", "Bad");
    await running.stop();
    writeFileSync(join(at.spaces, `${bad.id}.db`), "not a database ".repeat(1000));
    const made = skimra("backup", at.file, join(at.path, "copies"));
    assert.ok(made.ok && made.text.includes(bad.id), made.text);
    const copies = readdirSync(join(at.path, "copies"));
    assert.equal(copies.length, 1);
    assert.ok(!copies[0].endsWith(".half"));
    assert.deepEqual(readdirSync(join(at.path, "copies", copies[0])).sort(), ["app.db", `${good.id}.db`].sort());

    // Restoring keeps what could not be copied where it is, under another name.
    const restored = skimra("restore", at.file, join(at.path, "copies", copies[0]));
    assert.ok(restored.ok && restored.text.includes("work again"), restored.text);
    const kept = readdirSync(at.path).find((name) => name.startsWith("app.spaces-"));
    assert.ok(kept && readdirSync(join(at.path, kept)).includes(`${bad.id}.db`), kept);
  }));

test("with a certificate, each IPv4 address counts for itself", () =>
  folder(async (at) => {
    const [cert, key] = [join(at.path, "cert.pem"), join(at.path, "key.pem")];
    const made = spawnSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=localhost"], { encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr ?? "openssl is needed for this test");
    const port = 20000 + Math.floor(Math.random() * 20000);
    const url = `https://localhost:${port}`;
    const child = spawn(binary, ["run", at.file, "--port", String(port), "--address", url, "--cert", cert, "--key", key]);
    const closed = new Promise((done) => child.once("close", done));
    at.stops.push(() => (child.kill(), closed));
    let output = "";
    await new Promise((resolve, reject) => {
      const read = (chunk) => (output += chunk).includes("running at") && resolve();
      child.stdout.on("data", read);
      child.stderr.on("data", read);
      child.once("close", () => reject(new Error(output)));
    });
    const send = (from, path, body) =>
      new Promise((resolve, reject) => {
        const headers = { host: `localhost:${port}`, origin: url };
        const options = { host: "127.0.0.1", port, path, method: body ? "POST" : "GET", localAddress: from, headers, rejectUnauthorized: false, agent: false, servername: "localhost" };
        const sent = https.request(options, (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => {
            text += chunk;
            const found = path.endsWith("/events") && text.match(/data: (.*"name":"A".*)\n\n/);
            if (!found) return;
            resolve({ state: JSON.parse(found[1]) });
            sent.destroy();
          });
          response.on("end", () => resolve({ status: response.statusCode, text }));
        });
        sent.on("error", reject);
        sent.end(body && JSON.stringify(body));
      });
    const { version } = (await send("127.0.0.1", "/events")).state;
    const create = async (from) => (await send(from, "/new", { values: { name: "Cup" }, version })).status;
    for (let i = 0; i < 10; i++) assert.equal(await create("127.0.0.1"), 200);
    assert.equal(await create("127.0.0.1"), 429);
    assert.equal(await create("127.0.0.2"), 200);
  }));

test("an app where nothing has been started yet can be copied", () =>
  folder(async (at) => {
    const running = await live(at);
    await running.stop();
    const made = skimra("backup", at.file, join(at.path, "copies"));
    assert.ok(made.ok, made.text);
  }));

test("strangers accept the terms before anything they send is kept", () =>
  folder(async (at) => {
    writeFileSync(at.file, TERMS);
    const app = await start(at.file);
    at.stops.push(app.stop);
    const visitor = client(app);
    at.stops.push(async () => visitor.post.close());
    const version = await visitor.version();
    assert.deepEqual((await state(app.url)).terms, { title: "Terms", body: ["Be kind.", "help@example.org"] });

    const create = (accept) => visitor.post("/new", { values: { name: "Cup" }, accept, version }, "");
    for (const accept of [undefined, false, "true", 1]) {
      const refused = await create(accept);
      assert.equal(refused.status, 400, `${accept}`);
      assert.match(refused.text, /Accept the terms first/);
    }
    assert.ok(!existsSync(at.spaces) || !readdirSync(at.spaces).length, "nothing was made");
    const made = await create(true);
    assert.equal(made.status, 200, made.text);
    const space = { path: `/s/${JSON.parse(made.text).id}`, cookie: cookieOf(made) };

    const send = (accept, cookie) => visitor.post(`${space.path}/create`, { data: "Note", values: { t: "hi" }, accept, version }, cookie);
    assert.equal((await send(undefined, "")).status, 400);
    assert.equal((await send(true, "")).status, 204);
    // Whoever has a link is not a stranger.
    assert.equal((await send(undefined, space.cookie)).status, 204);
    assert.equal((await visitor.state(space)).terms.title, "Terms");
  }));

test("an app with users asks a stranger to accept the terms too", () =>
  folder(async (at) => {
    writeFileSync(
      at.file,
      `app B
roles Boss
terms "Terms" { "Be kind." }
data Note { t: public Text }
screen Out who anyone { form Note list Note { text t } }
screen In who Boss { list Note { text t } }`,
    );
    const app = await start(at.file);
    at.stops.push(app.stop);
    const post = sender(app.url);
    at.stops.push(async () => post.close());
    const { version } = await state(app.url);
    const send = (accept) => post("/create", { data: "Note", values: { t: "hi" }, accept, version }, "");
    assert.equal((await send(false)).status, 400);
    assert.equal((await send(true)).status, 204);
  }));

// What many records can ask of the server. Choices of referee under every match.
const MATCHES = `app A
roles Boss
space Cup who anyone as Boss keep 30 days
data Cup { name: public Text }
data Person { name: Text }
data Match { n: public Int referee: optional Person }
data Note { t: public Text }
purpose Staff { reason "Choose who referees" uses Person.name, Match.referee who Boss }
screen Out who anyone { list Cup { text name } list Note { text t } }
screen In for Staff { form Person form Match list Match { text "Match {n}" if referee != none { text referee.name } button "Referee" asks referee } list Note { text t } form Note }`;

test("choices are sent once, a large screen is cut short, and another space does not wait", () =>
  folder(async (at) => {
    writeFileSync(at.file, MATCHES);
    const app = await start(at.file);
    at.stops.push(app.stop);
    const visitor = client(app);
    at.stops.push(async () => visitor.post.close());
    const big = await visitor.create("Big");
    const small = await visitor.create("Small");
    const db = new DatabaseSync(join(at.spaces, `${big.id}.db`), { timeout: 5000 });
    db.exec("BEGIN");
    const person = db.prepare("INSERT INTO data_Person (name) VALUES (?)");
    const match = db.prepare("INSERT INTO data_Match (n) VALUES (?)");
    const note = db.prepare("INSERT INTO data_Note (t) VALUES (?)");
    for (let i = 0; i < 1000; i++) person.run(`${i} `.padEnd(5000, "x"));
    for (let i = 0; i < 1000; i++) match.run(i);
    for (let i = 0; i < 1000; i++) note.run(`${i} `.padEnd(9000, "y"));
    db.exec("COMMIT");
    db.close();

    const response = await opened(at, `${app.url}${big.path}/events?show=5000`, { cookie: big.cookie });
    await until(() => /data: .*\n\n/.test(response.text));
    const json = response.text.match(/data: (.*)\n\n/)[1];
    assert.ok(json.length < 4_000_000, `${json.length} characters`);
    const shown = JSON.parse(json);
    const lists = shown.screens.find((s) => s.name === "In").nodes.filter((n) => n.kind === "list");
    assert.ok(lists[0].items.length >= 20 && lists[0].items.length <= 1000);
    assert.equal(lists[1].full, lists[1].items.length);
    assert.ok(lists[1].items.length >= 20 && lists[1].items.length < 200, `${lists[1].items.length} notes`);
    const asks = lists[0].items.map((item) => item.nodes.find((n) => n.kind === "ask").fields[0].choices);
    assert.equal(new Set(asks).size, 1, "every button points at the same list");
    assert.equal(shown.lists[asks[0]].length, 1000);
    assert.ok(shown.lists[asks[0]].every((choice) => choice.label.length <= 200));

    // Many pages of the large space, each its own view, and then something is saved there.
    for (let i = 0; i < 40; i++) {
      await opened(at, `${app.url}${big.path}/events?show=${[100, 300, 1000, 5000][i % 4]}`, { cookie: big.cookie });
    }
    const version = await visitor.version();
    const saved = await visitor.post(`${big.path}/create`, { data: "Note", values: { t: "new" }, version }, big.cookie);
    assert.equal(saved.status, 204, saved.text);
    const before = Date.now();
    await visitor.state(small, small.cookie);
    assert.ok(Date.now() - before < 3000, `${Date.now() - before} ms`);
  }));

test("a damaged space does not keep the app from starting", () =>
  folder(async (at) => {
    const running = await live(at);
    const good = await make(running.port, "203.0.113.5", "Good");
    const bad = await make(running.port, "203.0.113.5", "Bad");
    await running.stop();
    writeFileSync(join(at.spaces, `${bad.id}.db`), "not a database ".repeat(1000));
    const { port } = await live(at);
    assert.equal((await ask(port, `/s/${good.id}/events`, "203.0.113.5")).status, 200);
  }));

test("starting again and again does not make a copy each time, and the first copy can be put back", () =>
  folder(async (at) => {
    let running = await live(at);
    const space = await make(running.port, "203.0.113.5", "Cup");
    for (let i = 0; i < 3; i++) {
      await running.stop();
      running = await live(at);
    }
    await running.stop();
    const copies = readdirSync(join(at.path, "backups"));
    assert.equal(copies.length, 1, copies.join());
    // Made before there was any space, and still of the right kind.
    const restored = skimra("restore", at.file, join(at.path, "backups", copies[0]));
    assert.ok(restored.ok, restored.text);
    assert.ok(space.id);
  }));

test("forms that a rule refuses are counted too", () =>
  folder(async (at) => {
    writeFileSync(
      at.file,
      `app A
roles Boss
space Cup who anyone as Boss keep 30 days
data Cup { name: public Text }
data Note { t: public Text unique t "Already there" }
screen Out who anyone { form Note list Cup { text name } list Note { text t } }
screen In who Boss { list Note { text t } }`,
    );
    const { port } = await live(at);
    const space = await make(port, "203.0.113.5", "Cup");
    const version = (await ask(port, "/events", "203.0.113.5")).state.version;
    const send = async () => (await ask(port, `/s/${space.id}/create`, "198.51.100.3", { data: "Note", values: { t: "x" }, version })).status;
    assert.equal(await send(), 204);
    for (let i = 1; i < 100; i++) assert.equal(await send(), 400);
    assert.equal(await send(), 429);
  }));

test("the history of steps in a space says the role, and never who else", () =>
  folder(async (at) => {
    const app = `app A
roles Boss "The boss", Hand
space Cup who anyone as Boss keep 30 days
data Cup { name: public Text }
data Note { t: Text state: Choice("Open", "Closed") = "Open" steps { "Open" to "Closed" } places 1 where state == "Open" }
purpose Work { reason "Keep notes together" uses Note.t, Note.state.person who Boss, Hand }
screen Out who anyone { list Cup { text name } text count(Note where placed) }
screen In for Work { form Note list Note { text t text waiting history state with person if state == "Open" { button "Close" { state = "Closed" } } } }`;
    writeFileSync(at.file, app);
    const running = await start(at.file);
    at.stops.push(running.stop);
    const visitor = client(running);
    at.stops.push(async () => visitor.post.close());
    const cup = await visitor.create("Cup");
    for (const text of ["one", "two"]) assert.equal((await visitor.add(cup, text)).status, 204);
    const rows = async () => (await visitor.state(cup, cup.cookie)).screens.find((s) => s.name === "In").nodes[1].items;
    const [second, first] = await rows();
    assert.deepEqual([first.nodes[1].value, second.nodes[1].value], ["0", "1"]);
    const { action, id } = first.nodes.find((n) => n.kind === "button");
    const answer = await visitor.post(`${cup.path}/act`, { action, id, version: await visitor.version() }, cup.cookie);
    assert.equal(answer.status, 204, answer.text);
    const [next, closed] = await rows();
    assert.equal(next.nodes[1].value, "0", "The next has moved up");
    assert.deepEqual(closed.nodes[2].steps.map((s) => [s.value, s.who]), [["Open to Closed", "The boss"]]);
    const seen = JSON.stringify(await visitor.state(cup));
    assert.ok(seen.includes('"value":"1"') && !seen.includes("Closed"));
  }));
