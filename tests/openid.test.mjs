import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createHmac, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { openLogin } from "../runtime/openid.mjs";
import { binary, click, close, file, has, open, output, page, post, readExample, url, view } from "./browser.mjs";
import { start, state } from "./server.mjs";

const folder = dirname(file);
const config = join(folder, "login.json");
const site = join(folder, "site");
const pair = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const { publicKey, privateKey } = pair();
const other = pair().privateKey;
const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const codes = new Map();
let issuer, fault, claims, discoveries = 0;
const options = { client: "desk", label: "School", secretFile: "login.secret", passwords: false, groups: { staff: "Staff", admin: "Admin" } };

const provider = createServer(async (req, res) => {
  const request = new URL(req.url, issuer);
  const send = (object) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(object));
  if (request.pathname === "/.well-known/openid-configuration") {
    discoveries++;
    if (fault === "slow") return;
    if (fault === "large") return send({ padding: "x".repeat(300000) });
    if (fault === "down") return res.writeHead(503).end("private issuer message");
    return send({ issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token", jwks_uri: issuer + "/keys" });
  }
  if (request.pathname === "/keys") return send({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "current" }] });
  if (request.pathname === "/authorize") {
    const params = request.searchParams;
    assert.equal(params.get("client_id"), "desk");
    assert.equal(params.get("response_type"), "code");
    assert.equal(params.get("code_challenge_method"), "S256");
    const code = randomUUID();
    codes.set(code, params);
    const back = new URL(params.get("redirect_uri"));
    back.searchParams.set("code", code);
    back.searchParams.set("state", params.get("state"));
    return res.writeHead(302, { location: back.href }).end();
  }
  if (request.pathname !== "/token") return res.writeHead(404).end();
  let body = "";
  for await (const chunk of req) body += chunk;
  const input = new URLSearchParams(body);
  const auth = codes.get(input.get("code"));
  if (!auth) return res.writeHead(400).end();
  codes.delete(input.get("code"));
  assert.equal(input.get("client_secret"), "test-only");
  assert.equal(input.get("grant_type"), "authorization_code");
  assert.equal(input.get("redirect_uri"), auth.get("redirect_uri"));
  assert.equal(createHash("sha256").update(input.get("code_verifier")).digest("base64url"), auth.get("code_challenge"));
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: fault === "none" ? "none" : fault === "hmac" ? "HS256" : "RS256", kid: fault === "kid" ? "old" : "current" };
  const id = { sub: "one", preferred_username: "Anna", email: "anna@example.org", groups: ["staff"],
    iss: issuer, aud: "desk", nonce: auth.get("nonce"), iat: now, exp: now + 600, ...claims };
  const data = part(header) + "." + part(id);
  const signature = fault === "none" ? "" : fault === "hmac"
    ? createHmac("sha256", publicKey.export({ type: "spki", format: "pem" })).update(data).digest("base64url")
    : sign("RSA-SHA256", Buffer.from(data), fault === "wrong" ? other : privateKey).toString("base64url");
  send({ id_token: data + "." + signature });
});

before(async () => {
  await new Promise((done) => provider.listen(0, "127.0.0.1", done));
  issuer = "http://127.0.0.1:" + provider.address().port;
  writeFileSync(config, JSON.stringify({ ...options, issuer }));
  writeFileSync(join(folder, "login.secret"), "test-only\n");
  await open(readExample("helpdesk.skim").replace("app Helpdesk", 'app Helpdesk\nlanguage "sv"'), "Fortsätt med School", "--login", config, "--tokens");
});
after(async () => {
  provider.close();
  provider.closeAllConnections();
  await close();
});

