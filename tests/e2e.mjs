// Runs the whole flow in a real browser: node --test tests/e2e.mjs
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { click, close, file, has, open, output, page, post, readExample, restart, type, url, view } from "./browser.mjs";

const example = readExample("tickets.skim");

before(() => open(example, "No open tickets."));
after(close);

test("an empty field is stopped and a valid ticket is saved", async () => {
  await click("Add");
  await page.until(`document.querySelector(".problem").textContent === "Fill in title."`);
  await type("title", "Broken lamp <b>");
  await type("name", "Anna Andersson");
  await click("Add");
  await page.until(has("Broken lamp <b>"));
  assert.equal(await page.run(`document.querySelector('input[data-field="title"]').value`), "");
});

test("a leak is stopped, the previous version stays and the draft survives", async () => {
  await type("title", "Half typed");
  await page.run(`document.querySelector('input[data-field="title"]').focus()`);
  writeFileSync(file, example.replace('"Done: " + title', "name"));
  await page.until(`document.querySelector("#errors").innerText.includes("Line 22, P001")`);
  assert.ok(await page.run(has("Broken lamp")));
  await page.shot("error-desktop", 1280);
  await page.shot("error-mobile", 390);
  writeFileSync(file, example.replace('heading "Open tickets"', 'heading "My tickets"'));
  await page.until(has("My tickets"));
  assert.equal(await page.run(`document.querySelector("#errors").hidden`), true);
  assert.equal(await page.run(`document.querySelector('input[data-field="title"]').value`), "Half typed");
  assert.equal(await page.run("document.activeElement.dataset.field"), "title");
  await page.shot("app-desktop", 1280);
  await page.shot("app-mobile-dark", 390, true);
});

test("the server stops wrong senders, unknown fields and buttons that are gone", async () => {
  const { version, screens } = await page.run(`new Promise((done) => {
    const e = new EventSource("/events"); e.onmessage = (m) => { e.close(); done(JSON.parse(m.data)); };
  })`);
  const post = (path, body, origin = url) =>
    fetch(url + path, { method: "POST", headers: { origin }, body: JSON.stringify({ version, ...body }) }).then((r) => r.status);
  const row = screens[0].nodes.find((n) => n.kind === "list").items[0];
  const done = row.nodes.find((n) => n.kind === "button").action;
  assert.equal(await post("/act", { action: done, id: row.id }, "http://evil.example"), 403);
  assert.equal(await post("/create", { data: "Ticket", values: { title: "x", name: "y", done: true } }), 400);
  assert.equal(await post("/create", { data: "Ticket", values: { title: "x" } }), 400);
  assert.equal(await post("/act", { action: done, id: 999 }), 409);
  // "Delete" only exists for done tickets.
  assert.equal(await post("/act", { action: done + 2, id: row.id }), 409);
  assert.equal(await post("/act", { action: done, id: row.id, version: "old" }), 409);
});

test("a done ticket moves, is logged without the name and survives a restart", async () => {
  await click("Done");
  await page.until(has("No open tickets."));
  assert.ok(output.includes("log: Done: Broken lamp <b>"), output);
  assert.ok(!output.includes("Anna Andersson"));
  await restart();
  await page.send("Page.navigate", { url: `${url}/#Done` });
  await page.until(has("Broken lamp <b>"));
  await page.shot("done", 1280);
});

test("identity numbers in free text never reach the log", async () => {
  await page.run(`location.hash = "#Open"`);
  await page.until(has("No open tickets."));
  await type("title", "Call 121212-1212");
  await type("name", "Bo Berg");
  await click("Add");
  await page.until(has("Call 121212-1212"));
  await click("Done");
  await page.until(has("No open tickets."));
  assert.ok(output.includes("log: Done: Call [identity number]"), output);
  assert.ok(!output.includes("121212-1212"));
  await page.run(`location.hash = "#Done"`);
});

test("a new field is added without losing data", async () => {
  writeFileSync(file, example.replace("  done:", "  count: Int = 7\n  done:").replaceAll("text title", `text title text count button "Up" { count = count + 1 }`));
  await page.until(has("7"));
  assert.ok(await page.run(has("Broken lamp <b>")));
});

test("a number that becomes too large does not take the screen down", async () => {
  const square = (body) =>
    `app Square\ndata Number { n: public Int }\nscreen Main { form Number list Number { ${body} } }\n`;
  writeFileSync(file, square("text n * n"));
  await page.until(`document.title === "Square"`);
  await type("n", "999999999999");
  await click("Add");
  await page.until(has("Too large"));
  writeFileSync(file, square('text n button "More" { n = n * n }'));
  await page.until(has("More"));
  await click("More");
  await page.until(`document.querySelector("#status").textContent.includes("The number became too large.")`);
  writeFileSync(file, square("text m"));
  await page.until(`document.querySelector("#errors").innerText.includes("m")`);
  writeFileSync(file, square("text n"));
  await page.until(has("999999999999"));
});

