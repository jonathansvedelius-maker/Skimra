// Running an app for others: address, HTTPS, login limits, backups. node --test tests/run.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { binary } from "./server.mjs";

const ADDRESS = "https://app.example.test";
const PASSWORD = "correct horse battery";
const APP = `app A
roles Boss
data N { t: public Text }
screen Out who anyone { list N { text t } }
screen In who Boss { form N list N { text t button "Remove" { remove } } }`;

const skimra = (...words) => {
  const { status, stdout, stderr } = spawnSync(binary, words, { encoding: "utf8" });
  return { ok: status === 0, text: stdout + stderr };
};

async function place(work) {
  const folder = mkdtempSync(join(tmpdir(), "skimra-run-"));
  const file = join(folder, "app.skim");
  writeFileSync(file, APP);
  const running = [];
  const at = {
    folder,
    file,
    backups: () => readdirSync(join(folder, "backups")).sort(),
    async start(...words) {
      const child = spawn(binary, ["run", file, "--port", "0", ...words]);
      let output = "";
      const closed = new Promise((done) => child.once("close", done));
      const stop = () => (child.kill(), closed);
      running.push(stop);
      await new Promise((resolve, reject) => {
        const read = (chunk) => (output += chunk).includes("running at") && resolve();
        child.stdout.on("data", read);
        child.stderr.on("data", read);
        child.once("close", () => reject(new Error(output)));
      });
      return { stop, output: () => output };
    },
  };
  try {
    await work(at);
  } finally {
    for (const stop of running) await stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

// `body` makes it a POST. Streams answer with their first messages, until `enough`.
const ask = (url, headers, body, enough) =>
  new Promise((resolve, reject) => {
    const client = url.startsWith("https") ? https : http;
    const options = { method: body ? "POST" : "GET", headers, rejectUnauthorized: false, agent: false };
    const sent = client.request(url, options, (response) => {
      let text = "";
      const done = () => resolve({ status: response.statusCode, headers: response.headers, text });
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        text += chunk;
        if (enough?.(text)) {
          done();
          sent.destroy();
        }
      });
      response.on("end", done);
      response.on("error", () => {});
    });
    sent.setTimeout(10_000, () => sent.destroy(new Error(`No answer from ${url}`)));
    sent.on("error", reject);
    sent.end(body && JSON.stringify(body));
  });

