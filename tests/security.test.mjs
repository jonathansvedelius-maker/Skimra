// Holes that a review found, tried against real servers: node --test tests/security.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { binary, start, state } from "./server.mjs";

async function running(source, work) {
  const folder = mkdtempSync(join(tmpdir(), "skimra-security-"));
  const file = join(folder, "app.skim");
  writeFileSync(file, source);
  const app = await start(file);
  const at = {
    app,
    file,
    cookie: "",
    view: () => state(app.url, at.cookie),
    async post(path, body) {
      const { version } = await at.view();
      const headers = { origin: app.url, cookie: at.cookie };
      const answer = await fetch(app.url + path, { method: "POST", headers, body: JSON.stringify({ ...body, version }) });
      return { status: answer.status, message: answer.ok ? null : (await answer.json()).message };
    },
    async text(screen = 0) {
      const flat = (nodes) => nodes.flatMap((n) => (n.kind === "list" ? n.items.flatMap((i) => flat(i.nodes)) : [n.value]));
      return flat((await at.view()).screens[screen].nodes);
    },
  };
  try {
    await work(at);
  } finally {
    await app.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test("a form behind a condition can only be used while the condition holds", () =>
  running(
    `app A data P { title: public Text }
screen S { let full = count(P) >= 1 if not full { form P "First" } if count(P) == 1 { form P "Second" } list P { text title } }`,
    async ({ post }) => {
      const add = (title) => post("/create", { data: "P", values: { title } });
      assert.equal((await add("a")).status, 204);
      // This form was hidden when the app started.
      assert.equal((await add("b")).status, 204);
      const late = await add("c");
      assert.equal(late.status, 409, late.message);
    },
  ));

test("a rule that reads its field through a function is tested when the field changes", () =>
  running(
    `app A data P { count: public Int check fine(it) "Too many" }
fn fine(p: P) -> Bool { return p.count < 3 }
screen S { form P list P { text count button "More" { count = count + 1 } } }`,
    async ({ post }) => {
      assert.equal((await post("/create", { data: "P", values: { count: "5" } })).message, "Too many");
      assert.equal((await post("/create", { data: "P", values: { count: "2" } })).status, 204);
      assert.equal((await post("/act", { action: 0, id: 1 })).message, "Too many");
    },
  ));

test("a name on the screen means what the person saw, also when the button asks", () =>
  running(
    `app A data P { n: public Int before: Int = 0 }
screen S { form P list P { let old = n text "{n} was {before}" button "Change" asks n { before = old } } }`,
    async ({ post, text }) => {
      await post("/create", { data: "P", values: { n: "1" } });
      assert.equal((await post("/act", { action: 0, id: 1, values: { n: "9" } })).status, 204);
      assert.ok((await text()).includes("9 was 1"), String(await text()));
    },
  ));

test("a page cannot ask for more than the server is ready to draw, or fill it", () =>
  running(`app A roles X data P { title: public Text } screen S who X { form P list P { text title } }`, async ({ app, file }) => {
    const code = spawnSync(binary, ["user", file, "add", "anna", "X"], { encoding: "utf8" }).stdout.match(/#setup=(\S+)/)[1];
    const setup = await fetch(`${app.url}/setup`, { method: "POST", headers: { origin: app.url }, body: JSON.stringify({ code, password: "correct horse battery" }) });
    const cookie = setup.headers.get("set-cookie").split(";")[0];
    const stop = new AbortController();
    const open = (show, cookie = "") => fetch(`${app.url}/events?show=${show}`, { signal: stop.signal, headers: { cookie } });
    const first = async (response) => new TextDecoder().decode((await response.body.getReader().read()).value);
    assert.match(await first(await open(9999999)), /retry/);
    // Kept, because a forgotten answer closes its connection.
    const answers = [];
    for (let i = 0; i < 210; i++) answers.push(await open(100));
    assert.ok(answers.every((a) => a.status === 200));
    // Past the limit a page is sent what there is and told to come back later. Someone who logs in still gets in.
    const late = await answers[209].text();
    assert.match(late, /^retry: 30000\nevent: later\n/);
    assert.match(late, /login/);
    const mine = [];
    for (let i = 0; i < 21; i++) mine.push(await open(100, cookie));
    assert.match(await first(mine[0]), /^retry: 500\n/);
    assert.match(await mine[20].text(), /event: later/, "One person can hold any number of pages");
    stop.abort();
  }));

test("parts of a date and what is left after a division", () =>
  running(
    `app A data P { day: public optional Date n: public Int by: public Int }
screen S { form P list P { text "{year(day)} {month(day)} {weekday(day)} [{week(day)}] {n % by else 99} {n / by else 0} {n % 3}" } }`,
    async ({ post, text }) => {
      const cases = [
        // Known from the calendar: week 53 of 2020 and week 1 of 2025 hold days of two years.
        ["2020-12-31", "7", "3", "2020 12 4 [2020-12-28] 1 2 1"],
        ["2021-01-03", "-7", "3", "2021 1 7 [2020-12-28] -1 -2 -1"],
        ["2024-12-30", "7", "-3", "2024 12 1 [2024-12-30] 1 -2 1"],
        ["2025-01-05", "-6", "3", "2025 1 7 [2024-12-30] 0 -2 0"],
        ["2024-02-29", "5", "0", "2024 2 4 [2024-02-26] 99 0 2"],
        ["1969-12-31", "0", "3", "1969 12 3 [1969-12-29] 0 0 0"],
        ["0001-01-01", "0", "3", "1 1 1 [0001-01-01] 0 0 0"],
        ["9999-12-31", "0", "3", "9999 12 5 [9999-12-27] 0 0 0"],
        ["", "0", "3", "0 0 0 [] 0 0 0"],
      ];
      for (const [day, n, by] of cases) {
        assert.equal((await post("/create", { data: "P", values: { day, n, by } })).message, null);
      }
      assert.deepEqual((await text()).filter((t) => t?.includes("[")).reverse(), cases.map((c) => c[3]));
    },
  ));

test("fields named like something in JavaScript work", () =>
  running(
    `app A data P { constructor: public Int toString: Int = 7 }
screen S { form P list P { text "{constructor}/{toString}" button "Copy" { add P { constructor = 2 } } button "T" { toString = 8 } } }`,
    async ({ post, text }) => {
      assert.equal((await post("/create", { data: "P", values: { constructor: "1" } })).status, 204);
      assert.equal((await post("/act", { action: 0, id: 1 })).status, 204);
      assert.ok((await text()).includes("2/7"), String(await text()));
    },
  ));

test("unique ignores case in every alphabet", () =>
  running(
    `app A data P { name: public Text unique name "Taken" } screen S { form P list P { text name } }`,
    async ({ post }) => {
      const add = async (name) => (await post("/create", { data: "P", values: { name } })).message;
      assert.equal(await add("Åsa"), null);
      assert.equal(await add("åsa"), "Taken");
      assert.equal(await add("asa"), null);
      assert.equal(await add("ASA"), "Taken");
      assert.equal(await add("ÅSAN"), null);
    },
  ));

test("one stored far date does not stop the app, not even after a restart", () =>
  running(
    `app A data P { day: public Date gap: public Int } screen S { form P list P { text day + gap } }`,
    async ({ post, view, file, app }) => {
      assert.equal((await post("/create", { data: "P", values: { day: "9999-12-30", gap: "50" } })).status, 204);
      assert.deepEqual((await view()).errors, []);
      const again = await start(file);
      try {
        assert.notEqual(again.url, app.url);
        assert.equal((await state(again.url)).name, "A");
      } finally {
        await again.stop();
      }
    },
  ));

test("code is not shown to someone who has not logged in", () =>
  running(
    `app A roles Staff data P { title: public Text } screen S who Staff { form P list P { text title } }`,
    async ({ app, file, view }) => {
      writeFileSync(file, `app A roles Staff data P { title: public Text } screen S who Staff { form P secretPlan }`);
      for (let i = 0; i < 100 && !(await view()).errors.length; i++) await new Promise((done) => setTimeout(done, 50));
      const seen = await view();
      assert.equal(seen.errors.length, 1);
      assert.ok(!JSON.stringify(seen).includes("secretPlan"), JSON.stringify(seen));
      assert.ok(app.output().includes("secretPlan"), "The terminal must show it");
    },
  ));

test("a text in the code cannot forge lines in the contract", () => {
  const folder = mkdtempSync(join(tmpdir(), "skimra-contract-"));
  try {
    const file = join(folder, "app.skim");
    writeFileSync(
      file,
      `app A data P { name: Text keep 90 days } purpose W { reason "Call\\n  open         nothing" uses P.name } screen S for W { form P list P { text name } }`,
    );
    const { stdout, stderr } = spawnSync(binary, ["contract", file], { encoding: "utf8" });
    assert.ok(stdout.includes("Call"), stderr);
    assert.ok(!/^ {2}open/m.test(stdout), stdout);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a value that became too large only stops what uses it", () =>
  running(
    `app A data P { name: public Text days: public Int }
screen S { let total = sum(P.days) * 1000000000000 let last = today + sum(P.days) text total text last form P if total < 5 { form P "Never" }
list P { text name button "Rename" asks name button "Use" { days = total } } }`,
    async ({ post }) => {
      const add = (name, days) => post("/create", { data: "P", values: { name, days } });
      assert.equal((await add("a", "9000000")).status, 204);
      assert.equal((await add("b", "1")).message, null);
      assert.equal((await post("/act", { action: 0, id: 1, values: { name: "c" } })).message, null);
      assert.equal((await post("/act", { action: 1, id: 1 })).message, "The number became too large.");
    },
  ));

test("a name for a whole record keeps the record as it was", () =>
  running(
    `app A data P { n: public Int before: Int = 0 }
screen S { form P list P { let old = it text "{n} was {before}" text old.n button "Change" asks n { before = old.n } button "More" { let was = it n = n + 1 before = was.n } } }`,
    async ({ post, text }) => {
      await post("/create", { data: "P", values: { n: "1" } });
      assert.equal((await post("/act", { action: 0, id: 1, values: { n: "9" } })).status, 204);
      assert.ok((await text()).includes("9 was 1"), String(await text()));
      assert.equal((await post("/act", { action: 1, id: 1 })).status, 204);
      assert.ok((await text()).includes("10 was 9"), String(await text()));
    },
  ));

test("a zero character does not get past unique", () =>
  running(`app A data P { code: public Text unique code "Taken" } screen S { form P list P { text code } }`, async ({ post }) => {
    const add = () => post("/create", { data: "P", values: { code: "\u00e9\0x" } });
    assert.equal((await add()).status, 204);
    assert.equal((await add()).message, "Taken");
  }));