test("a new spelling of a field keeps the stored values", async () => {
  const app = (name) =>
    `app Spelling\ndata P { ${name}: public Bool n: Int = 0 }\nscreen S { heading "Field ${name}" form P list P { text ${name} text n button "More" { n = n + 1 } } }\n`;
  writeFileSync(file, app("done"));
  await page.until(`document.title === "Spelling"`);
  await page.run(`document.querySelector("input[type=checkbox]").click()`);
  await click("Add");
  await page.until(has("Yes"));
  writeFileSync(file, app("Done"));
  await page.until(has("Field Done"));
  await click("More");
  await page.until(has("1"));
  assert.ok(await page.run(has("Yes")));
});

test("a version that cannot be used leaves nothing in the database", async () => {
  const app = (first, second) =>
    `app Atomic\ndata P { ${first} }\ndata Q { ${second} }\nscreen S { form P list P { text a } form Q list Q { text n } }\n`;
  writeFileSync(file, app("a: public Text", "n: public Int"));
  await page.until(`document.title === "Atomic"`);
  // P gets its new field before Q is refused.
  writeFileSync(file, app("a: public Text", "n: public Text").replace("a: public Text", "a: public Text b: Int = 0").replace("{ text a }", '{ text a text b button "B" { b = 1 } }'));
  await page.until(`document.querySelector("#errors").innerText.includes("already stored with another type")`);
  writeFileSync(file, app('a: public Text b: Text = "fine"', "n: public Int").replace("{ text a }", '{ text a text b button "B" { b = "x" } }'));
  await page.until(`document.querySelector("#errors").innerText === ""`);
  await type("a", "Anna");
  await click("Add");
  await page.until(has("fine"));
});

test("a text cannot grow without limit", async () => {
  writeFileSync(
    file,
    `app Growth\ndata G { t: public Text }\nscreen S { form G list G { text t button "Double" { t = t + t } } }\n`,
  );
  await page.until(`document.title === "Growth"`);
  await type("t", "x".repeat(6000));
  await click("Add");
  await page.until(has("x".repeat(6000)));
  await click("Double");
  await page.until(`document.querySelector("#status").textContent.includes("t is too long.")`);
  assert.ok(!(await page.run(has("x".repeat(6001)))));
});

test("a broken address still shows the app", async () => {
  await page.run(`location.hash = "%"`);
  await page.until(has("Double"));
  await page.run(`document.querySelector("main").replaceChildren()`);
  await page.run(`location.hash = "%E0"`);
  await page.until(has("Double"));
});

test("filters give the same records in the database as in the code", async () => {
  // Adding a function call forces the filter to run in JavaScript.
  const filters = [
    "n > 1", "n <= -1", "not done and n != 0", `t == "a\\"b"`, `t != "å" or done`, `t == "Å"`, "not (n == 2 or done)",
    "done == done", "n >= 2 and (t == \"a'b\" or n < 3)",
  ];
  const app = (wrap) =>
    `app Filters${wrap ? "B" : "A"}\ndata F { t: public Text n: public Int done: public Bool }\n${wrap ? "fn same(b: Bool) -> Bool { return not not_(b) }\nfn not_(b: Bool) -> Bool { return not b }\n" : ""}screen S { form F ${filters.map((f) => `list F where ${wrap ? `same(${f})` : f} { text t text n text done }`).join("\n")} }\n`;
  const lists = `JSON.stringify([...document.querySelectorAll(".list")].map((l) => [...l.children].map((r) => r.innerText)))`;
  writeFileSync(file, app(false));
  await page.until(`document.title === "FiltersA"`);
  const { version } = await view();
  const values = ['a"b', "a'b", "å", "Å", "a"].flatMap((t) => [-1, 0, 2, 3].map((n) => ({ t, n: String(n), done: n === 0 || t === "a" })));
  for (const v of values) assert.equal((await post("/create", { data: "F", values: v, version })).status, 204);
  await page.until(`document.querySelectorAll(".row").length > 20`);
  await page.until(`document.querySelectorAll(".list")[7].children.length === ${values.length}`);
  const inDatabase = await page.run(lists);
  writeFileSync(file, app(true));
  await page.until(`document.title === "FiltersB"`);
  assert.equal(await page.run(lists), inDatabase);
  assert.equal(new Set(JSON.parse(inDatabase).map(String)).size, filters.length);
});

test("a long list is shown in parts", async () => {
  writeFileSync(file, `app Long\ndata L { n: public Int }\nscreen S { form L list L { text n } }\n`);
  await page.until(`document.title === "Long"`);
  const { version } = await view();
  for (let n = 1; n <= 150; n++) await post("/create", { data: "L", values: { n: String(n) }, version });
  const count = `document.querySelectorAll(".row").length`;
  await page.until(`${count} === 100 && document.querySelector(".row").innerText === "150"`);
  await page.run(`document.querySelector("button.more").scrollIntoView()`);
  await page.shot("long", 390);
  await click("Show more");
  await page.until(`${count} === 150 && !document.querySelector("button.more")`);
});

