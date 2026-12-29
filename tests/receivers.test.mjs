// I2 and I3. Real HTTPS on loopback with a certificate trusted only by the test child.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { outbox } from "../runtime/outbox.mjs";
import { running, swap } from "./people.mjs";
import { binary, root, sender, start, state } from "./server.mjs";

const source = readFileSync(join(root, "apps/payroll.skim"), "utf8");
const run = (...args) => execFileSync(binary, args, { encoding: "utf8", timeout: 10000 });
async function until(check, limit = 10000) {
  const end = Date.now() + limit;
  while (!check()) {
    assert.ok(Date.now() < end, "Timed out: " + check);
    await wait(100);
  }
}

test("only the owner can press Send, and disconnected dev reports only a committed send", async () => {
  const own = source.replace("app PayrollRun", "app PayrollRun roles Worker")
    .replace("sent: Bool = false", "owner: Person = me seen by owner")
    .replace("uses Hours.person", "who Worker uses Hours.owner, Hours.person")
    .replace("sent = true", "")
    .replace("where not sent", "where owner == me");
  await running(own, async (at) => {
    await at.add("anna", "Worker");
    await at.add("bo", "Worker");
    assert.equal(await at.create("anna", "Hours", { person: "Secret name", amount: "3" }), "");
    assert.match(await at.act("bo", 0, 1), /^409/);
    assert.doesNotMatch(at.output(), /Would send/);
    assert.equal(await at.act("anna", 0, 1), "");
    await until(() => at.output().includes("Would send to Payroll"));
    assert.doesNotMatch(at.output(), /Secret name/);
    assert.equal(run("sent", at.file), "");
    // The destination still exists in the app, but this button has no permission to use it.
    await at.bypass((code) => swap(code, 'sends: ["Payroll"]', 'sends: []'));
    assert.match(await at.act("anna", 0, 1), /^409 Could not queue/);
    assert.doesNotMatch(at.output(), /Would send/);
  });
});

test("a full queue, wrong fields and an oversized message are refused within the transaction", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "skimra-limits-"));
  const db = new DatabaseSync(":memory:");
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const connect = join(dir, "connections.json");
  writeFileSync(connect, JSON.stringify({ R: { url: "https://example.invalid" } }));
  const queue = outbox(db, null, [{ name: "R", fields: [["n", "Text"]] }], { connect }, false, false);
  db.exec("BEGIN");
  for (const pairs of [[["n", 1]], [["other", "x"]], [["n", "x".repeat(65537)]]]) {
    assert.throws(() => queue.put("R", pairs), /Invalid outgoing/);
  }
  // Those that failed do not stop new ones.
  db.exec("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<500) INSERT INTO _outbox(id, state) SELECT i, 'failed' FROM n");
  assert.throws(() => queue.put("R", [["n", "x"]]), (error) => !/Invalid outgoing/.test(error.message));
  db.exec("UPDATE _outbox SET state = 'waiting'");
  assert.throws(() => queue.put("R", [["n", "x"]]), /Invalid outgoing/);
  db.exec("ROLLBACK");
  assert.equal(db.prepare("SELECT count(*) AS n FROM _outbox").get().n, 0);
});

test("refuse missing, insecure, exposed or invalid connections", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "skimra-config-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const connect = join(dir, "connections.json");
  const receiver = [{ name: "R", fields: [["n", "Int"]] }];
  const open = (web, space = false) => outbox(null, null, receiver, web, true, space);
  assert.throws(() => open({}), /--connect/);
  const url = "https://example.invalid/";
  for (const R of [{ url: "http://localhost/" }, { url, body: { id: "{other}" } }, { url, headersFile: "absent" }]) {
    writeFileSync(connect, JSON.stringify({ R }));
    assert.throws(() => open({ connect }), /--connect/);
  }
  writeFileSync(connect, JSON.stringify({ R: { url } }));
  assert.throws(() => open({ connect, site: dir }), /--connect/);
  assert.throws(() => open({ connect }, true), /--connect/);
});

