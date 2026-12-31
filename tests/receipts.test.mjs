// Receipts for people without an account, against real servers: node --test tests/receipts.test.mjs
// D1, D2 and D3 in docs/niche.md.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { binary, loaded, root, start, state } from "./server.mjs";

const ADDRESS = "https://app.example.test";
const CODE = /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/;
const GONE = "The code is not right, or what you sent is no longer there.";
const APP = `app A
roles Board
data Signup as mine {
  day: public Choice("Saturday", "Sunday")
  name: Text
  phone: Text
  state: Choice("New", "Done") = "New"
  note: Text = ""
  seen by Board
  changed by Board
  receipt may change day, phone and cancel
  check phone != "0" "Write a real number."
  check count(Signup where day == mine.day) <= 2 "That day is full."
  keep 90 days
}
purpose P { reason "Needed for testing" uses Signup.name, Signup.phone, Signup.note who Board }
screen Out for P who anyone { form Signup list Signup { text day } }
screen In for P { list Signup { text name text phone text state text note
  button "Note" asks note { state = "Done" }
  button "Fix" asks phone
  button "Remove" { remove } } }`;

const SPACES = `app A
roles Boss
space Cup who anyone as Boss keep 30 days
data Cup { name: public Text }
data Signup { name: Text receipt may change name and cancel }
purpose P { reason "Needed for testing" uses Signup.name who Boss }
screen Out for P who anyone { form Signup list Cup { text name } }
screen In for P { list Signup { text name button "Remove" { remove } } }`;

const skimra = (...words) => {
  const { status, stdout, stderr } = spawnSync(binary, words, { encoding: "utf8" });
  assert.equal(status, 0, stdout + stderr);
  return stdout;
};

// The same server, given code that did not have to pass the compiler.
async function startWith(code, file) {
  const child = spawn(process.execPath, [join(root, "runtime", "server.mjs"), file.replace(/skim$/, "db"), "0", "quiet"]);
  let output = "";
  child.stderr.on("data", (data) => (output += data));
  child.stdin.write(`${JSON.stringify({ code })}\n`);
  const url = await new Promise((resolve, reject) => {
    child.once("close", () => reject(new Error(output)));
    child.stdout.on("data", (data) => {
      output += data;
      const found = output.match(/http:\/\/localhost:\d+/);
      if (found) resolve(found[0]);
    });
  });
  await loaded(url);
  return { url, stop: () => new Promise((done) => (child.once("close", done), child.kill())), output: () => output };
}

