// Texts that can be pressed, and printing, in a real browser: node --test tests/links.e2e.mjs
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { click, close, has, open, page, post, view } from "./browser.mjs";

const APP = `app A
data Person { name: public Text number: public Text mail: public Text place: public Text }
screen People { heading "People" print "Print all" form Person list Person by name { text name print "Print one" phone number email mail map place } }
screen Odd { heading "Odd" list Person where name == "Bad" { warning "Check the number" text name } }`;

const links = (name) =>
  page.run(`[...[...document.querySelectorAll(".row")].find((r) => r.textContent.startsWith(${JSON.stringify(name)})).querySelectorAll("a")]
    .map((a) => [a.getAttribute("href"), a.target, a.rel])`);
const hidden = (selector) =>
  page.run(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.checkVisibility())`);

before(async () => {
  await open(APP, "Print all");
  const { version } = await view();
  for (const values of [
    { name: "Anna", number: "070-123 45 67", mail: "anna@example.se", place: "Björkvallen, plan 2" },
    { name: "Bad", number: "ring mig", mail: "a@b.se?bcc=x@y.se", place: "javascript:alert(1)" },
    { name: "Carl", number: "+46 (0)70-123 45 67", mail: "c@example.se", place: "Hallen" },
    { name: "Dora", number: "0046 (0)70 123 45 67", mail: "d@example.se", place: "Hallen" },
    { name: "Eva", number: "(+46) (0)70-123 45 67", mail: "e@example.se", place: "Hallen" },
  ]) {
    assert.equal((await post("/create", { data: "Person", values, version })).status, 204);
  }
  await page.until(has("Eva"));
});
after(close);

test("a warning stands out, also first in a row", async () => {
  await page.run(`location.hash = "Odd"`);
  await page.until(has("Check the number"));
  const color = (element) => page.run(`getComputedStyle(${element}).color`);
  const bad = await color(`document.body.appendChild(Object.assign(document.createElement("p"), { className: "problem" }))`);
  assert.equal(await color(`document.querySelector(".row .warning")`), bad);
  await page.run(`location.hash = ""`);
  await page.until(has("Eva"));
  assert.notEqual(await color(`document.querySelector(".row p")`), bad);
});

test("a value becomes a number to call, an address to write to or a search, and nothing else", async () => {
  assert.deepEqual(await links("Anna"), [
    ["tel:0701234567", "", "noreferrer"],
    ["mailto:anna@example.se", "", "noreferrer"],
    ["https://maps.apple.com/?q=Bj%C3%B6rkvallen%2C%20plan%202", "_blank", "noreferrer"],
  ]);
  assert.equal((await links("Carl"))[0][0], "tel:+46701234567");
  assert.equal((await links("Dora"))[0][0], "tel:+46701234567");
  assert.equal((await links("Eva"))[0][0], "tel:+46701234567");
  assert.deepEqual(await links("Bad"), [
    [null, "", "noreferrer"],
    [null, "", "noreferrer"],
    ["https://maps.apple.com/?q=javascript%3Aalert(1)", "_blank", "noreferrer"],
  ]);
});

test("every app says that it is made with Skimra, under the page and beside the app", async () => {
  const made = (code) => page.run(`((link) => ${code})(document.querySelector("#made a"))`);
  assert.equal(await made("link.checkVisibility() && link.innerText"), "Made with Skimra");
  assert.deepEqual(await made("[link.href, link.target, link.rel]"), ["https://github.com/jonathansvedelius-maker/Skimra", "_blank", "noreferrer"]);
  assert.ok(await made(`link.getBoundingClientRect().top >= document.querySelector("main").getBoundingClientRect().bottom`));
  assert.ok(await made("link.getBoundingClientRect().height >= 44"), "easy to press");
  await made("link.scrollIntoView()");
  for (const [name, width] of [["made-with", 1100], ["made-with-phone", 390]]) await page.shot(name, width);
  await page.send("Emulation.setEmulatedMedia", { media: "print" });
  assert.equal(await made("link.checkVisibility()"), false);
  await page.send("Emulation.setEmulatedMedia", { media: "" });
});

test("print leaves out what cannot be used on paper, and one row can be printed alone", async () => {
  // Headless has no print dialog, so the call is counted and the paper is looked at instead.
  await page.run("window.printed = 0; window.print = () => window.printed++");
  await page.send("Emulation.setEmulatedMedia", { media: "print" });
  await click("Print all");
  assert.equal(await page.run("window.printed"), 1);
  assert.deepEqual(await hidden("main h1, main h2"), [true]);
  assert.deepEqual(await hidden(".row"), [true, true, true, true, true]);
  assert.ok((await hidden("main form, main button")).every((seen) => !seen));

  await click("Print one");
  assert.equal(await page.run("window.printed"), 2);
  assert.deepEqual(await hidden(".row"), [true, false, false, false, false]);
  assert.deepEqual(await hidden("main h1, main h2"), [false]);
  await page.shot("print-one", 800, false, "print");

  await page.run(`dispatchEvent(new Event("afterprint"))`);
  assert.deepEqual(await hidden(".row"), [true, true, true, true, true]);
  await page.send("Emulation.setEmulatedMedia", { media: "" });
});