test("rollback, retry, restore and delivery without disclosing messages or answers", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "skimra-outgoing-"));
  const file = join(dir, "app.skim");
  const connect = join(dir, "connections.json");
  const cert = join(dir, "loopback.pem");
  const git = "C:/Program Files/Git/usr/bin/openssl.exe";
  let app, db, post;
  const received = [];
  let mode = "redirect";
  let redirected = false;
  const key = execFileSync(existsSync(git) ? git : "openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", "-", "-out", cert,
  ], { stdio: ["ignore", "pipe", "pipe"], timeout: 10000 });
  const server = createServer({ key, cert: readFileSync(cert) }, async (req, res) => {
    if (req.url !== "/pay") redirected = true;
    let message = "";
    for await (const chunk of req) message += chunk;
    received.push({ headers: req.headers, message });
    if (mode === "slow") return;
    if (mode === "down") return req.socket.destroy();
    res.writeHead(mode === "redirect" ? 307 : mode === "page" ? 503 : 200, { Location: "/other" });
    res.end("<html>private answer</html>");
  });
  t.after(async () => {
    post?.close();
    if (app) await app.stop();
    db?.close();
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  const url = "https://127.0.0.1:" + server.address().port + "/pay";
  writeFileSync(join(dir, "header.secret"), JSON.stringify({ Authorization: "Bearer testing-only" }));
  writeFileSync(connect, JSON.stringify({
    Payroll: { url, headersFile: "header.secret", body: { text: "For {person}", data: ["{hours}"] } },
  }));
  writeFileSync(file, source.replace("sent: Bool = false", 'sent: Bool = false check not sent or amount > 0.0 "Missing hours."'));
  run("check", file);
  const startApp = async () => {
    const old = process.env.NODE_EXTRA_CA_CERTS;
    process.env.NODE_EXTRA_CA_CERTS = cert;
    try {
      app = await start(file, "--connect", connect);
    } finally {
      if (old === undefined) delete process.env.NODE_EXTRA_CA_CERTS;
      else process.env.NODE_EXTRA_CA_CERTS = old;
    }
    const view = await state(app.url);
    assert.deepEqual(view.errors, []);
    post = sender(app.url);
    return (path, body) => post(path, { ...body, version: view.version }, "");
  };
  const submit = await startApp();
  db = new DatabaseSync(join(dir, "app.db"), { timeout: 1000 });
  const row = () => db.prepare("SELECT * FROM _outbox").get();
  const person = 'Kim "private"';
  const create = (amount) => submit("/create", { data: "Hours", values: { person, amount } });
  const send = (id) => submit("/act", { action: 0, id });
  assert.equal((await create("0")).status, 204);
  assert.match((await send(1)).text, /Missing hours/);
  assert.equal(row(), undefined);
  assert.equal(db.prepare("SELECT sent FROM data_Hours").get().sent, 0);
  await wait(650);
  assert.equal(received.length, 0);
  assert.equal((await create("7.5")).status, 204);
  assert.equal((await send(2)).status, 204);
  await until(() => received.length === 1 && row()?.state === "waiting");
  const { id, payload } = row();
  assert.ok(payload instanceof Uint8Array && !Buffer.from(payload).includes("private"));
  assert.deepEqual(JSON.parse(received[0].message), { text: "For " + person, data: ["7.5"] });
  assert.equal(received[0].headers.authorization, "Bearer testing-only");
  const copies = join(dir, "copies");
  mode = "slow";
  run("backup", file, copies);
  await until(() => received.length === 2);
  mode = "down";
  await until(() => received.length === 3);
  mode = "page";
  // It is not given up after a while, but after a day.
  await until(() => received.length === 4 && row()?.state === "waiting", 22000);
  assert.ok(row().due > Date.now() + 50_000);
  db.exec("UPDATE _outbox SET due = 0, expires = 1 + unixepoch() * 1000 - 2000");
  await until(() => row()?.state === "failed");
  assert.equal(received.length, 4);
  assert.equal(redirected, false);
  assert.ok(received.every((r) => r.headers["idempotency-key"] === id));
  assert.doesNotMatch(JSON.stringify(await state(app.url)), /private answer|testing-only/);
  assert.doesNotMatch(app.output(), /private|testing-only/);
  const list = () => run("sent", file);
  assert.match(list(), /Payroll failed 4/);
  assert.doesNotMatch(list(), /private|testing-only/);
  mode = "ok";
  assert.match(run("sent", file, "retry", "all"), /1 will be sent again/);
  await until(() => received.length === 5 && !row());
  assert.equal(received.at(-1).headers["idempotency-key"], id);
  post.close();
  db.close();
  db = null;
  await app.stop();
  app = null;
  run("restore", file, join(copies, readdirSync(copies)[0]));
  assert.match(list(), /Payroll held/);
  writeFileSync(connect, JSON.stringify({ Payroll: { url: url + "/changed" } }));
  await startApp();
  await wait(1800);
  assert.equal(received.length, 5);
  // Even an explicit retry cannot send old data to another address.
  run("sent", file, "retry", id);
  await until(() => /Payroll held/.test(list()));
  assert.equal(received.length, 5);
  run("sent", file, "remove", id);
  assert.equal(list(), "");
});
