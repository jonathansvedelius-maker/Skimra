// The receipt on the page, in a real browser: node --test tests/receipts.e2e.mjs
// SHOTS=<folder> saves screenshots of each step.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { click, close, has, open, output, page, type, url } from "./browser.mjs";

const app = readFileSync(new URL("../apps/shifts.skim", import.meta.url), "utf8");
const main = `document.querySelector("main")`;
const pin = `document.querySelector(".pin")`;
const SATURDAY = "Lördag 9-12, kiosk";

before(() => open(app, "Hjälp till i klubben"));
after(close);

const shots = async (name) => {
  for (const [size, width, dark] of [["phone", 390, false], ["wide", 1280, false], ["dark", 390, true]]) {
    await page.shot(`receipt-${name}-${size}`, width, dark);
  }
};
const wide = () => page.run(`document.documentElement.scrollWidth <= innerWidth`);

const accept = () => page.run(`document.querySelector("form input[type=checkbox]").checked = true`);

async function send(name, phone) {
  await page.send("Page.navigate", { url });
  await page.until(has("Hjälp till i klubben"));
  await page.run(`document.querySelector('[data-field="shift"]').value = "${SATURDAY}"`);
  await type("name", name);
  await type("phone", phone);
  await accept();
  await click("Skicka anmälan");
  await page.until(`${pin} !== null`);
  return page.run(`${pin}.textContent`);
}

async function enter(code) {
  await page.run(`location.hash = "#receipt"`);
  await page.until(has("Har du tappat bort koden?"));
  await type("code", code);
  await click("Öppna");
}

test("the code is shown until it is saved, and can then change and cancel", async () => {
  await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 760, deviceScaleFactor: 1, mobile: false });
  await page.send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  const code = await send("Eva Ek", "070 123 45 67");
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.ok(await page.run(has("Spara din kvittokod")));
  assert.ok(await wide());
  await shots("code");
  // The large button can be reached without scrolling on a phone.
  const button = `[...document.querySelectorAll("button")].find((b) => b.textContent === "Kopiera länk och kod")`;
  assert.ok(await page.run(`${button}.getBoundingClientRect().height >= 56 && ${button}.getBoundingClientRect().bottom <= 760`));

  // A phone may load the page again before the code is saved.
  await page.send("Page.reload");
  await page.until(`${pin}?.textContent === ${JSON.stringify(code)}`);
  await click("Jag har sparat koden");
  await page.until(has("Hjälp till i klubben"));
  await page.send("Page.reload");
  await page.until(has("Hjälp till i klubben"));
  assert.equal(await page.run(`sessionStorage.length + localStorage.length`), 0);
  assert.ok(!(await page.run("document.documentElement.outerHTML")).includes(code));

  await enter("K7QF-3MXW-9HPT");
  await page.until(has("Koden stämmer inte, eller så finns det du skickade inte kvar."));
  await shots("entry");
  // What the copy button gives can be pasted as it is.
  await type("code", `${url}/#receipt ${code.toLowerCase()}`);
  await click("Öppna");
  await page.until(has("Det du har skickat"));
  await page.until(has("Eva Ek"));
  assert.equal(await page.run(`document.querySelector('[data-field="phone"]').value`), "070 123 45 67");
  assert.equal(await page.run(`document.querySelector('[data-field="name"]')`), null);
  assert.ok(await wide());
  await shots("open");

  await type("phone", "");
  await click("Spara ändringen");
  await page.until(`${main}.querySelector(".problem").textContent !== "" || document.querySelector("[aria-invalid=true]") !== null`);
  await type("phone", "070 999 99 99");
  await click("Spara ändringen");
  await page.until(`document.body.innerText.includes("Sparat")`);
  // Another page and back again shows what is stored now.
  await page.run(`location.hash = ""`);
  await page.until(has("Hjälp till i klubben"));
  await page.run(`location.hash = "#receipt"`);
  await page.until(has("Det du har skickat"));
  assert.equal(await page.run(`document.querySelector('[data-field="phone"]').value`), "070 999 99 99");
  await page.send("Page.reload");
  await enter(code);
  await page.until(`document.querySelector('[data-field="phone"]')?.value === "070 999 99 99"`);

  await click("Avboka");
  await page.until(has("Vill du avboka?"));
  assert.equal(await page.run("document.activeElement.textContent"), "Nej, behåll");
  await page.run(`document.querySelector(".question").scrollIntoView({ block: "center" })`);
  await shots("question");
  await click("Nej, behåll");
  await page.until(`!${has("Vill du avboka?")}`);
  await click("Avboka");
  await click("Ja, avboka");
  await page.until(has("Det är avbokat"));
  await shots("cancelled");
  await click("Fortsätt");
  await page.until(has("Hjälp till i klubben"));
  await enter(code);
  await page.until(has("Koden stämmer inte, eller så finns det du skickade inte kvar."));

  for (const address of page.visited) assert.ok(!address.toUpperCase().includes(code), address);
  assert.ok(!output.includes(code));
});

test("a full shift is told in the words of the app", async () => {
  for (const name of ["Olle", "Siv"]) {
    await send(name, "1");
    await click("Jag har sparat koden");
  }
  await page.until(has("Hjälp till i klubben"));
  await page.run(`document.querySelector('[data-field="shift"]').value = "${SATURDAY}"`);
  await type("name", "Tor");
  await type("phone", "1");
  await accept();
  await click("Skicka anmälan");
  await page.until(has("Passet är fullt. Välj ett annat."));
  assert.equal(await page.run(pin), null);
});