async function running(source, work) {
  const folder = mkdtempSync(join(tmpdir(), "skimra-receipts-"));
  const file = join(folder, "app.skim");
  writeFileSync(file, source);
  let app = await start(file);
  let said = "";
  const at = {
    folder,
    file,
    output: () => said + app.output(),
    async post(path, body, cookie = "") {
      const { version } = await state(app.url);
      const options = { method: "POST", headers: { origin: app.url, cookie }, body: JSON.stringify({ version, ...body }) };
      const response = await fetch(app.url + path, options);
      const text = await response.text();
      return { status: response.status, headers: response.headers, text, ...(text ? JSON.parse(text) : {}) };
    },
    view: (cookie = "", path = "") => state(app.url + path, cookie),
    async send(values, path = "") {
      const made = await at.post(`${path}/create`, { data: "Signup", values });
      assert.equal(made.status, 200, made.text);
      assert.match(made.receipt, CODE);
      return made.receipt;
    },
    async open(code, path = "") {
      const { fields, message } = await at.post(`${path}/receipt`, { code });
      return fields ? Object.fromEntries(fields.map((f) => [f.name, f.value])) : message;
    },
    change: async (code, values, more = {}) => (await at.post("/receipt/change", { code, values, ...more })).message ?? "",
    cancel: async (code, more = {}) => (await at.post("/receipt/cancel", { code, ...more })).message ?? "",
    async board() {
      const setup = skimra("user", file, "add", "bea", "Board").match(/#setup=(\S+)/)[1];
      const { headers } = await at.post("/setup", { code: setup, password: "correct horse battery" });
      at.cookie = headers.get("set-cookie").split(";")[0];
    },
    async rows() {
      const { screens, errors } = await at.view(at.cookie);
      assert.deepEqual(errors, []);
      const [list] = screens.find((s) => s.name === "In").nodes.filter((n) => n.kind === "list");
      return list.items.map((item) => ({
        id: item.id,
        texts: item.nodes.filter((n) => n.kind === "text").map((n) => n.value),
        actions: Object.fromEntries(item.nodes.filter((n) => n.action !== undefined).map((n) => [n.value, n.action])),
      }));
    },
    async press(name, label, values) {
      const row = (await at.rows()).find((r) => r.texts[0] === name);
      return (await at.post("/act", { action: row.actions[label], id: row.id, values }, at.cookie)).message ?? "";
    },
    async edit(next) {
      const before = (await at.view()).version;
      writeFileSync(file, next);
      while ((await at.view()).version === before) await new Promise((done) => setTimeout(done, 25));
      assert.deepEqual((await at.view()).errors, []);
    },
    async bypass(change) {
      const code = change(skimra("js", file));
      said += app.output();
      await app.stop();
      app = await startWith(code, file);
    },
  };
  try {
    await work(at);
  } finally {
    await app.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const EVA = { day: "Saturday", name: "Eva Ek", phone: "0701" };
const OLLE = { day: "Sunday", name: "Olle Lind", phone: "0702" };

// Every file that the app and its copies have made.
const files = (folder) =>
  readdirSync(folder, { recursive: true }).map((name) => join(folder, name)).filter((path) => statSync(path).isFile());

test("D1: each gets their own receipt, shown once and kept nowhere", () =>
  running(APP, async (at) => {
    const [eva, olle] = [await at.send(EVA), await at.send(OLLE)];
    assert.notEqual(eva, olle);
    assert.deepEqual([await at.open(eva), await at.open(olle)], [EVA, OLLE]);
    // People write it with or without the lines.
    assert.deepEqual(await at.open(` ${eva.toLowerCase().replaceAll("-", " ")} `), EVA);
    await at.board();
    await at.change(eva, { phone: "0" });
    await at.cancel(olle.replace(/.$/, "x"));
    skimra("backup", at.file);
    const pages = JSON.stringify([await at.view(), await at.view(at.cookie)]);
    const stored = files(at.folder).map((path) => readFileSync(path).toString("latin1")).join("");
    assert.ok(stored.includes("_receipts"));
    for (const code of [eva, olle].flatMap((c) => [c, c.replaceAll("-", ""), c.toLowerCase(), c.toLowerCase().replaceAll("-", "")])) {
      for (const [where, text] of Object.entries({ pages, stored, log: at.output() })) {
        assert.ok(!text.includes(code), `${code} is in ${where}`);
      }
    }
    assert.ok(!stored.includes("0701"), "and what they sent is not readable either");
  }));

test("D2: a receipt changes that record only, and only what may be changed", () =>
  running(APP, async (at) => {
    const [eva, olle] = [await at.send(EVA), await at.send(OLLE)];
    await at.board();
    assert.equal(await at.change(eva, { day: "Sunday", phone: "0799" }), "");
    assert.deepEqual([await at.open(eva), await at.open(olle)], [{ ...EVA, day: "Sunday", phone: "0799" }, OLLE]);
    for (const values of [{ name: "X" }, { state: "Done" }, { note: "X" }, { _id: "2" }, { phone: "1", name: "X" }]) {
      assert.equal(await at.change(eva, values), "The form contains an unknown field.", JSON.stringify(values));
    }
    // Naming another record does nothing.
    assert.equal(await at.change(eva, { phone: "0711" }, { id: 2, record: 2, data: "Signup" }), "");
    assert.deepEqual(await at.open(olle), OLLE);
    // Rules, choices and what is required hold, and nothing of a refused change is kept.
    assert.equal(await at.change(eva, { day: "Saturday", phone: "0" }), "Write a real number.");
    assert.match(await at.change(eva, { day: "Monday" }), /must be one of/);
    assert.equal(await at.change(eva, { phone: " " }), "Fill in phone.");
    assert.match(await at.change(eva, { phone: "1".repeat(1001) }), /too long/);
    await at.send({ ...EVA, name: "Siv" });
    await at.send({ ...EVA, name: "Tor" });
    assert.equal(await at.change(eva, { day: "Saturday" }), "That day is full.");
    for (const values of [null, "x", [], undefined]) assert.notEqual((await at.post("/receipt/change", { code: eva, values })).status, 500);
    assert.deepEqual(await at.open(eva), { day: "Sunday", name: "Eva Ek", phone: "0711" });
    // What the board writes for itself is not there, but what they correct is.
    assert.equal(await at.press("Eva Ek", "Note", { note: "Strange person" }), "");
    assert.equal(await at.press("Eva Ek", "Fix", { phone: "0755" }), "");
    const { text } = await at.post("/receipt", { code: eva });
    assert.ok(text.includes("0755") && !text.includes("Strange") && !text.includes("Done"), text);
  }));

test("D3: what is cancelled is gone, and the receipt opens nothing", () =>
  running(APP, async (at) => {
    const [eva, olle] = [await at.send(EVA), await at.send(OLLE)];
    await at.board();
    assert.equal(await at.cancel(eva, { id: 2 }), "");
    assert.deepEqual((await at.rows()).map((r) => r.texts[0]), ["Olle Lind"]);
    assert.equal(await at.press("Olle Lind", "Remove"), "");
    // The same answer for one that is cancelled, one that the board removed and one that never was.
    const answers = [];
    for (const code of [eva, olle, "K7QF-3MXW-9HPT", "", null, 7, {}, "x".repeat(5000)]) {
      for (const path of ["/receipt", "/receipt/change", "/receipt/cancel"]) {
        const { status, text } = await at.post(path, { code, values: { phone: "1" } });
        answers.push(`${status} ${text}`);
      }
    }
    assert.deepEqual([...new Set(answers)], [`401 ${JSON.stringify({ message: GONE, field: "code" })}`]);
    // A new record never gets the place of an old one.
    await at.send(EVA);
    assert.equal(await at.open(eva), GONE);
  }));

test("a new version of the app decides for receipts that are already out", () =>
  running(APP, async (at) => {
    const eva = await at.send(EVA);
    const old = (await at.view()).version;
    await at.edit(APP.replace("receipt may change day, phone and cancel", "receipt may change day"));
    assert.equal(await at.change(eva, { phone: "0799" }), "The form contains an unknown field.");
    assert.equal(await at.cancel(eva), "You cannot use this button.");
    assert.equal(await at.change(eva, { day: "Sunday" }, { version: old }), "The app has been updated. Try again.");
    assert.equal(await at.change(eva, { day: "Sunday" }), "");
    // A page for receipts that nobody has is not there at all.
    await at.edit(APP.replace("  receipt may change day, phone and cancel\n", ""));
    assert.equal((await at.view()).receipts, undefined);
    assert.equal((await at.post("/receipt", { code: eva })).status, 404);
    assert.equal((await at.post("/create", { data: "Signup", values: OLLE })).status, 204);
  }));

test("an old receipt never opens the record of somebody else, also when the data has been away", () =>
  running(APP, async (at) => {
    const eva = await at.send(EVA);
    await at.edit(`app A
roles Board
data Other { text: public Text }
screen In who Board { form Other list Other { text text } }`);
    assert.equal((await at.post("/receipt", { code: eva })).status, 404);
    await at.edit(APP);
    const olle = await at.send(OLLE);
    assert.deepEqual(await at.open(olle), OLLE);
    assert.notDeepEqual(await at.open(eva), OLLE);
  }));

test("without the compiler, the server still keeps a receipt to what was sent", () =>
  running(APP, async (at) => {
    const eva = await at.send(EVA);
    const olle = await at.send(OLLE);
    await at.board();
    await at.press("Eva Ek", "Note", { note: "Strange person" });
    await at.bypass((code) => {
      const given = 'receipt: {changes: ["day", "phone"], cancel: true}';
      assert.ok(code.includes(given));
      return code.replace(given, 'receipt: {changes: ["day", "phone", "state", "note", "_id"], cancel: true}');
    });
    for (const values of [{ note: "x" }, { state: "New" }, { _id: "2" }]) {
      assert.equal(await at.change(eva, values), "The form contains an unknown field.");
    }
    const { text } = await at.post("/receipt", { code: eva });
    assert.ok(text.includes("Eva Ek") && !text.includes("Strange") && !text.includes("state"), text);
    await at.bypass((code) => code.replace(", cancel: true}", ", cancel: 1}"));
    assert.equal(await at.cancel(eva), "You cannot use this button.");
    // A receipt never opens a way to the buttons or the lists for the board.
    assert.equal((await at.post("/act", { action: 2, id: 2, code: eva }, "")).status, 401);
    assert.deepEqual(await at.open(olle), OLLE);
  }));

test("in a space, a receipt belongs to that space and is not a code for a role", () =>
  running(SPACES, async (at) => {
    const made = [];
    for (const name of ["One", "Two"]) made.push(await at.post("/new", { values: { name } }));
    const [one, two] = made.map(({ id }) => `/s/${id}`);
    const code = await at.send({ name: "Eva" }, one);
    assert.deepEqual(await at.open(code, one), { name: "Eva" });
    assert.equal(await at.open(code, two), GONE);
    assert.equal((await at.post("/receipt", { code })).status, 404);
    assert.equal((await at.post(`${one}/enter`, { code })).status, 401);
    assert.equal((await at.post("/enter", { code })).status, 401);
    assert.equal(await at.open(made[0].code, one), GONE);
    assert.equal((await at.view("", one)).receipts, true);
    assert.equal((await at.post(`${one}/receipt/change`, { code, values: { name: "Eva Ek" } })).status, 204);
    assert.deepEqual(await at.open(code, one), { name: "Eva Ek" });
    skimra("backup", at.file);
    assert.equal((await at.post(`${one}/receipt/cancel`, { code })).status, 204);
    assert.equal(await at.open(code, one), GONE);
    const stored = files(at.folder).map((path) => readFileSync(path).toString("latin1")).join("").toUpperCase();
    assert.ok(!stored.includes(code) && !stored.includes(code.replaceAll("-", "")));
  }));

test("guessing is limited for each place, and a right guess does not show", () =>
  running(APP, async (at) => {
    const file = join(at.folder, "run.skim");
    writeFileSync(file, APP);
    const child = spawn(binary, ["run", file, "--port", "0", "--address", ADDRESS, "--cloudflare"]);
    try {
      const port = await new Promise((resolve, reject) => {
        let output = "";
        const read = (chunk) => {
          output += chunk;
          const found = output.match(/localhost:(\d+)[\s\S]*running at/);
          if (found) resolve(found[1]);
        };
        child.stdout.on("data", read);
        child.stderr.on("data", read);
        child.once("close", () => reject(new Error(output)));
      });
      const ask = (path, ip, body) =>
        new Promise((resolve, reject) => {
          const headers = { host: "app.example.test", origin: ADDRESS, "x-forwarded-proto": "https", "cf-connecting-ip": ip };
          const sent = http.request({ port, host: "127.0.0.1", path, method: body ? "POST" : "GET", headers }, (response) => {
            let text = "";
            response.on("data", (chunk) => {
              text += chunk;
              const seen = !body && text.match(/data: (\{.*"name":"A".*)\n\n/);
              if (seen) sent.destroy(), resolve(JSON.parse(seen[1]));
            });
            response.on("end", () => resolve({ status: response.statusCode, ...(text ? JSON.parse(text) : {}) }));
            response.on("error", () => {});
          });
          sent.on("error", reject);
          sent.end(body && JSON.stringify(body));
        });
      const { version } = await ask("/events", "198.51.100.9");
      const { receipt: code } = await ask("/create", "198.51.100.9", { data: "Signup", values: EVA, version });
      assert.match(code, CODE);
      const paths = ["/receipt", "/receipt/change", "/receipt/cancel"];
      for (let i = 0; i < 100; i++) {
        assert.equal((await ask(paths[i % 3], "198.51.100.1", { code: "guess", version })).status, 401);
      }
      for (const path of paths) assert.equal((await ask(path, "198.51.100.1", { code, version })).status, 429);
      // Others are not affected, but one receipt has a limit too. Cancelling is never refused for that.
      for (let i = 0; i < 60; i++) assert.equal((await ask("/receipt", "198.51.100.2", { code })).status, 200);
      assert.equal((await ask("/receipt", "198.51.100.2", { code })).status, 429);
      assert.equal((await ask("/receipt/cancel", "198.51.100.2", { code, version })).status, 204);
    } finally {
      await new Promise((done) => (child.once("close", done), child.kill()));
    }
  }));

// Who has a place follows from the turn, so a receipt must not be a way past those who already wait.
const LINE = `app A
roles Board
data Signup {
  day: public Choice("Saturday", "Sunday")
  name: Text
  receipt may change day, name and cancel
  places 1 for each day
  keep 90 days
}
purpose P { reason "Needed for testing" uses Signup.name who Board }
screen Out for P who anyone { form Signup }
screen In for P { list Signup { text name text "{waiting}" } }`;

test("whoever moves to another line with a receipt is last there", () =>
  running(LINE, async (at) => {
    await at.board();
    const line = async () => Object.fromEntries((await at.rows()).map(({ texts }) => texts));
    const eva = await at.send({ day: "Saturday", name: "Eva" });
    await at.send({ day: "Sunday", name: "Olle" });
    const siv = await at.send({ day: "Saturday", name: "Siv" });
    assert.deepEqual(await line(), { Eva: "0", Olle: "0", Siv: "1" });
    assert.equal(await at.change(eva, { day: "Sunday" }), "");
    assert.deepEqual(await line(), { Eva: "1", Olle: "0", Siv: "0" });
    // Something else in the record leaves the turn as it is.
    assert.equal(await at.change(siv, { name: "Siv Ek" }), "");
    assert.deepEqual(await line(), { Eva: "1", Olle: "0", "Siv Ek": "0" });
    // Another way to write the name of the data is still the same data.
    await at.edit(LINE.replaceAll("Signup", "SignUp"));
    assert.equal((await at.open(eva)).name, "Eva");
    assert.equal(await at.cancel(eva), "");
    assert.equal(await at.open(eva), GONE);
  }));
