// Skimra's own pages of a space beside a page of its own, in a real browser: node --test tests/space-api.e2e.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { click, close, has, open, page, type, url } from "./browser.mjs";

const APP = `app Cups
roles Boss, Hand
space Cup who anyone as Boss keep 30 days
front "Plan a cup" {
  text "Share it with everyone who plays."
  create "Start a cup"
}
data Cup { name: public Text }
screen Schedule who Boss, Hand { list Cup { text name } }
api Look who anyone { cups: list Cup { name } }`;

const site = mkdtempSync(join(tmpdir(), "skimra-own-page-"));
writeFileSync(join(site, "index.html"), "<!doctype html><title>Own</title><main>Our own page</main>");
before(() => open(APP, "Our own page", "--site", site));
after(async () => {
  await close();
  rmSync(site, { recursive: true, force: true });
});

const at = () => page.run("location.pathname");

test("starting and coming in stay with Skimra's pages, and the shared address is the app's own", async () => {
  await page.send("Page.navigate", { url: `${url}/skimra` });
  await page.until(has("Plan a cup"));
  await page.run(`location.hash = "#new"`);
  await page.until(`document.querySelector('[data-field="name"]') !== null`);
  await type("name", "Keramik");
  await click("Create");
  await page.until(has("Save your code now"));
  const path = await at();
  assert.match(path, /^\/skimra\/s\/[a-z0-9]{8}$/);
  const space = path.slice("/skimra".length);
  const code = await page.run(`document.querySelector(".pin").textContent`);
  assert.ok((await page.run(`document.querySelector("main code").textContent`)) === url + space);
  await click("Continue");
  await page.until(has("Keramik"));
  assert.equal(await at(), path);

  await page.run(`location.hash = "#codes"`);
  await page.until(has("Public link"));
  assert.equal(await page.run(`document.querySelector("main code").textContent`), url + space);

  // The address of the space is the app's own page.
  await page.send("Page.navigate", { url: url + space });
  await page.until(has("Our own page"));

  // Without the visit, the code is asked for on Skimra's front page and leads to Skimra's page of the space.
  await page.send("Network.clearBrowserCookies");
  await page.send("Page.navigate", { url: `${url}/skimra` });
  await page.until(has("Already have a link or a code?"));
  await type("link", code);
  await click("Open");
  await page.until(has("Keramik"));
  assert.equal(await at(), path);
});
