// The same app with Skimra's page and with one that somebody else has drawn. Every such page takes the same steps:
// `node --test tests/angular.e2e.mjs` and `node --test tests/react.e2e.mjs`.
// Needs `npm install` and `npm run build` in the folder of the page, and is skipped without them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { binary, close, file, has, open, page, post, url, view } from "./browser.mjs";
import { root } from "./server.mjs";

const app = readFileSync(join(root, "examples", "angular", "courses.skim"), "utf8");
const password = "correct horse battery";
const cookies = {};

// A page hears of what is typed, and not of what a script puts there.
const fill = (id, value) =>
  page.run(`(() => {
    const field = document.getElementById(${JSON.stringify(id)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event(field.localName === "select" ? "change" : "input", { bubbles: true }));
  })()`);
const press = (label) => page.run(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).click()`);
const nodes = async (name) => (await view(cookies[name])).screens.flatMap((s) => s.nodes);
const send = async (name, path, body) => {
  const { version } = await view(cookies[name]);
  const answer = await post(path, { ...body, version }, { cookie: cookies[name] });
  assert.equal(answer.status, 204);
};
const logIn = async (name) => {
  await page.until(has("Logga in för att"));
  await fill("login-name", name);
  await fill("login-password", password);
  await press("Logga in");
};

export function trial(name) {
  const site = join(root, "examples", name, "dist");
  const skip = !existsSync(join(site, "index.html")) && `examples/${name} is not built`;

  before(async () => {
    if (skip) return;
    await open(app, "Logga in", "--site", site);
    for (const [who, role] of [["anna", "Participant"], ["bo", "Participant"], ["lena", "Leader"], ["olle", "Office"]]) {
      const { stdout } = spawnSync(binary, ["user", file, "add", who, role], { encoding: "utf8" });
      const answer = await post("/setup", { code: stdout.match(/#setup=(\S+)/)[1], password });
      cookies[who] = answer.headers.get("set-cookie").split(";")[0];
    }
    const form = (await nodes("olle")).find((n) => n.kind === "form");
    const lists = (await view(cookies.olle)).lists;
    const leader = lists[form.fields.find((f) => f.name === "leader").choices].find((c) => c.label === "lena").value;
    await send("olle", "/create", { data: "Course", values: { name: "Keramik", leader, starts: "2027-02-01", seats: "1" } });
  });
  after(() => (skip ? undefined : close()));

  test("a wrong password is told, and a right one shows the courses", { skip }, async () => {
    await fill("login-name", "anna");
    await fill("login-password", "wrong password");
    await press("Logga in");
    await page.until(`document.querySelector('[role="alert"]') !== null`);
    await page.shot(`${name}-login`, 390);
    await logIn("anna");
    await page.until(has("Keramik"));
    await page.shot(`${name}-empty`, 1280);
  });

  test("what is done on one page shows on the other", { skip }, async () => {
    const course = await page.run(`[...document.querySelectorAll("#entry-course option")].find((o) => o.textContent.includes("Keramik")).value`);
    await fill("entry-course", course);
    await fill("entry-wish", "Vid fönstret");
    await press("Anmäl mig");
    await page.until(has("Du har plats"));
    // Bo sees it on Skimra's own page, but not what Anna wished for.
    assert.match(JSON.stringify(await nodes("bo")), /1 av 1 platser/);
    assert.ok(!JSON.stringify(await nodes("bo")).includes("fönstret"));
    // Bo signs up there, and Anna's page changes by itself.
    await send("bo", "/create", { data: "Entry", values: { course, wish: "" } });
    await page.until(has("1 i kö"));
    await page.shot(`${name}-signed-up`, 1280);
    await page.shot(`${name}-signed-up-phone`, 390);
    // What the server refuses is told at the form, and nothing is saved.
    await fill("entry-course", course);
    await press("Anmäl mig");
    await page.until(`document.querySelector("#signup-error")?.textContent.includes("Du har redan en anmälan")`);
    await page.shot(`${name}-refused-phone`, 390);
    await press("Avboka");
    await press("Bekräfta avbokning");
    await page.until(has("Du har inte anmält dig"));
    assert.match(JSON.stringify(await nodes("bo")), /Du har plats/);
  });

  test("a leader works with their group", { skip }, async () => {
    const begin = (await nodes("olle")).find((n) => n.kind === "list").items[0].nodes.find((n) => n.value === "Starta kursen");
    await send("olle", "/act", { action: begin.action, id: begin.id });
    await press("Logga ut");
    await logIn("lena");
    await page.until(has("Kurser du leder"));
    await page.until(has("bo"));
    assert.equal(await page.run(has("Du är utloggad.")), false);
    await page.shot(`${name}-leader-phone`, 390);
    await press("Genomförd");
    await page.until(has("Markerad som genomförd."));
    assert.match(JSON.stringify(await nodes("bo")), /Genomförd/);
  });

  test("nothing is drawn from a server of another version", { skip }, async () => {
    await press("Logga ut");
    await page.until(has("Logga in för att"));
    await page.run(`(() => {
      const Real = EventSource;
      window.EventSource = class extends Real {
        addEventListener(name, hear) {
          const other = (event) => hear(new MessageEvent(name, { data: event.data.replace(/"contract":"[^"]+"/, '"contract":"other"') }));
          super.addEventListener(name, name === "message" ? other : hear);
        }
      };
    })()`);
    await logIn("lena");
    await page.until(has("Sidan behöver laddas om"));
    assert.equal(await page.run(has("Keramik")), false);
  });

  test("Skimra's own page is beside it, for the same person", { skip }, async () => {
    await page.send("Page.navigate", { url: `${url}/skimra` });
    await page.until(has("Kurser du leder"));
    await page.until(has("Genomförd"));
    await page.shot("skimra-leader", 1280);
  });
}
