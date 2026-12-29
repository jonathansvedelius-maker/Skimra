// How soon a saved file is on the screen. It is measured alone, or it measures what else the computer does.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { close, file, open, page, readExample } from "./browser.mjs";

const example = readExample("tickets.skim");

before(() => open(example, "No open tickets."));
after(close);

test("time from saved file to changed screen", async () => {
  const times = [];
  for (let i = 0; i < 20; i++) {
    const title = `Version ${i}`;
    await page.run(`window.seen = new Promise((done) => new MutationObserver((_, o) => {
      if (document.querySelector("h1").textContent === "${title}") { o.disconnect(); done(performance.timeOrigin + performance.now()); }
    }).observe(document.body, { subtree: true, childList: true, characterData: true })); 0`);
    const saved = performance.timeOrigin + performance.now();
    writeFileSync(file, example.replace('heading "Open tickets"', `heading "${title}"`));
    times.push((await page.run("window.seen")) - saved);
  }
  times.sort((a, b) => a - b);
  console.log(`median ${times[10].toFixed(1)} ms, slowest ${times[19].toFixed(1)} ms`);
  assert.ok(times[10] < 50, `median ${times[10]} ms`);
});
