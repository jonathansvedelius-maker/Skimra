// The time of day: node --test tests/clock.test.mjs. It waits for the minute to turn.
// It uses the app work-day too, with a day that started a couple of minutes ago.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { page, sender, start, state } from "./server.mjs";

// A day that starts now has to end before midnight, so the test and the app are where it is midday.
const ahead = 12 - new Date().getUTCHours();
process.env.TZ = `Etc/GMT${ahead > 0 ? "-" : "+"}${Math.abs(ahead)}`;

const APP = `app A
data Game { at "Starts": public Time }
screen S { heading "Time {now}" form Game list Game where at <= now by at { text "began {at}" } list Game where at > now by at { text "later {at}" } }`;

const clock = (date) => date.toTimeString().slice(0, 5);
// The screen may have been drawn in the minute before it is looked at.
const tellsTime = (shown) => [0, 60_000].some((ago) => shown.includes(`Time ${clock(new Date(Date.now() - ago))}`));

test("now is the time of day, and the screen follows the clock", { timeout: 90_000 }, async () => {
  const folder = mkdtempSync(join(tmpdir(), "skimra-clock-"));
  const file = join(folder, "app.skim");
  writeFileSync(file, APP);
  const app = await start(file);
  const post = sender(app.url);
  const seen = await page(app.url, "");
  try {
    for (const at of ["00:00", "23:59"]) {
      const { version } = seen.state;
      assert.equal((await post("/create", { data: "Game", values: { at }, version }, "")).status, 204);
    }
    const shown = () => JSON.stringify(seen.state.screens[0].nodes);
    // Both lists ask the database, with the time as it is now.
    while (!["00:00", "23:59"].every((at) => shown().includes(at))) await seen.reach(seen.count + 1);
    assert.ok(tellsTime(shown()), shown());
    if (clock(new Date()) !== "23:59") assert.ok(shown().includes("began 00:00") && shown().includes("later 23:59"), shown());

    const first = seen.state.screens[0].nodes[0].value;
    while (seen.state.screens[0].nodes[0].value === first) await seen.reach(seen.count + 1);
    assert.ok(tellsTime(shown()), shown());
  } finally {
    seen.close();
    post.close();
    await app.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("work-day marks what is being done now", async () => {
  const at = new Date(Date.now() - 2 * 60_000);
  assert.ok([11, 12].includes(at.getHours()), `It is ${clock(at)}, not midday`);
  const two = (number) => String(number).padStart(2, "0");
  const folder = mkdtempSync(join(tmpdir(), "skimra-clock-"));
  const file = join(folder, "app.skim");
  writeFileSync(file, readFileSync(new URL("../apps/work-day.skim", import.meta.url), "utf8"));
  const app = await start(file);
  const post = sender(app.url);
  try {
    const values = {
      name: "Day", day: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`, place: "Ängen",
      opening: clock(at), minutes: "30", groups: "2",
    };
    const made = await post("/new", { values, accept: true, version: (await state(app.url)).version }, "");
    assert.equal(made.status, 200, made.text);
    const base = `/s/${JSON.parse(made.text).id}`;
    const cookie = made.headers["set-cookie"][0].split(";")[0];
    const shown = () => state(app.url + base, cookie);
    const send = async (path, body) => {
      const response = await post(base + path, { ...body, version: (await shown()).version }, cookie);
      assert.equal(response.status, 204, response.text);
    };
    for (let i = 1; i <= 5; i++) await send("/create", { data: "Job", values: { title: `Job ${i}` } });
    const marked = async () => JSON.stringify((await shown()).screens.find((s) => s.name === "Schedule")).split("Pågår nu").length - 1;
    assert.equal(await marked(), 0, "there is no schedule yet");
    const planning = (await shown()).screens.find((s) => s.name === "Planning");
    const button = planning.nodes.flatMap((n) => n.items ?? []).flatMap((i) => i.nodes).find((n) => n.value === "Skapa schemat");
    await send("/act", { action: button.action, id: button.id });
    // One job for each group, and none of the later ones.
    assert.equal(await marked(), 2);
  } finally {
    post.close();
    await app.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