const user = (path, ...args) => execFileSync(binary, ["user", path, ...args], { encoding: "utf8" });
const cookie = (response) => response.headers.get("set-cookie")?.split(";")[0];
async function begin(base = url, code) {
  const start = await fetch(base + "/openid", { method: "POST", headers: { origin: base }, body: JSON.stringify({ code }) });
  assert.equal(start.status, 200);
  const auth = await fetch((await start.json()).url, { redirect: "manual" });
  const back = new URL(auth.headers.get("location"));
  assert.equal(back.origin, base);
  const finish = (ticket = cookie(start)) => fetch(back, { redirect: "manual", headers: { cookie: ticket } });
  return { back, finish };
}
function denied(response) {
  assert.equal(response.status, 303);
  assert.match(response.headers.get("location"), /^\/(?:skimra\/)?#login-failed$/);
  assert.equal(cookie(response), undefined);
}

test("only local development allows plain HTTP, and groups must name app roles", () => {
  assert.throws(() => openLogin(config, null, true));
  assert.throws(() => openLogin(config, folder, false));
  assert.throws(() => openLogin(config, null, false).check({ roles: ["Admin"] }));
  const invalid = join(folder, "invalid.json");
  writeFileSync(invalid, JSON.stringify({ ...options, issuer: "http://issuer.example" }));
  assert.throws(() => openLogin(invalid, null, false));
});

test("issuer failures are bounded and never repeated to the page", async () => {
  for (fault of ["large", "down", "slow"]) {
    const result = await post("/openid", {});
    assert.equal(result.status, 403);
    assert.deepEqual(await result.json(), { message: "Det gick inte att logga in. Försök igen." });
  }
  fault = "down";
  await click("Fortsätt med School");
  await page.until(has("Det gick inte att logga in"));
  fault = null;
});

test("H1: no account until the issuer, signature, claims and browser agree", async () => {
  for (fault of ["wrong", "kid", "none", "hmac"]) denied(await (await begin()).finish());
  fault = null;
  const now = Math.floor(Date.now() / 1000);
  for (claims of [{ aud: "other" }, { aud: ["desk", "other"] }, { azp: "other" }, { iss: issuer + "/" },
    { nonce: "other" }, { iat: now - 900 }, { iat: now - 10, exp: now - 1 }, { nbf: now + 600 },
    { groups: [] }, { groups: ["staff", "admin"] }, { hasgroups: true }]) denied(await (await begin()).finish());
  claims = {};
  const attempt = await begin();
  denied(await attempt.finish("unrelated=x"));
  attempt.back.searchParams.set("state", "other");
  denied(await attempt.finish());
  assert.match(user(file, "list"), /No users yet/);
  for (const path of ["/login", "/setup"]) assert.equal((await post(path, { token: true })).status, 403);
});

test("the browser can retry and sign in without a password", async () => {
  assert.match(output, /Grupp staff kan logga in som Staff/);
  assert.doesNotMatch(output, /test-only|anna@example|private issuer message/);
  assert.equal(await page.run('document.querySelector("input") === null'), true);
  await page.shot("openid", 1280);
  await page.shot("openid-mobile", 390);
  await click("Fortsätt med School");
  await page.until(has("No open tickets."));
  assert.equal(await page.run("location.href"), url + "/");
});

test("many who begin at once neither push out an attempt nor ask the issuer each", async () => {
  claims = {};
  const mine = await begin();
  const asked = discoveries;
  for (let n = 0; n < 24; n++) {
    const all = await Promise.all(Array.from({ length: 50 }, () => post("/openid", {})));
    assert.ok(all.every((response) => response.status === 200));
  }
  assert.equal(discoveries, asked);
  const done = await mine.finish();
  assert.equal(done.headers.get("location"), "/");
  // The ticket can neither be read nor changed, and is taken once.
  denied(await mine.finish());
  const next = await begin();
  denied(await next.finish(cookie(done)));
});

test("H2: a recycled name never grants access, a new role replaces the old one and losing all groups ends sessions", async () => {
  claims = { sub: "two" };
  denied(await (await begin()).finish());
  claims = { preferred_username: "Renamed" };
  const first = await begin();
  first.back.searchParams.set("next", "https://other.example");
  const success = await first.finish();
  assert.equal(success.headers.get("location"), "/");
  const session = cookie(success);
  assert.equal((await view(session)).user.name, "anna");
  denied(await first.finish());
  const replay = await begin();
  replay.back.searchParams.set("code", first.back.searchParams.get("code"));
  denied(await replay.finish());
  claims = { groups: ["admin"] };
  const second = cookie(await (await begin()).finish());
  assert.equal((await view(second)).user.role, "Admin");
  assert.equal((await view(session)).user, null);
  const log = execFileSync(binary, ["user", file, "log"], { encoding: "utf8" });
  assert.match(log, /anna was added as Staff, by the login service/);
  assert.match(log, /anna went from Staff to Admin, by the login service/);
  claims = { groups: [] };
  denied(await (await begin()).finish());
  assert.equal((await view(second)).user, null);
});

test("a one-use link beside a site and separate password tokens", async (t) => {
  mkdirSync(site);
  writeFileSync(join(site, "index.html"), "Own page");
  const app = join(folder, "second.skim");
  writeFileSync(app, readExample("helpdesk.skim").replace("roles Staff, Admin", "roles Staff, Admin invites Staff") + "\napi Desk for Contact { tickets: list Ticket { name } }\n");
  execFileSync(binary, ["check", app]);
  const path = join(folder, "second.json");
  writeFileSync(path, JSON.stringify({ ...options, issuer, groups: undefined, passwords: true }));
  let server = await start(app, "--site", site, "--tokens", "--login", path);
  t.after(() => server?.stop());
  const base = server.url;
  assert.equal(await (await fetch(base)).text(), "Own page");
  await state(base);
  const add = (name, role = "Staff") => user(app, "add", name, role).match(/\/skimra\/#setup=(\S+)/)[1];
  const code = add("local");
  claims = {};
  denied(await (await begin(base)).finish());
  const linked = await (await begin(base, code)).finish();
  assert.equal(linked.headers.get("location"), "/skimra/");
  assert.equal((await state(base, cookie(linked))).user.name, "local");
  claims = { sub: "two" };
  denied(await (await begin(base, code)).finish());
  denied(await (await begin(base)).finish());
  claims = { preferred_username: "changed" };
  assert.equal((await state(base, cookie(await (await begin(base)).finish()))).user.name, "local");
  const password = "test test test";
  const send = (route, data) => fetch(base + route, { method: "POST", headers: { origin: base }, body: JSON.stringify(data) });
  // Whoever invites cannot take over an account that somebody has been in to through the issuer.
  const boss = cookie(await send("/setup", { code: add("boss", "Admin"), password }));
  const { people, version } = await state(base, boss);
  assert.deepEqual(people.accounts.map(({ name, ready, used }) => [name, ready, used]), [["local", true, true]]);
  const relink = await fetch(base + "/people", { method: "POST", headers: { origin: base, cookie: boss }, body: JSON.stringify({ do: "link", name: "local", version }) });
  assert.equal(relink.status, 403);
  assert.equal((await send("/setup", { code: add("robot"), password })).status, 204);
  const { token } = await (await send("/login", { name: "robot", password, token: true })).json();
  assert.ok(token);
  const me = await fetch(base + "/api/me", { headers: { authorization: "Bearer " + token, cookie: cookie(linked) } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.name, "robot");
  assert.doesNotMatch(server.output(), /test-only|anna@example|private issuer message/);

  await server.stop();
  server = null;
  writeFileSync(path, JSON.stringify({ ...options, issuer, groups: undefined, passwords: false }));
  server = await start(app, "--site", site, "--tokens", "--login", path);
  await state(server.url);
  const old = await fetch(server.url + "/api/me", { headers: { authorization: "Bearer " + token } });
  assert.equal(old.status, 401);
  const retry = await fetch(server.url + "/login", { method: "POST", body: JSON.stringify({ name: "robot", password, token: true }) });
  assert.equal(retry.status, 403);
  const again = await (await begin(server.url)).finish();
  assert.equal((await state(server.url, cookie(again))).user.name, "local");
  user(app, "remove", "local");
  add("local");
  denied(await (await begin(server.url)).finish());
});