test("choices, dates and buttons that ask work with mouse and keyboard", async () => {
  writeFileSync(file, readFileSync(new URL("../apps/freelance.skim", import.meta.url), "utf8"));
  await page.until(`document.title === "Freelance"`);
  const fields = `[...document.querySelectorAll("main > section > form label")].map((l) => l.innerText.split("\\n")[0]).join()`;
  assert.equal(await page.run(fields), "Title,Type of work,Deliver by (optional),Price in kronor");
  await type("title", "Logo");
  await type("price", "4000");
  await click("Add job");
  await page.until(has("Fill in Type of work."));
  await page.run(`document.querySelector("select").value = "Design"`);
  await type("due", "2020-01-15");
  await click("Add job");
  await page.until(has("Late since 2020-01-15"));
  await click("Change");
  const ask = `document.querySelector(".ask form")`;
  assert.deepEqual(await page.run(`[${ask}.hidden, document.activeElement.value, ${ask}.querySelector('[data-field=due]').value]`), [false, "Logo", "2020-01-15"]);
  await page.shot("ask", 1280);
  await page.shot("ask-mobile", 390);
  await page.run(`${ask}.querySelector('[data-field=title]').value = "Logo and icons"`);
  // Someone else changes the same list while the form is open.
  const { version } = await view();
  await post("/create", { data: "Job", values: { title: "Shop", kind: "Code", due: "", price: "1" }, version });
  await page.until(has("Shop"));
  assert.equal(await page.run(`[...document.querySelectorAll(".ask form")].find((f) => !f.hidden).querySelector('[data-field=title]').value`), "Logo and icons");
  await page.run(`[...document.querySelectorAll(".ask form")].find((f) => !f.hidden).requestSubmit()`);
  await page.until(has("Logo and icons"));
  await page.until(`[...document.querySelectorAll(".ask form")].every((f) => f.hidden)`);
  assert.equal(await page.run("document.activeElement.textContent"), "Change");
});

test("a button in an inner list belongs to its outer record", async () => {
  writeFileSync(
    file,
    `app Nested
data Shelf { name: public Text }
data Book { shelf: public Shelf title: public Text lent: Bool = false }
screen S {
  form Shelf "Add shelf" form Book "Add book"
  list Shelf as place {
    text name
    list Book where shelf == place { text title if lent { text "Out" } button "Lend" { lent = true add Shelf { name = "{place.name} copy" } } }
  }
}
`,
  );
  await page.until(`document.title === "Nested"`);
  const send = async (path, body) => post(path, { ...body, version: (await view()).version });
  for (const name of ["Poems", "Maps"]) assert.equal((await send("/create", { data: "Shelf", values: { name } })).status, 204);
  assert.equal((await send("/create", { data: "Book", values: { shelf: "1", title: "Emma" } })).status, 204);
  await page.until(has("Emma"));
  const shelves = (await view()).screens[0].nodes.find((n) => n.kind === "list").items;
  const { action, id, outer } = shelves.find((i) => i.id === 1).nodes.at(-1).items[0].nodes.at(-1);
  assert.equal(outer, 1);
  // The page would never send these.
  for (const wrong of [2, 99, undefined, "1", { $gt: 0 }]) {
    assert.equal((await send("/act", { action, id, outer: wrong })).status, 409, JSON.stringify(wrong));
  }
  const groups = `[...document.querySelectorAll("button")].filter((b) => b.textContent === "Lend").map((b) => b.closest("[role=group]").ariaLabel).join()`;
  assert.equal(await page.run(groups), "Emma");
  await click("Lend");
  await page.until(has("Out"));
  await page.until(has("Poems copy"));
});

test("fields can be called what the browser calls parts of a form", async () => {
  writeFileSync(
    file,
    `app Names
data Family { children: public Int reset: public Text length: public Text }
screen S { form Family list Family { text "{children}/{reset}/{length}" button "Change" asks children, reset, length } }
`,
  );
  await page.until(`document.title === "Names"`);
  for (const [name, value] of [["children", "2"], ["reset", "a"], ["length", "b"]]) await type(name, value);
  await click("Add");
  await page.until(has("2/a/b"));
  await page.until(`document.querySelector('main > section > form [data-field="children"]').value === ""`);
  await click("Change");
  const ask = `document.querySelector(".ask form")`;
  assert.equal(await page.run(`[...${ask}.querySelectorAll("input")].map((i) => i.value).join()`), "2,a,b");
  await page.run(`${ask}.querySelector('[data-field="children"]').value = "3"`);
  await click("Save");
  await page.until(has("3/a/b"));
});
