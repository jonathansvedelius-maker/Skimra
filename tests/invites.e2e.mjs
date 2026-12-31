// The page People in a real browser, in the width of a desk and of a phone: node --test tests/invites.e2e.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { binary, click, close, file, has, open, page, type } from "./browser.mjs";

const app = readFileSync(join(fileURLToPath(new URL("..", import.meta.url)), "apps", "club-room.skim"), "utf8");
const PASSWORD = "correct horse battery";

before(() => open(app, "Log in"));
after(close);

const user = (...words) => spawnSync(binary, ["user", file, ...words], { encoding: "utf8" }).stdout;
const link = () => page.run(`document.querySelector("main .link code").textContent`);
const part = (name) => `document.querySelector('[data-account="${name}"]')`;
const press = (name, label) => page.run(`[...${part(name)}.querySelectorAll("button")].find((b) => b.textContent.includes(${JSON.stringify(label)})).click()`);
const choose = async () => {
  await page.until(has("Choose a password"));
  await type("password", PASSWORD);
  await click("Save and log in");
};
const shots = async (name) => {
  await page.shot(`${name}-desktop`, 1280);
  await page.shot(`${name}-phone`, 390);
  // Nothing may be wider than the phone.
  if (process.env.SHOTS) assert.ok(await page.run("document.documentElement.scrollWidth <= innerWidth"), name);
};
const logOut = async () => {
  await click("Log out");
  await page.until(has("Log in"));
};

test("an inviter adds somebody, who chooses a password and has no page People", async () => {
  const code = user("add", "anna", "Board").match(/#setup=(\S+)/)[1];
  await page.run(`location.hash = "setup=${code}"`);
  await choose();
  await page.until(has("No notices."));
  await page.run(`[...document.querySelectorAll("nav a")].find((a) => a.textContent === "People").click()`);
  await page.until(has("Nobody else has such an account yet."));
  await shots("people-empty");

  await type("name", "Bo");
  await page.run(`document.querySelector("main form select").value = "Member"`);
  await click("Add an account");
  await page.until(`${part("bo")} !== null`);
  await page.until(has("Send this link to bo."));
  const url = await link();
  assert.match(url, /\/#setup=[\w-]{43}$/);
  assert.ok(!(await page.run("location.href")).includes("setup"));
  assert.ok(await page.run(`${part("bo")}.innerText.includes("Has not been in yet.")`));
  await shots("people-added");

  // Shown once: it is gone when the page has been left.
  await page.run(`location.hash = ""`);
  await page.until(has("No notices."));
  await page.run(`location.hash = "people-page"`);
  await page.until(`${part("bo")} !== null`);
  assert.ok(!(await page.run("document.body.innerHTML")).includes("#setup="));

  await logOut();
  await page.run(`location.hash = "${url.split("#")[1]}"`);
  await choose();
  await page.until(has("No notices."));
  assert.ok(!(await page.run(`document.querySelector("nav").textContent`)).includes("People"));
  await page.run(`location.hash = "people-page"`);
  await page.until(has("No notices."));
  assert.equal(await page.run(`document.querySelector("[data-account]")`), null);
  await logOut();
});

test("changing, a new link and removing are pressed twice", async () => {
  await page.run(`location.hash = "login"`);
  await page.until(has("Password"));
  await type("name", "anna");
  await type("password", PASSWORD);
  await click("Log in");
  await page.until(has("No notices."));
  await page.run(`location.hash = "people-page"`);
  await page.until(`${part("bo")} !== null`);
  assert.equal(await page.run(`[...${part("bo")}.querySelectorAll("button")][0].disabled`), true);
  await page.run(`const s = ${part("bo")}.querySelector("select"); s.value = "Board"; s.dispatchEvent(new Event("change"))`);
  await press("bo", "Change role");
  await page.until(has("Press again: Change role"));
  assert.match(user("list"), /bo {2}Member/);
  await press("bo", "Press again");
  await page.until(`document.getElementById("status").textContent === "The role is changed."`);
  await page.until(`${part("bo")}.querySelector("select").value === "Board" && ${part("bo")}.innerText.includes("Board")`);
  assert.match(user("list"), /bo {2}Board/);

  // Bo has been in, so a new link would let Anna read what is Bo's.
  const shown = (name) => page.run(`[...${part(name)}.querySelectorAll("button")].filter((b) => b.offsetParent).map((b) => b.innerText)`);
  assert.ok(!(await shown("bo")).includes("New link"));
  await type("name", "dan");
  await click("Add an account");
  await page.until(`${part("dan")} !== null`);
  assert.deepEqual(await shown("dan"), ["Change role", "New link", "Remove"]);
  await press("dan", "New link");
  await press("dan", "Press again");
  await page.until(`${part("dan")}.querySelector("code") !== null`);
  await shots("people-link");
  assert.match(user("list"), /dan {2}\w+ {2}\(has no way in yet\)/);
  for (const name of ["bo", "dan"]) {
    await press(name, "Remove");
    await press(name, "Press again");
    await page.until(`${part(name)} === null`);
  }
  assert.ok(!user("list").includes("bo "));
  assert.equal(await page.run(`document.querySelector("[data-account] code")`), null);
});

test("in Swedish and without the design it is the same page", async () => {
  writeFileSync(file, app.replace("theme { design aquilora }", `language "sv"`));
  await page.until(has("Lägg till ett konto"));
  await type("name", "cecilia");
  await click("Lägg till ett konto");
  await page.until(`${part("cecilia")} !== null`);
  await shots("people-swedish");
});

test("the page People says until when somebody has a role", async () => {
  user("add", "kim", "Member", "--days", "7");
  // The page is still in Swedish, and hears of a new account from the command line when it is opened again.
  await page.send("Page.reload");
  await page.until(`${part("kim")}?.innerText.match(/Till \\d{4}-\\d\\d-\\d\\d\\./) != null`);
  await shots("people-until");
});
