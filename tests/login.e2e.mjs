// Login and roles in a real browser: node --test tests/login.e2e.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { binary, click, close, file, has, open, output, page, post, readExample, type, url, view } from "./browser.mjs";

const example = readExample("helpdesk.skim");
const PASSWORD = "correct horse battery";
const cookies = {};

const user = (...words) => {
  const result = spawnSync(binary, ["user", file, ...words], { encoding: "utf8" });
  return { ok: result.status === 0, text: result.stdout + result.stderr };
};
const codeFrom = ({ text }) => text.match(/#setup=(\S+)/)[1];

async function signIn(path, body) {
  const response = await post(path, body);
  return { status: response.status, header: response.headers.get("set-cookie") ?? "", cookie: (response.headers.get("set-cookie") ?? "").split(";")[0] };
}

before(() => open(example, "There are no users yet."));
after(close);

test("the command line validates names and roles", () => {
  assert.equal(user("add", "anna", "Boss").ok, false);
  assert.equal(user("add", "an na", "Staff").ok, false);
  assert.equal(user("reset", "nobody").ok, false);
  assert.match(user("list").text, /No users yet/);
});

test("a new user chooses a password and sees only their own screens", async () => {
  const added = user("add", "Anna", "Staff");
  assert.ok(added.ok, added.text);
  await page.run(`location.hash = "setup=${codeFrom(added)}"`);
  await page.until(has("Choose a password"));
  await page.shot("setup", 1280);
  await type("password", "short");
  await click("Save and log in");
  await page.until(has("Use at least 12 characters."));
  await type("password", PASSWORD);
  await click("Save and log in");
  await page.until(has("No open tickets."));
  assert.ok(!(await page.run("location.href")).includes("setup"));
  assert.match(await page.run(`document.querySelector("nav").innerText`), /anna, Staff/);
  assert.ok(!(await page.run("document.body.innerText")).includes("Cleanup"));
  await type("title", "Broken lamp");
  await type("name", "Cecilia Holm");
  await click("Add");
  await page.until(has("Cecilia Holm"));
  await page.shot("staff", 1280);
  await page.shot("staff-mobile", 390);
  const reused = await signIn("/setup", { code: codeFrom(added), password: PASSWORD });
  assert.equal(reused.status, 400);
});

test("without login the server gives nothing away", async () => {
  const outside = await view();
  assert.equal(outside.login, true);
  assert.deepEqual(outside.screens, []);
  assert.ok(!JSON.stringify(outside).includes("Cecilia"));
  assert.equal((await post("/act", { action: 0, id: 1, version: outside.version })).status, 401);
  assert.equal((await post("/create", { data: "Ticket", values: {}, version: outside.version })).status, 401);
  assert.deepEqual((await view("skimra_1=x")).screens, []);
});

test("a role cannot see or use what belongs to another role", async () => {
  const setup = await signIn("/setup", { code: codeFrom(user("add", "bo", "Admin")), password: PASSWORD });
  cookies.bo = setup.cookie;
  assert.match(setup.header, /HttpOnly; SameSite=Strict/);
  cookies.anna = (await signIn("/login", { name: "ANNA", password: PASSWORD })).cookie;
  const [anna, bo] = [await view(cookies.anna), await view(cookies.bo)];
  assert.deepEqual(anna.screens.map((s) => s.name), ["Open"]);
  assert.deepEqual(bo.screens.map((s) => s.name), ["Cleanup"]);
  assert.ok(!JSON.stringify(bo).includes("Cecilia"));
  const { version } = bo;
  const [done, remove] = [0, 1];
  assert.equal((await post("/act", { action: done, id: 1, version }, { cookie: cookies.bo })).status, 403);
  assert.equal((await post("/create", { data: "Ticket", values: { title: "x", name: "y" }, version }, { cookie: cookies.bo })).status, 400);
  assert.equal((await post("/act", { action: done, id: 1, version }, { cookie: cookies.anna })).status, 204);
  assert.equal((await post("/act", { action: remove, id: 1, version }, { cookie: cookies.anna })).status, 403);
  assert.equal((await post("/act", { action: remove, id: 1, version }, { cookie: cookies.anna, origin: "http://evil.example" })).status, 403);
  assert.equal((await post("/act", { action: remove, id: 1, version }, { cookie: cookies.bo })).status, 204);
});

test("a changed role and a removed user take effect on open pages", async () => {
  assert.ok(user("role", "anna", "Admin").ok);
  await page.until(has("Nothing to remove."));
  assert.deepEqual((await view(cookies.anna)).screens.map((s) => s.name), ["Cleanup"]);
  assert.ok(user("remove", "anna").ok);
  await page.until(has("Log in"));
  assert.equal((await view(cookies.anna)).login, true);
  await page.shot("login", 1280);
});

test("login fails the same way for wrong passwords and unknown names, and then pauses", async () => {
  const answers = [];
  for (const name of ["bo", "nobody"]) {
    const response = await post("/login", { name, password: "wrong password" });
    answers.push([response.status, await response.text()]);
  }
  assert.deepEqual(answers[0], answers[1]);
  assert.equal(answers[0][0], 401);
  const parallel = await Promise.all(Array.from({ length: 7 }, () => post("/login", { name: "bo", password: "wrong password" })));
  assert.equal(parallel.filter((r) => r.status === 401).length, 4);
  assert.equal((await signIn("/login", { name: "bo", password: PASSWORD })).status, 429);
});

test("reset and logout end the sessions", async () => {
  assert.equal((await view(cookies.bo)).login, false);
  const code = codeFrom(user("reset", "bo"));
  assert.equal((await view(cookies.bo)).login, true);
  const { cookie } = await signIn("/setup", { code, password: PASSWORD });
  assert.equal((await view(cookie)).login, false);
  assert.equal((await post("/logout", {}, { cookie })).status, 204);
  assert.equal((await view(cookie)).login, true);
});

test("removing roles from the code does not open an app that has users", async () => {
  const open = example.replace("roles Staff, Admin\n", "").replace("  who Staff\n", "").replace(" who Admin", "");
  writeFileSync(file, open);
  await page.until(`document.querySelector("#errors").innerText.includes("has an error")`);
  assert.match(output, /open it to everyone/);
  assert.equal((await view()).login, true);
});

test("passwords, codes and sessions are not readable in the database or the output", () => {
  const files = [".db", ".db-wal"].map((end) => file.replace(".skim", end)).filter(existsSync);
  const stored = files.map((path) => readFileSync(path).toString("latin1")).join("");
  assert.ok(stored.includes("anna") || stored.includes("bo"));
  for (const secret of [PASSWORD, ...Object.values(cookies).map((c) => c.split("=")[1])]) {
    assert.ok(!stored.includes(secret));
    assert.ok(!output.includes(secret));
  }
});
