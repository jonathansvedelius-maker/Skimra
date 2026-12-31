import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createSocket } from "node:dgram";
import { createServer, get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openAccounts } from "../runtime/accounts.mjs";
import { HASHED } from "../runtime/site.mjs";
import { openLogin } from "../runtime/openid.mjs";
import { outbox } from "../runtime/outbox.mjs";
import { binary, page, root, shortName, start, state } from "./server.mjs";

const source = readFileSync(join(root, "examples", "helpdesk.skim"), "utf8").replace("  form Ticket", "  export Ticket { name }\n  form Ticket");
const password = "correct horse battery";
const credentials = { name: "anna", password, token: true };

function folder(t) {
  const path = mkdtempSync(join(tmpdir(), "skimra-door-"));
  t.after(() => rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return path;
}

async function running(t, ...flags) {
  let app;
  t.after(() => app?.stop());
  const file = join(folder(t), "app.skim");
  writeFileSync(file, source);
  const run = (...args) => {
    const result = spawnSync(binary, args, { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  run("check", file);
  app = await start(file, ...flags);
  const { url } = app;
  const post = (path, body, headers = {}) => fetch(url + path, { method: "POST", headers, body: JSON.stringify(body) });
  const user = (...args) => run("user", file, ...args);
  return { ...app, post, user };
}

test("tokens are opt-in and cannot be used with spaces", async (t) => {
  const { url, post } = await running(t);
  assert.equal((await post("/login", credentials, { origin: url })).status, 403);
  assert.equal((await fetch(url + "/events", { headers: { authorization: "Bearer " + "x".repeat(43) } })).status, 401);
  assert.equal((await fetch(url + "/skimra")).status, 404);
  const file = join(folder(t), "space.skim");
  writeFileSync(file, readFileSync(join(root, "apps", "work-day.skim")));
  for (const [command, ...args] of [["dev", "--no-open"], ["run", "--address", "https://app.example.test", "--cloudflare"]]) {
    const result = spawnSync(binary, [command, file, "--tokens", ...args], { encoding: "utf8", timeout: 5000 });
    assert.match(result.stderr, /--tokens.*spaces/);
  }
});

test("one session, one way in, also on an open stream", async (t) => {
  const { url, post, user, output } = await running(t, "--tokens");
  const code = user("add", "anna", "Staff").match(/#setup=(\S+)/)[1];
  const setup = await post("/setup", { code, password }, { origin: url });
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const other = { origin: "https://other.example" };
  assert.equal((await post("/login", credentials, other)).status, 403);
  assert.equal((await post("/login", { name: "anna", password })).status, 403);
  const login = async () => {
    const result = await post("/login", credentials);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("set-cookie"), null);
    assert.equal(result.headers.get("access-control-allow-origin"), null);
    return (await result.json()).token;
  };
  const token = await login();
  assert.ok(token && !output().includes(token));
  const auth = { authorization: "Bearer " + token };
  const wrong = { authorization: "Bearer " + cookie.split("=")[1], cookie };
  const events = (headers) => fetch(url + "/events", { headers });
  assert.equal((await events(wrong)).status, 401);
  assert.equal((await events({ ...auth, ...other })).status, 403);
  assert.equal((await state(url, cookie.split("=")[0] + "=" + token)).user, null);
  const stream = await page(url, "", auth);
  t.after(stream.close);
  const stop = new AbortController();
  try {
    const more = [];
    for (let i = 0; i < 20; i++) more.push(await fetch(url + "/events", { headers: auth, signal: stop.signal }));
    assert.match(await more.at(-1).text(), /event: later/);
  } finally {
    stop.abort();
  }
  const { version } = stream.state;
  assert.equal(stream.state.user.role, "Staff");
  const add = { version, data: "Ticket", values: { title: "Phone", name: "Test" } };
  assert.equal((await post("/create", add, { cookie })).status, 403);
  assert.equal((await post("/create", add, { ...auth, ...other })).status, 403);
  assert.equal((await post("/create", add, auth)).status, 204);
  const download = await post("/export", { version, export: 0 }, auth);
  assert.match((await download.json()).text, /Test/);
  assert.equal((await post("/act", { version, action: 0, id: 1 }, auth)).status, 204);
  const change = async (command, role) => {
    const before = stream.count;
    command();
    await stream.reach(before + 1);
    assert.equal(stream.state.user?.role, role);
  };
  await stream.reach(3);
  await change(() => user("role", "anna", "Admin"), "Admin");
  assert.equal((await post("/export", { version, export: 0 }, auth)).status, 403);
  const logout = await post("/logout", {}, { ...auth, cookie });
  assert.equal(logout.status, 204);
  assert.equal(logout.headers.get("set-cookie"), null);
  await stream.reach(5);
  assert.equal(stream.state.user, null);
  assert.equal((await events(auth)).status, 401);
  assert.equal((await state(url, cookie)).user.role, "Admin");
  const again = { authorization: "Bearer " + await login() };
  const open = await page(url, "", again);
  t.after(open.close);
  const reset = user("reset", "anna").match(/#setup=(\S+)/)[1];
  await open.reach(2);
  assert.equal(open.state.user, null);
  assert.equal((await events(again)).status, 401);
  assert.equal((await post("/setup", { code: reset, password }, { origin: url })).status, 204);
  const last = { authorization: "Bearer " + await login() };
  const removed = await page(url, "", last);
  t.after(removed.close);
  user("remove", "anna");
  await removed.reach(2);
  assert.equal(removed.state.user, null);
  assert.equal((await events(last)).status, 401);
});

test("wrong passwords count together", async (t) => {
  const { url, post } = await running(t, "--tokens");
  for (let i = 0; i < 6; i++) {
    const result = await post("/login", { ...credentials, token: i % 2 === 1 }, { origin: url });
    assert.equal(result.status, i < 5 ? 401 : 429);
  }
});

test("a built page has its own paths, but no access to private files", async (t) => {
  const site = folder(t);
  const outside = folder(t);
  const put = (name, value) => writeFileSync(join(site, name), value);
  put("index.html", "Start");
  put("app-12345678.js", "first");
  for (const name of [".hidden.js", "private.key", "private.db", "private.skim", "huge.js"]) put(name, "private");
  truncateSync(join(site, "huge.js"), 16 * 1024 * 1024 + 1);
  writeFileSync(join(outside, "other.js"), "outside");
  symlinkSync(outside, join(site, "out"), "junction");
  linkSync(join(outside, "other.js"), join(site, "copy.js"));
  const { url } = await running(t, "--site", site);
  for (const path of ["/", "/index.html", "/trips/7?edit", "/trips/"]) {
    const response = await fetch(url + path);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(await response.text(), "Start");
  }
  const asset = () => fetch(url + "/app-12345678.js");
  assert.equal(await (await asset()).text(), "first");
  put("app-12345678.js", "second");
  assert.equal(await (await asset()).text(), "second");
  assert.match(await (await fetch(url + "/skimra")).text(), /\/skimra\/client.js/);
  assert.match((await fetch(url + "/skimra/client.js")).headers.get("content-type"), /javascript/);
  for (const path of ["../other.js", "%2e%2e/other.js", "%252e%252e/other.js", "out/other.js", "copy.js", "%2ehidden.js",
    "private.key", "private.db", "private.skim", "huge.js", "client.js", "a%5cb.js", "%", "missing.js", "api/typo"]) {
    // Send the original spelling, without the URL parser resolving dots.
    const status = await new Promise((done, fail) => get(url, { path: "/" + path }, (r) => {
      r.resume();
      done(r.statusCode);
    }).on("error", fail));
    assert.equal(status, 404, path);
  }
});

test("only names with a hash are kept for long", () => {
  for (const name of ["main-ABCD1234.js", "main-QWERTYUI.js", "index-Bx3_zQ1a.js", "main.4f3a9c01.css"]) assert.match(name, HASHED);
  for (const name of ["main.js", "main-content2.js", "angular-component1.js", "my-settings.css"]) assert.doesNotMatch(name, HASHED);
});

test("the folder may be reached through a link", async (t) => {
  const site = folder(t);
  writeFileSync(join(site, "index.html"), "Start");
  const link = join(folder(t), "current");
  symlinkSync(site, link, "junction");
  const { url } = await running(t, "--site", link);
  assert.equal(await (await fetch(url)).text(), "Start");
});

test("a folder is the same under its short name in Windows", async (t) => {
  const site = folder(t);
  const short = shortName(site);
  if (!short) return t.skip("there are no short names here");
  writeFileSync(join(site, "index.html"), "Start");
  const { url } = await running(t, "--site", short);
  assert.equal(await (await fetch(url)).text(), "Start");

});

test("a short name does not hide that a file with secrets is in the site", (t) => {
  const site = folder(t);
  const short = shortName(site);
  if (!short) return t.skip("there are no short names here");
  const login = join(site, "login.json");
  writeFileSync(join(site, "client.secret"), "secret");
  writeFileSync(login, JSON.stringify({ label: "Work", issuer: "https://login.example.test", client: "app", secretFile: "client.secret", passwords: true }));
  assert.doesNotThrow(() => openLogin(login, null, true));
  const connect = join(site, "connections.json");
  writeFileSync(connect, JSON.stringify({ R: { url: "https://example.invalid/" } }));
  const receivers = [{ name: "R", fields: [["n", "Int"]] }];
  const taken = [];
  for (const [name, other] of Object.entries({ site, short })) {
    try {
      openLogin(login, other, true);
      taken.push(`login, ${name}`);
    } catch {
      // It was refused.
    }
    try {
      outbox(new DatabaseSync(":memory:"), null, receivers, { connect, site: other }, true, false);
      taken.push(`connections, ${name}`);
    } catch (error) {
      assert.match(error.message, /outside the site/);
    }
  }
  assert.deepEqual(taken, []);
});

test("a page can reach home, and the browser blocks requests elsewhere", async (t) => {
  const browser = await import("./browser.mjs");
  const site = folder(t);
  t.after(browser.close);
  const received = [];
  const other = createServer((request, response) => {
    received.push(request.url);
    response.end();
  });
  other.on("upgrade", (request, socket) => {
    received.push(request.url);
    socket.destroy();
  });
  // A call between browsers asks a server for its own address first, and no other rule in the policy covers that.
  const calling = [];
  const calls = createSocket("udp4", () => calling.push(1));
  await new Promise((done) => calls.bind(0, "127.0.0.1", done));
  t.after(() => calls.close());
  await new Promise((done) => other.listen(0, "127.0.0.1", done));
  t.after(() => other.close());
  const address = "http://127.0.0.1:" + other.address().port;
  writeFileSync(join(site, "index.html"), '<main></main><script src="/main.js"></script><script>window.inlineRan=true</script>');
  writeFileSync(join(site, "ok.txt"), "Ready");
  writeFileSync(join(site, "main.js"), `
    window.blocked = [];
    document.addEventListener("securitypolicyviolation", e => blocked.push(e.effectiveDirective));
    fetch("/ok.txt").then(r => r.text()).then(text => document.querySelector("main").textContent = text);
    fetch("${address}/fetch").catch(() => window.failed = true);
    new Image().src = "${address}/image";
    new WebSocket("${address.replace("http:", "ws:")}/socket");
    try {
      const call = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${calls.address().port}" }] });
      call.createDataChannel("x");
      call.setLocalDescription();
    } catch {}
    const form = document.createElement("form");
    form.action = "${address}/form";
    document.body.append(form);
    form.submit();
  `);
  await browser.open(source, "Ready", "--site", site);
  await browser.page.until('blocked.filter(x => x === "connect-src").length === 2 && blocked.includes("form-action") && blocked.includes("img-src")');
  // The one that is known to get out, and docs/api.md says so. When a browser starts to follow `webrtc 'block'`
  // this fails: then change what docs/api.md says, and expect none here.
  for (let i = 0; i < 100 && !calling.length; i++) await new Promise((next) => setTimeout(next, 100));
  assert.ok(calling.length);
  assert.equal(await browser.page.run("!!window.inlineRan"), false);
  await browser.page.send("Page.navigate", { url: browser.url + "/skimra" });
  await browser.page.until(browser.has("There are no users yet."));
  assert.deepEqual(received, []);
});

test("whoever has an account cannot log in between wrong passwords to go on guessing", async () => {
  const db = new DatabaseSync(":memory:");
  const accounts = openAccounts(db);
  for (const name of ["mallory", ...Array.from({ length: 10 }, (_, i) => `board${i}`)]) {
    await accounts.setup({ code: accounts.add(name, "Member"), password });
  }
  const status = (name, tried, place) => accounts.login({ name, password: tried }, place).then(() => 200, (error) => error.status);
  let wrong = 0;
  for (let i = 0; i < 40; i++) {
    if (i % 10 === 9) await status("mallory", password, "203.0.113.5");
    if ((await status(`board${i % 10}`, `guess ${i}`, "203.0.113.5")) === 401) wrong++;
  }
  assert.equal(wrong, 30);
  assert.equal(await status("mallory", password, "203.0.113.5"), 429);
  // More at once than there is room for is not counted as wrong passwords.
  const many = await Promise.all(Array.from({ length: 28 }, (_, i) => status(`board${i % 10}`, password, "203.0.113.7")));
  assert.deepEqual([many.filter((s) => s === 200).length, many.filter((s) => s === 429).length], [8, 20]);
  for (let i = 0; i < 29; i++) assert.equal(await status(`board${i % 10}`, `guess ${i}`, "203.0.113.7"), 401);
  // Many people behind one address who all know their password are not held back.
  for (let i = 0; i < 40; i++) assert.equal(await status(`board${i % 10}`, password, "203.0.113.6"), 200);
  db.close();
});
