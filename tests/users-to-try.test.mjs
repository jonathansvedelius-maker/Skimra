// The users that `node examples/try.mjs` makes, for somebody who wants to try an app.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PASSWORD, start } from "../examples/try.mjs";
import { root } from "./server.mjs";

const folders = () => readdirSync(tmpdir()).filter((name) => name.startsWith("skimra-to-try-"));
const logIn = (url, name, password) =>
  fetch(`${url}/login`, { method: "POST", headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify({ name, password }) });

test("each role has a user, and there are courses to sign up for", async () => {
  const before = folders();
  const app = await start("skimra");
  try {
    assert.deepEqual(app.users.map(({ name }) => name), ["participant", "leader", "office"]);
    assert.equal((await logIn(app.url, "participant", "something else")).status, 401);
    const cookies = {};
    for (const { name, role } of app.users) {
      const answer = await logIn(app.url, name, PASSWORD);
      assert.ok(answer.ok, name);
      cookies[name] = answer.headers.get("set-cookie").split(";")[0];
      const me = await (await fetch(`${app.url}/api/me`, { headers: { cookie: cookies[name] } })).json();
      assert.equal(me.user.role, role);
    }
    const read = (name, api) => fetch(`${app.url}/api?of=${api}`, { headers: { cookie: cookies[name] } });
    const offers = await (await read("participant", "Offers")).json();
    assert.deepEqual(offers.data.Offers.courses.items.map(({ name }) => name), ["Keramik", "Körsång"]);
    const led = await (await read("leader", "MyGroups")).json();
    assert.equal(led.data.MyGroups.courses.items.length, 2);
    assert.equal((await read("participant", "MyGroups")).status, 403);
  } finally {
    await app.stop();
  }
  // Nothing with the known password is left.
  assert.deepEqual(folders().filter((name) => !before.includes(name)), []);
});

test("another app is copied, and its own database is not opened", async () => {
  const app = await start(join(root, "examples", "helpdesk.skim"));
  await app.stop();
  assert.deepEqual(app.users.map(({ name }) => name), ["staff", "admin"]);
  assert.ok(!existsSync(join(root, "examples", "helpdesk.db")));
});

test("what cannot be started is told", async () => {
  await assert.rejects(start("vue"), /Say react, angular, skimra/);
  await assert.rejects(start("missing.skim"), /There is no file/);
});