// Someone who reaches the app through Cloudflare.
const visitor = (port, ip, cookie = "") => {
  const headers = { host: "app.example.test", origin: ADDRESS, "x-forwarded-proto": "https", "cf-connecting-ip": ip, cookie };
  return {
    get: (path, more) => ask(`http://127.0.0.1:${port}${path}`, { ...headers, ...more }),
    post: (path, body, more) => ask(`http://127.0.0.1:${port}${path}`, { ...headers, ...more }, body),
    events: (enough) => ask(`http://127.0.0.1:${port}/events`, headers, undefined, enough),
  };
};
const ready = (text) => /"name":"A".*\n\n/.test(text);
const stateIn = (text) => JSON.parse(text.trim().split("data: ").at(-1).split("\n")[0]);
const cookieOf = (answer) => answer.headers["set-cookie"][0].split(";")[0];
const codeIn = (text) => text.match(/#setup=(\S+)/)[1];

test("run serves a build and only keeps files with a fingerprint", () =>
  place(async ({ folder, file, start }) => {
    writeFileSync(join(folder, "index.html"), "Welcome");
    writeFileSync(join(folder, "main-ABCD1234.js"), "ready()");
    writeFileSync(join(folder, "main.js"), "ready()");
    const { output } = await start("--address", ADDRESS, "--cloudflare", "--site", folder, "--tokens");
    const anna = visitor(output().match(/localhost:(\d+)/)[1], "203.0.113.5");
    assert.equal((await anna.get("/trips")).headers["cache-control"], "no-store");
    assert.equal((await anna.get("/main.js")).headers["cache-control"], "no-cache");
    assert.equal((await anna.get("/main-ABCD1234.js")).headers["cache-control"], "max-age=31536000, immutable");
    const added = skimra("user", file, "add", "anna", "Boss");
    assert.ok(added.text.includes(ADDRESS + "/skimra/#setup="));
    const code = codeIn(added.text);
    assert.equal((await anna.post("/setup", { code, password: PASSWORD })).status, 204);
    const signed = await anna.post("/login", { name: "anna", password: PASSWORD, token: true });
    assert.equal(signed.status, 200);
    assert.ok(JSON.parse(signed.text).token);
    assert.equal(signed.headers["set-cookie"], undefined);
  }));

test("run announces the groups that may sign in and refuses local passwords", () =>
  place(async ({ folder, start }) => {
    const file = join(folder, "login.json");
    writeFileSync(join(folder, "login.secret"), "test-only");
    writeFileSync(file, JSON.stringify({
      issuer: "https://issuer.example.test", label: "School", secretFile: "login.secret",
      client: "test", passwords: false, groups: { office: "Boss" },
    }));
    const { output } = await start("--address", ADDRESS, "--cloudflare", "--login", file);
    const anna = visitor(output().match(/localhost:(\d+)/)[1], "203.0.113.5");
    const outside = stateIn((await anna.events(ready)).text);
    assert.equal(outside.openid.label, "School");
    assert.match(output(), /Group office can log in as Boss/);
    assert.equal((await anna.post("/login", {})).status, 403);
    assert.equal((await anna.post("/openid", {}, { origin: "https://other.example" })).status, 403);
  }));

test("an app behind Cloudflare only answers to its own address", () =>
  place(async ({ file, start, backups }) => {
    const { output } = await start("--address", ADDRESS, "--cloudflare");
    const port = output().match(/http:\/\/localhost:(\d+)/)[1];
    const anna = visitor(port, "203.0.113.5");
    const page = await anna.get("/");
    assert.equal(page.status, 200);
    assert.match(page.headers["strict-transport-security"], /max-age=\d{8}/);
    for (const host of [`localhost:${port}`, `127.0.0.1:${port}`, "evil.example"]) assert.equal((await anna.get("/", { host })).status, 403, host);
    const plain = await anna.get("/", { "x-forwarded-proto": "http" });
    assert.deepEqual([plain.status, plain.headers.location], [308, ADDRESS]);
    assert.equal((await anna.post("/login", { name: "x", password: "y" }, { "x-forwarded-proto": "http" })).status, 403);
    for (const origin of ["https://evil.example", "http://app.example.test", ""]) assert.equal((await anna.post("/login", {}, { origin })).status, 403, origin);

    const outside = stateIn((await anna.events(ready)).text);
    assert.deepEqual([outside.login, outside.empty, outside.screens.map((s) => s.name)], [true, false, ["Out"]]);

    const added = skimra("user", file, "add", "anna", "Boss");
    assert.ok(added.text.includes(`${ADDRESS}/#setup=`), added.text);
    const setup = await anna.post("/setup", { code: codeIn(added.text), password: PASSWORD });
    assert.match(setup.headers["set-cookie"][0], /^__Host-skimra=\S+; HttpOnly; SameSite=Strict; Path=\/; Secure$/);

    // A stranger who guesses is stopped, but does not lock Anna out.
    const stranger = visitor(port, "2001:db8:1:2::9");
    for (let i = 0; i < 5; i++) assert.equal((await stranger.post("/login", { name: "anna", password: "wrong" })).status, 401);
    assert.equal((await stranger.post("/login", { name: "anna", password: PASSWORD })).status, 429);
    assert.equal((await visitor(port, "2001:db8:1:2:ffff::1").post("/login", { name: "anna", password: PASSWORD })).status, 429);
    // The same network, written in another way.
    for (const ip of ["2001:0DB8:0001:0002::1", "2001:db8:1:2:3:4:5:6"]) assert.equal((await visitor(port, ip).post("/login", { name: "anna", password: PASSWORD })).status, 429, ip);
    // Without knowing where somebody is, no limit for a place could hold.
    for (const ip of ["", "unknown", "203.0.113.5, 198.51.100.7"]) assert.equal((await visitor(port, ip).post("/login", { name: "anna", password: PASSWORD })).status, 403, ip);
    const login = await anna.post("/login", { name: "anna", password: PASSWORD });
    assert.equal(login.status, 204);
    // An IPv4 address that is written as an IPv6 one is still one place, and not the same as every other.
    const mapped = visitor(port, "::ffff:198.51.100.7");
    for (let i = 0; i < 5; i++) assert.equal((await mapped.post("/login", { name: "anna", password: "wrong" })).status, 401);
    for (const ip of ["198.51.100.7", "::ffff:c633:6407"]) assert.equal((await visitor(port, ip).post("/login", { name: "anna", password: PASSWORD })).status, 429, ip);
    assert.equal((await visitor(port, "::ffff:c633:6408").post("/login", { name: "anna", password: PASSWORD })).status, 204);

    // What Anna saves reaches the visitor's open page.
    const inside = visitor(port, "203.0.113.5", cookieOf(login));
    let saved;
    const seen = await stranger.events((text) => {
      if (ready(text) && !saved) saved = inside.post("/create", { data: "N", values: { t: "Hello" }, version: stateIn(text).version });
      return text.includes("Hello") && text.endsWith("\n\n");
    });
    assert.equal((await saved).status, 204);
    assert.ok(seen.text.includes("Hello"));

    assert.equal(backups().length, 1);
  }));

test("an app with its own certificate answers over HTTPS", () =>
  place(async ({ folder, file, start }) => {
    const [cert, key] = [join(folder, "cert.pem"), join(folder, "key.pem")];
    const made = spawnSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=localhost"], { encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr ?? "openssl is needed for this test");
    const port = 20000 + Math.floor(Math.random() * 20000);
    const url = `https://localhost:${port}`;
    await start("--port", String(port), "--address", url, "--cert", cert, "--key", key);
    assert.equal((await ask(url, {})).status, 200);
    assert.equal((await ask(url, { host: "other" })).status, 403);
    await assert.rejects(ask(`http://localhost:${port}/`, {}));
    const code = codeIn(skimra("user", file, "add", "bo", "Boss").text);
    const cookie = cookieOf(await ask(`${url}/setup`, { origin: url }, { code, password: PASSWORD }));
    const { version, screens } = stateIn((await ask(`${url}/events`, { cookie }, undefined, ready)).text);
    assert.equal(screens.length, 2);
    assert.equal((await ask(`${url}/create`, { origin: url, cookie }, { data: "N", values: { t: "x" }, version })).status, 204);
  }));

test("unsafe ways to run are refused", () =>
  place(async ({ folder, file }) => {
    for (const address of ["http://app.example.test", "https://", "https://a.test/path", "https://a.test@b.test", "a.test"]) {
      assert.ok(!skimra("run", file, "--address", address).ok, address);
    }
    assert.match(skimra("run", file).text, /--address/);
    assert.match(skimra("run", file, "--address", ADDRESS, "--cert", "x").text, /both/);
    const open = join(folder, "open.skim");
    writeFileSync(open, `app B screen S { text "x" }`);
    assert.match(skimra("run", open, "--address", ADDRESS).text, /no roles/);
    writeFileSync(open, "app");
    assert.match(skimra("run", open, "--address", ADDRESS).text, /E010/);
  }));

test("a copy brings everything back, and never keeps anyone logged in", () =>
  place(async ({ folder, file, start, backups }) => {
    const path = join(folder, "app.db");
    const read = (sql, from = path) => {
      const db = new DatabaseSync(from, { readOnly: true });
      const rows = db.prepare(sql).all().map((row) => ({ ...row }));
      db.close();
      return rows;
    };
    assert.match(skimra("backup", file).text, /no database yet/);
    const first = await start("--address", ADDRESS, "--cloudflare");
    const port = first.output().match(/http:\/\/localhost:(\d+)/)[1];
    const setup = await visitor(port, "203.0.113.5").post("/setup", { code: codeIn(skimra("user", file, "add", "anna", "Boss").text), password: PASSWORD });
    const anna = visitor(port, "203.0.113.5", cookieOf(setup));
    const add = async (t) => {
      const { version } = stateIn((await anna.events(ready)).text);
      assert.equal((await anna.post("/create", { data: "N", values: { t }, version })).status, 204);
    };
    for (let i = 0; i < 20; i++) await add(`Å ${i}`);
    const before = read("SELECT * FROM data_N ORDER BY _id");
    assert.equal(before.length, 20);

    const made = skimra("backup", file, join(folder, "safe"));
    assert.ok(made.ok, made.text);
    const copy = made.text.match(/Saved (.+\.db)/)[1];
    assert.deepEqual([read("SELECT * FROM _sessions", copy), read("SELECT * FROM _codes", copy)], [[], []]);
    assert.equal(read("SELECT * FROM _sessions").length, 1);

    await add("Later");
    const busy = skimra("restore", file, copy);
    assert.ok(!busy.ok && busy.text.includes("Stop it first"), busy.text);
    await first.stop();

    const broken = join(folder, "broken.db");
    writeFileSync(broken, readFileSync(copy).subarray(0, 5000));
    for (const wrong of [broken, file, join(folder, "missing.db"), path]) assert.ok(!skimra("restore", file, wrong).ok, wrong);
    assert.equal(read("SELECT * FROM data_N").length, 21);

    const unsaid = join(folder, "unsaid.db");
    copyFileSync(copy, unsaid);
    const changed = new DatabaseSync(unsaid);
    changed.exec("DELETE FROM _settings WHERE name = 'key'");
    changed.close();
    const refused = skimra("restore", file, unsaid);
    assert.ok(!refused.ok && refused.text.includes("another key"), refused.text);
    const restored = skimra("restore", file, copy);
    assert.ok(restored.ok, restored.text);
    assert.deepEqual(read("SELECT * FROM data_N ORDER BY _id"), before);
    const kept = backups().find((name) => name.includes("before-restore"));
    assert.equal(read("SELECT * FROM data_N", join(folder, "backups", kept)).length, 21);

    // Old daily copies go, everything else in the folder stays.
    const names = ["app-2020-01-01T000000.db", "app-2020-01-01T000000-before-restore.db", "other-2020-01-01T000000.db", "notes.txt"];
    for (const name of names) writeFileSync(join(folder, "backups", name), "");
    const second = await start("--address", ADDRESS, "--cloudflare");
    const now = second.output().match(/http:\/\/localhost:(\d+)/)[1];
    assert.deepEqual(names.filter((name) => !backups().includes(name)), names.slice(0, 1));
    assert.equal(stateIn((await visitor(now, "203.0.113.5", cookieOf(setup)).events(ready)).text).user, null);
    assert.equal((await visitor(now, "203.0.113.5").post("/login", { name: "anna", password: PASSWORD })).status, 204);
  }));

test("a version that lets somebody do more does not start until a person has approved it", () =>
  place(async ({ file, folder, start }) => {
    const run = (...words) => start("--address", ADDRESS, ...words);
    const refused = async (...words) => {
      try {
        await run(...words);
      } catch (error) {
        return error.message;
      }
      return assert.fail("it started");
    };
    await (await run()).stop();
    // The same rights with other words and spaces: nothing to read.
    writeFileSync(file, APP.replace("app A", "app A\n\n"));
    await (await run()).stop();

    const wide = APP.replace("text t button", "text t button \"Copy\" { log(t) } button");
    writeFileSync(file, wide);
    const said = await refused();
    assert.match(said, /MORE Boss on "In"/);
    assert.match(said, /to the log/);
    const [, hash] = said.match(/--accept ([0-9a-f]{64})/);
    assert.match(await refused("--accept", "0".repeat(64)), /was not started/);

    // An approval is for exactly this version, not for the next one.
    writeFileSync(file, wide.replace("log(t)", "log(\"{t}!\")"));
    assert.match(await refused("--accept", hash), /was not started/);

    // The one that ran before can still be started.
    writeFileSync(file, APP);
    await (await run()).stop();
    writeFileSync(file, wide);
    const [, again] = (await refused()).match(/--accept ([0-9a-f]{64})/);
    await (await run("--accept", again)).stop();
    await (await run()).stop();
    assert.equal(readFileSync(join(folder, "app.approved"), "utf8"), wide);
  }));

test("the version before an app said how long things are kept can still be compared", () =>
  place(async ({ folder, file, start }) => {
    const old = `app A
roles Staff, Boss
data Member { name: Text }
purpose P { reason "Reach those who are members" uses Member.name who Staff }
screen S for P { form Member list Member { text name } }
screen Info who Boss { text "Ask Staff" }`;
    writeFileSync(join(folder, "app.approved"), old);
    writeFileSync(file, old.replace("name: Text", "name: Text keep 90 days").replace("who Staff", "who Staff, Boss"));
    const said = await start("--address", ADDRESS).then(() => "It started", (e) => e.message);
    assert.match(said, /was not started/);
    assert.match(said, /How long Member is kept: 90 days after it is made\. Before: no limit\./);
    assert.match(said, /MORE Boss on "S"/);
    assert.ok(!said.includes("cannot be compared"), said);
    const [, hash] = said.match(/--accept ([0-9a-f]{64})/);
    await (await start("--address", ADDRESS, "--accept", hash)).stop();
  }));
