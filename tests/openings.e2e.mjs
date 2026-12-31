// A purpose that has to be opened, in a real browser: node --test tests/openings.e2e.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { binary, click, close, file, has, open, page, type } from "./browser.mjs";

const app = readFileSync(join(fileURLToPath(new URL("..", import.meta.url)), "apps", "school-nurse.skim"), "utf8");
const PASSWORD = "correct horse battery";

before(() => open(app, "Log in"));
after(close);

const user = (...words) => spawnSync(binary, ["user", file, ...words], { encoding: "utf8" }).stdout;
const go = (label) => page.run(`[...document.querySelectorAll("nav a")].find((a) => a.textContent === ${JSON.stringify(label)}).click()`);
const shots = async (name) => {
  await page.shot(`${name}-desktop`, 1280);
  await page.shot(`${name}-phone`, 390);
  // Nothing may be wider than the phone.
  if (process.env.SHOTS) assert.ok(await page.run("document.documentElement.scrollWidth <= innerWidth"), name);
};

test("the screen says why it is closed, one press opens it, and it says until when", async () => {
  const code = user("add", "nora", "Nurse").match(/#setup=(\S+)/)[1];
  await page.run(`location.hash = "setup=${code}"`);
  await page.until(has("Choose a password"));
  await type("password", PASSWORD);
  await click("Save and log in");
  await page.until(has("No pupils registered."));
  // Closed or not, it stands in the menu.
  await go("Earlier visits");
  await page.until(has("Look back at earlier visits when a pupil's care needs it"));
  assert.ok(!(await page.run("document.body.innerText")).includes("No earlier visits."));
  assert.equal(await page.run(`document.querySelector("h1").textContent`), "Earlier visits");
  await shots("opening-closed");

  await click("Open for 1 hour");
  await page.until(has("No earlier visits."));
  assert.match(await page.run(`document.querySelector("main").innerText`), /Open until \d\d:\d\d\./);
  assert.equal(await page.run(`document.querySelector(".closed")`), null);
  // The keyboard goes on from the page, not from the top.
  assert.equal(await page.run("document.activeElement.id"), "main");
  await shots("opening-open");
  assert.match(user("log"), /nora opened Records as Nurse until/);

  // The next login starts with it closed.
  await click("Log out");
  await page.until(has("Log in"));
  await type("name", "nora");
  await type("password", PASSWORD);
  await click("Log in");
  await page.until(has("Open for 1 hour"));
});
