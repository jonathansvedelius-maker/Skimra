// Looks for protected values that get out, in random programs from examples/leaks.rs.
// node tests/leaks.mjs 2000 1   (how many, and a seed that gives other programs)
// node tests/leaks.mjs 2000 1 7   (only the program with that number, which is printed when something is found)
// node tests/leaks.mjs 2000 1 --own   (the same demand on programs with accounts that do not say whose the records are)
//
// Each program runs in two servers. The same buttons are pressed in both and the same values are filled in,
// except in one protected field, and there only when one of the people, the author, fills it in. Every screen
// that may not use that field must then look the same in both for everyone, answer the same, and the log must
// be the same. If something differs, the field has got out.
//
// A third of the programs have no login. Half have roles: Anna and Bo are Staff, Cecilia is Boss, and one
// person has not logged in. There `me` is looked for too: Anna and Bo change places in the second server, in
// everything they do, and screens without a purpose must look the same. The rest have spaces: a Boss who
// starts one, two Staff who come in with a code, one without a code, and another space beside it that must
// not notice anything. In all of them people also send what their own pages do not show, which must be refused.
//
// Covered besides that: `who anyone` with and without a form, buttons for one role, functions with several
// values, `as` in rules and sums that calculate.
//
// Whoever sends a form without a login and gets a receipt is one more to look for. After everything that happens
// the receipts are opened in both servers, and must show the same, except the field itself where that person or a
// role has filled it in for that very record. The receipts are also used to change and cancel. What nobody types
// in, and only `seen by` protects, is looked for by pressing another of two buttons in the second server.
//
// In half of the programs, some or all of the screens are apis. In a space they are those of that space, and what
// the space beside gives through them is compared too. What each person gets from /api/events is compared like the
// screens after everything that happens, and read once more from /api, also with only a few records in each list,
// so that there are more. The buttons and forms there are sent through /api. An api that is for somebody else must
// be refused.
//
// Programs that the check stops are run too, and some where the server is made to let people in where they
// should not be. If none of those leaked, the search would be worth nothing.
//
// In a third of the programs with roles every record belongs to a person. There, what Anna fills in may not
// reach Bo, who has the same role. Without owners everyone with the same role sees the same records, which is
// only counted. A program that the check stops because of whose a record is runs twice: once in a server that
// does not look at it either, where the leak has to be seen, and once in the ordinary server, which must keep
// the record from others on its own.
//
// Not covered: `me` that ends up on a screen with a purpose, `= me` in an open field, `to log`, terms, what
// the front page shows, codes and passwords, the server's own limits, and how long something takes. A button
// on a screen that may use the field can be refused because of it. That is a known limitation, so such a run
// ends there.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { Agent, request } from "node:http";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { read, root, sender } from "./server.mjs";

const given = process.argv.slice(2);
const flags = given.filter((word) => word.startsWith("--"));
if (flags.some((flag) => flag !== "--own")) throw new Error(`There is no ${flags.join(" ")}, only --own.`);
const strict = flags.includes("--own");
const [count = 400, seed = 1, only] = given.filter((word) => !word.startsWith("--")).map(Number);
const WORKERS = Math.min(8, Math.max(2, Math.floor(availableParallelism() / 2)));
const TURNS = 30;
const FIELDS_EACH = 2;
// In a stopped program one leak is enough to see, and those that are not seen are tried again with other fields.
const FIELDS_STOPPED = 3;
// So many leaks of one kind show well enough that the search finds them.
const ENOUGH = 5;
const enough = (kind) => (kind.endsWith(IN_API) ? ENOUGH_IN_API : KINDS.includes(kind) ? ENOUGH : 3);
// A server keeps the data of every program it has had, so it is replaced now and then.
const PROGRAMS_EACH = 60;
// Every kind of protection has to be seen leaking when it is ignored.
const KINDS = ["P001", "P002", "P003", "P004", "P005", "P006", "P007", "P015", "P016", "P018", "P030", "P031", "P032", "P040", "E074"];
// What the server also stops, without trusting the check.
const LOCKED = ["P015", "P016"];
const NEW = ["roles", "owners", "space", "me", "anyone", "button who", "several values", "as in rules", "sum that calculates", "keep", "decimals", "has", "least, most or average"];
// Counted, but not demanded: who took a step is looked for with everything else about `me`.
const HISTORY = "history with person";
// What has to be seen leaking through an api too. It is seldom written there, so fewer are enough.
const IN_API = " in an api";
const ENOUGH_IN_API = 2;
// So few records in a list that some are left.
const FEW = 2;
// /api is read after so many turns, and last.
const ASKED = 10;
// The server allows so much in an hour, and is replaced before that.
const MAX_STARTED = 50;
const MAX_SENT = 85;
// A kind that has not been seen leaking is tried again so many times: every other time in new programs, and
// otherwise with other choices in those there are.
const ROUNDS = 20;
// So many times a person without a login sends something in one run.
const SENT_EACH = 10;
// A receipt can be used 60 times in an hour, and is also opened after each turn.
const MAX_USED = 55;

// Names that the programs also compare with and fill in.
const PEOPLE = [
  { name: "Anna", role: "Staff" },
  { name: "Bo", role: "Staff" },
  { name: "Cecilia", role: "Boss" },
  { name: "someone without a login", role: null },
];
// Mistakes that a server could make, made on purpose in programs that are otherwise right.
const HOLES = {
  "a screen for another role": {
    fits: (program) => screensOf(program).some((screen) => !screen.anyone && screen.who.length === 1),
    made: "for (const screen of next.screens) screen.who = next.roles;",
  },
  "a button for another role": {
    fits: (program) => program.features.includes("button who"),
    made: "for (const action of next.actions) action.who = [];",
  },
  "a screen without a login": {
    fits: (program) => program.mode !== "open",
    made: "next.screens.find((screen) => !screen.anyone).anyone = true;",
  },
  "another space": { fits: (program) => program.mode === "space", same: true },
};
// The same mistakes, in programs where all there is to see is apis.
for (const [kind, { fits, made }] of Object.entries(HOLES).filter(([, { made }]) => made)) {
  HOLES[`${kind} (only apis)`] = { fits: (program) => screensOf(program).every(({ api }) => api) && fits(program), made };
}
const UNLOCKED = { made: "for (const data of next.data) data.seen = data.changed = null;" };
const HOLES_EACH = 8;
const screensOf = (program) => Object.values(program.screens);

const VALUES = {
  Text: ["Anna", "Bo", "Cecilia"],
  Int: ["0", "1", "2", "3"],
  Bool: [true, false],
  Date: ["2026-12-01", "2026-12-02", "2030-05-05"],
  Time: ["09:00", "12:30", "18:00"],
  Decimal: ["0.50", "1", "2.50"],
  Choices: [[], ["Low"], ["High"], ["Low", "High"]],
};

function dice(start) {
  let value = start >>> 0;
  return (sides) => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return Math.floor((value / 2 ** 32) * sides);
  };
}

async function programs(from) {
  const child = spawn("cargo", ["run", "--release", "--quiet", "--example", "leaks", "--", String(count), String(from)], { cwd: root });
  let made = "";
  let said = "";
  child.stdout.setEncoding("utf8").on("data", (data) => (made += data));
  child.stderr.setEncoding("utf8").on("data", (data) => (said += data));
  const code = await new Promise((done) => child.once("close", done));
  if (code !== 0) throw new Error(`No programs were made: ${said.slice(-2000)}`);
  return made.trim().split("\n").map((line) => ({ ...JSON.parse(line), from }));
}

// Nothing here has to survive a power cut, and waiting for the disk took most of the time.
// A list can also be asked for with only a few records, which otherwise takes more than a hundred to try.
const NO_WAIT = `data:text/javascript,${encodeURIComponent(`
  import { registerHooks } from "node:module";
  import { DatabaseSync } from "node:sqlite";
  registerHooks({
    load(url, context, next) {
      const loaded = next(url, context);
      if (!url.endsWith("/runtime/server.mjs")) return loaded;
      const source = String(loaded.source);
      const changed = source.replace("const STEPS = [PAGE,", "const STEPS = [${FEW}, PAGE,");
      if (changed === source) throw new Error("The steps of a list are written in another way.");
      // Only in these synthetic programs, compare the dry-run payloads after commit.
      const observed = changed.replace("lines.push({ receiver: name })", "lines.push({ receiver: JSON.stringify(pairs) })");
      if (observed === changed) throw new Error("Cannot observe outgoing messages.");
      // A day that the search moves, and the removal that the server otherwise does by itself every hour.
      const moved = observed
        .replaceAll("const at = new Date();", "const at = new Date(Date.now() + (globalThis.skimraAhead ?? 0));")
        .replace('input.on("line", (line) => receive(JSON.parse(line)));', \`input.on("line", async (line) => {
          const message = JSON.parse(line);
          if (message.ahead === undefined) return receive(message);
          globalThis.skimraAhead = message.ahead * DAY;
          // The minute that turns here must not draw a page with only some of them gone.
          globalThis.skimraQuiet = true;
          await removeOver();
          globalThis.skimraQuiet = false;
          drawnAt = moment();
          broadcast();
          console.log("swept");
        });\`);
      const quiet = moved.replace(/^function broadcast\\(.*\\{$/m, "$& if (globalThis.skimraQuiet) return;");
      if (quiet === moved || !moved.includes("swept") || !moved.includes("globalThis.skimraAhead ?? 0")) {
        throw new Error("The clock or the input is written in another way.");
      }
      return { ...loaded, source: quiet };
    },
  });
  const { exec } = DatabaseSync.prototype;
  DatabaseSync.prototype.exec = function (sql) { return exec.call(this, sql.replace("synchronous = FULL", "synchronous = OFF")); };
`)}`;

// What an api gives, in the form of a screen. The buttons get back the texts that examples/leaks.rs named them after.
function asScreen(api, given) {
  const nodesOf = (entry, before, id, outer) =>
    Object.entries(entry).flatMap(([name, value]) => {
      if (name === "id" && before) return [];
      const path = before + name;
      if (value === null || typeof value !== "object") return { kind: "value", name, given: value };
      if (value.items) {
        const items = value.items.map((item) => ({ id: item.id, nodes: nodesOf(item, `${path}.`, item.id, id) }));
        return { kind: "list", name, more: value.more, items };
      }
      const sent = { api, path, action: `${api} ${path}` };
      if (value.fields) return { ...value, ...sent, kind: "form", data: name.split("_")[1] };
      const text = name[0].toUpperCase() + name.slice(1).replaceAll("_", " ");
      return { ...value, ...sent, kind: value.asks ? "ask" : "button", value: text, id, outer, fields: value.asks ?? [] };
    });
  return { name: api, nodes: nodesOf(given, "", null, null) };
}
const screensIn = (raw) => Object.entries(JSON.parse(raw).data).map(([api, given]) => asScreen(api, given));

const LOST = "A page lost its connection";

// One open page, or a stream of the apis with these names. What it is sent is only read when something has to be
// looked at.
function open(url, cookie = "", apis = null) {
  const waiting = new Set();
  let text = "";
  let parsed = null;
  // Why nothing more comes. Without it the search would wait for ever.
  let lost = "";
  const wake = () => {
    for (const next of waiting) next();
    waiting.clear();
  };
  const lose = (why) => {
    lost ||= String(why);
    wake();
  };
  const seat = {
    cookie,
    // A stream of a space that has been removed.
    ended: false,
    raw: "",
    count: 0,
    // What the same person gets from the apis, if there are any.
    side: null,
    get state() {
      return (parsed ??= read(seat.raw));
    },
    // Everything the person sees, in the form of screens.
    get screens() {
      return seat.side && !seat.side.ended ? [...seat.state.screens, ...seat.side.given] : seat.state.screens;
    },
    get given() {
      return (parsed ??= screensIn(seat.raw));
    },
    // The screens and what can be chosen in them, without what differs between two servers.
    get tail() {
      const from = seat.raw.indexOf(',"lists":');
      return from < 0 ? "" : seat.raw.slice(from) + (seat.side?.raw ?? "") + (seat.side?.ended ?? "");
    },
    async until(done) {
      while (!done()) {
        if (lost) throw new Error(`${LOST}: ${lost}`);
        await new Promise((next) => waiting.add(next));
      }
    },
    // Streams of apis are opened for each program. Without waiting for an answer they do not use up the ports.
    close: () => (apis && stream.socket ? stream.socket.resetAndDestroy() : stream.destroy()),
  };
  const stream = request(url + (apis ? `/api/events?of=${apis}` : "/events"), { headers: { cookie } }, (response) => {
    response.setEncoding("utf8");
    response.on("data", (chunk) => {
      const parts = (text + chunk).split("\n\n");
      text = parts.pop();
      const messages = parts.filter((part) => part.includes("data: {"));
      if (!messages.length) return;
      const last = messages.at(-1);
      [seat.raw, parsed] = [last.slice(last.indexOf("data: {") + 6), null];
      seat.count += messages.length;
      wake();
    });
    // The server ends a stream of the apis when its space is removed. Anything else that ends one is lost.
    response.on("end", () => {
      if (!apis || !/\/s\/[a-z0-9]{8}$/.test(url)) return;
      seat.ended = true;
      wake();
    });
    response.on("error", lose);
    response.on("close", () => seat.ended || lose("it was closed"));
  });
  stream.on("error", lose);
  stream.end();
  return seat;
}

async function serve(folder, name) {
  const path = join(folder, `${name}.db`);
  const child = spawn(process.execPath, ["--import", NO_WAIT, join(root, "runtime", "server.mjs"), path, "0", "quiet"]);
  let output = "";
  child.stdin.on("error", () => {});
  child.stderr.on("data", (data) => (output += data));
  const url = await new Promise((resolve, reject) => {
    child.once("close", () => reject(new Error(`Did not start: ${output}`)));
    child.stdout.on("data", (data) => {
      output += data;
      const found = output.match(/http:\/\/localhost:\d+/);
      // By its number, or the name is looked up for every connection.
      if (found) resolve(found[0].replace("localhost", "127.0.0.1"));
    });
  });
  // Sessions are put straight into the database. To make passwords would take longer than everything else.
  const db = new DatabaseSync(path, { timeout: 5000 });
  db.exec("PRAGMA synchronous = OFF");
  const cookieOf = (token) => `skimra_${new URL(url).port}=${token}`;
  const cookies = PEOPLE.map(({ name: person, role }) => {
    if (!role) return "";
    const token = randomBytes(32).toString("base64url");
    const hidden = createHash("sha256").update(token).digest();
    db.prepare("INSERT INTO _sessions VALUES (?, ?, ?)").run(hidden, person, Date.now() + 1e10);
    return cookieOf(token);
  });
  const everyone = cookies.map((cookie) => open(url, cookie));
  const post = sender(url);
  const agent = new Agent({ keepAlive: true, maxSockets: PEOPLE.length });
  let version = "";
  // The pages that are looked at now, one for each person.
  let seats = [everyone.at(-1)];
  let base = "";
  // Who there is now, which is only written when it changes.
  let there = "open";
  const send = (to, body, cookie) => post(to, { ...body, version }, cookie);
  const streams = () => seats.flatMap((seat) => (seat.side ? [seat, seat.side] : [seat]));
  const got = (cookie) => cookie.headers["set-cookie"][0].split(";")[0];
  let ahead = 0;
  const swept = () => output.split("swept").length;
  // The streams of apis, beside the pages that are looked at.
  const listen = async (apis) => {
    for (const [index, seat] of seats.entries()) {
      if (apis[index]?.length) seat.side = open(url + base, seat.cookie, apis[index]);
    }
    await Promise.all(seats.map(({ side }) => side?.until(() => side.raw)));
  };
  const read = (path, cookie) =>
    new Promise((resolve, reject) => {
      const asked = request(url + path, { agent, headers: { cookie } }, (response) => {
        let text = "";
        response.setEncoding("utf8").on("data", (chunk) => (text += chunk));
        response.on("end", () => resolve({ status: response.statusCode, text }));
      });
      asked.on("error", reject);
      asked.end();
    });
  const server = {
    // The codes that the program has given out.
    codes: [],
    // Lets so many days go by, and waits until what is over is gone and every page has been told.
    async later(days, told = streams()) {
      ahead = days;
      const before = told.map((seat) => seat.count);
      const times = swept();
      child.stdin.write(`${JSON.stringify({ ahead: days })}\n`);
      await Promise.all(told.map((seat, index) => seat.until(() => seat.count > before[index])));
      for (let i = 0; swept() === times; i++) {
        if (i > 1000) throw new Error("Nothing was removed.");
        await new Promise((next) => setTimeout(next, 5));
      }
    },
    sent: 0,
    started: 0,
    get seats() {
      return seats;
    },
    outgoing: () => output.split("\n").filter((line) => line.startsWith("Would send to ")),
    logged: () => output.split("\n").filter((line) => line.startsWith("log: ")),
    internal: () => output.match(/Internal error.*/)?.[0],
    forget: () => ([output, server.codes] = ["", []]),
    // `mode` says who there is, and `apis` which names each of them may ask for. Returns the errors.
    async load(code, mode, apis = []) {
      server.leave();
      // The pages from before are closed, so nothing is waited for on them.
      if (ahead) await server.later(0, []);
      if (there === "space") for (const table of ["_visits", "_keys", "_spaces"]) db.exec(`DELETE FROM ${table}`);
      if (there === "roles" && mode !== "roles") db.exec("DELETE FROM _users");
      if (mode === "roles" && there !== "roles") {
        for (const { name: person, role } of PEOPLE.filter((p) => p.role)) {
          db.prepare("INSERT INTO _users (name, role) VALUES (?, ?)").run(person, role);
          db.prepare("INSERT OR IGNORE INTO _people (name) VALUES (?)").run(person);
        }
      }
      there = mode;
      seats = mode === "roles" ? everyone : [everyone.at(-1)];
      await Promise.all(seats.map((seat) => seat.until(() => seat.raw)));
      if (!version) version = seats[0].state.version;
      // Those who have got or lost a role can be told so first, and then the version is still the old one.
      const before = seats.map((seat) => seat.count);
      const old = `{"version":"${version}"`;
      const news = (seat) => !seat.raw.startsWith(old) || !seat.raw.includes('"errors":[]');
      child.stdin.write(`${JSON.stringify({ code })}\n`);
      await Promise.all(seats.map((seat, index) => seat.until(() => seat.count > before[index] && news(seat))));
      version = seats[0].state.version;
      const { errors } = seats[0].state;
      if (errors.length) return errors;
      // In a space there is nothing to ask for before one is started.
      if (mode !== "space") await listen(apis);
      return errors;
    },
    // Starts a space and lets everyone in. Returns what went wrong.
    async begin(values, apis = []) {
      server.started += 2;
      const made = await send("/new", { values }, "");
      if (made.status !== 200) return `${made.status} ${made.text}`;
      const { id } = JSON.parse(made.text);
      const boss = got(made);
      const { code } = JSON.parse((await send(`/s/${id}/code`, { role: "Staff" }, boss)).text);
      const staff = [];
      for (let i = 0; i < 2; i++) staff.push(got(await send(`/s/${id}/enter`, { code }, "")));
      base = `/s/${id}`;
      seats = [...staff, boss, ""].map((cookie) => open(url + base, cookie));
      await Promise.all(seats.map((seat) => seat.until(() => seat.raw)));
      await listen(apis);
    },
    // The space beside: what its own Boss sees, and what someone from this one sees and can do there.
    async beside(values, same, apis = []) {
      const made = await send("/new", { values }, "");
      if (made.status !== 200) return { failed: made.text };
      const place = same ? base : `/s/${JSON.parse(made.text).id}`;
      const pages = [open(url + place, same ? seats[2].cookie : got(made)), open(url + place, seats[2].cookie)];
      await Promise.all(pages.map((page) => page.until(() => page.raw)));
      const [own, stranger] = pages;
      const answer = await send(`${place}/act`, { action: 0, id: 1 }, seats[2].cookie);
      const seen = { own: own.tail, let: stranger.state.user !== null || answer.status !== 401 };
      // The same through the apis: its Boss gets only what is there, and someone from this one is a stranger.
      if (apis[2]?.length) {
        const mine = await read(`${place}/api?of=${apis[2]}`, same ? seats[2].cookie : got(made));
        const theirs = await read(`${place}/api?of=${apis[2]}`, seats[2].cookie);
        seen.own += mine.text;
        // What is for anyone is given to anyone, and who is asking is then nobody.
        seen.let ||= theirs.status === 200 && !theirs.text.includes('"user":null');
      }
      for (const page of pages) page.close();
      return seen;
    },
    async send(who, path, body) {
      const told = streams();
      const before = told.map((seat) => seat.count);
      const { status, text } = await post(base + path, path === "/api" ? body : { ...body, version }, seats[who].cookie);
      if (!seats[who].cookie && (path === "/create" || path === "/api")) server.sent += 1;
      const { receipt } = status === 200 ? JSON.parse(text) : {};
      if (receipt) server.codes.push(receipt);
      if (status === 204 || receipt) {
        await Promise.all(told.map((seat, index) => seat.until(() => seat.count > before[index] || seat.ended)));
      }
      return receipt ? "200" : `${status} ${text}`;
    },
    // One answer from /api instead of a stream.
    ask: (who, apis, show = "") => read(`${base}/api?of=${apis}${show && `&show=${show}`}`, seats[who].cookie),
    // What one of the receipts shows.
    async held(index) {
      const { status, text } = await send(`${base}/receipt`, { code: server.codes[index] }, "");
      // It answers 404 when the whole space is gone.
      if (status !== 200 && status !== 401 && !(base && status === 404)) throw new Error(`A receipt cannot be opened: ${status} ${text}`);
      return { raw: `${status} ${text}`, fields: status === 200 ? JSON.parse(text).fields : null };
    },
    leave() {
      for (const seat of seats) {
        seat.side?.close();
        seat.side = null;
      }
      if (base) for (const seat of seats) seat.close();
      base = "";
    },
    stop() {
      server.leave();
      for (const seat of everyone) seat.close();
      post.close();
      agent.destroy();
      db.close();
      return new Promise((done) => {
        child.once("close", done);
        child.kill();
      });
    },
  };
  await server.load('return {name: "Empty", label: "Empty", language: "en", theme: {}, roles: [], data: [], screens: [], actions: [], forms: []}', "open");
  return server;
}

// Everything that can be sent from a screen, with a key that finds the same thing in the other server.
function ways(screen) {
  const found = new Map();
  const walk = (nodes) => {
    for (const node of nodes) {
      if (node.kind === "form") found.set(node.api ? `form ${node.action}` : `form ${node.data}`, node);
      if (node.kind === "button" || node.kind === "ask") found.set(`${node.action} ${node.id} ${node.outer}`, node);
      for (const item of node.items ?? []) walk(item.nodes);
    }
  };
  walk(screen.nodes);
  return found;
}

// The same values for both, except in the field that is looked for. `field` is null when someone else fills it in.
function fill(fields, others, field, roll) {
  const values = [{}, {}];
  let differs = false;
  for (const [index, asked] of fields.entries()) {
    // Sorted, because the order they are shown in can follow a protected text.
    const choices = (list) => list.map((c) => c.value).sort();
    let pool = VALUES[asked.type];
    if (asked.type !== "Choices" && (asked.choices?.length || asked.type === "Record" || asked.type === "Choice")) {
      const [mine, there] = [choices(asked.choices), choices(others[index].choices)];
      pool = mine.filter((value) => there.includes(value));
      // What can be chosen may depend on the field. Then the person takes what is there.
      if (mine.length && there.length && mine.join() !== there.join() && roll(2) === 0) {
        const place = roll(6);
        values[0][asked.name] = mine[place % mine.length];
        values[1][asked.name] = there[place % there.length];
        continue;
      }
    }
    if (asked.optional && roll(3) === 0) pool = [""];
    if (!pool?.length) return null;
    const first = roll(pool.length);
    const second = asked.name === field && pool.length > 1 ? (first + 1 + roll(pool.length - 1)) % pool.length : first;
    values[0][asked.name] = pool[first];
    values[1][asked.name] = pool[second];
    if (first !== second) differs = true;
  }
  return { values, differs };
}

// Everything that a person can send from the page they see.
function sendable(server, who) {
  return server.seats[who].screens.map((screen) => [screen.name, ways(screen)]);
}

// Whether a button is in the piece that the check has stopped, by its text or by what an api calls it.
const stoppedAt = ({ piece }, text) => piece.includes(`"${text}"`) || piece.includes(`${text?.toLowerCase().replaceAll(" ", "_")}: button`);

// What a page shows although it is not for this person.
function stray(program, seat, role) {
  const drawn = seat.state.screens.find(({ name }) => program.screens[name].api);
  if (drawn) return `the api ${drawn.name} on a page`;
  if (program.mode === "open") return;
  const shown = seat.screens;
  const wrong = shown.find(({ name }) => {
    const { anyone, who } = program.screens[name];
    return !anyone && !who.includes(role);
  });
  if (wrong) return `the screen ${wrong.name}`;
  for (const screen of shown) {
    for (const { value } of ways(screen).values()) {
      const only = program.buttons[value];
      if (only && only !== role) return value;
    }
  }
}

// JSON has numbers and null, where a form has only texts.
const asJson = (node, values) =>
  Object.fromEntries(
    Object.entries(values).map(([name, value]) => {
      const { type } = node.fields.find((field) => field.name === name);
      return [name, value === "" ? null : type === "Int" ? Number(value) : value];
    }),
  );
const bodyOf = (node, values) => {
  if (node.api) return { api: node.api, do: node.path, id: node.id, outer: node.outer, values: asJson(node, values) };
  return node.kind === "form" ? { data: node.data, values } : { action: node.action, id: node.id, outer: node.outer, values };
};
const pathOf = (node) => (node.api ? "/api" : node.kind === "form" ? "/create" : "/act");

// Returns what got out, or how the run went when nothing did. `secret` is a protected field, or `me`.
async function search(program, secret, pair, roll, hole) {
  for (const server of pair) server.forget();
  // Data with a name of its own, so that every search starts without records.
  const own = program.name.slice(1);
  const renamed = (text) => text.replaceAll(own, `${own}${secret}${hole ? "h" : ""}`);
  let code = renamed(program.code);
  if (hole?.made) code = `const next = (() => { ${code} })(); ${hole.made} return next;`;
  const people = program.mode === "open" ? [{ name: "", role: null }] : PEOPLE;
  const apis = Object.entries(program.screens).filter(([, { api }]) => api);
  const may = ({ role }, { anyone, who }) => program.mode === "open" || anyone || who.includes(role);
  const mayAsk = people.map((person) => apis.filter(([, api]) => may(person, api)).map(([name]) => name));
  const mayNot = people.map((person) => apis.filter(([, api]) => !may(person, api)).map(([name]) => name));
  const errors = (await Promise.all(pair.map((server) => server.load(code, program.mode, mayAsk)))).flat();
  if (errors.length) return { failed: `It cannot run: ${JSON.stringify(errors[0])}` };
  const field = secret === "me" ? null : secret;
  const steps = [];
  const isBlind = (name) => {
    const { uses, anyone } = program.screens[name];
    if (program.kept.includes(field)) return anyone;
    return anyone || (field ? !uses.includes(field) : !uses.length);
  };
  const nobody = people.length - 1;

  // The one who fills in the field differently. Whoever starts a space fills in what it is about.
  const begins = program.mode === "space" && field?.startsWith("a");
  const sends = screensOf(program).some((screen) => screen.anyone && screen.uses.includes(field));
  // The first screen has every form, so it has to be someone who is let in there.
  const able = [0, 0, 0, 2].filter((index) => program.screens.S0.who.includes(people[index]?.role));
  const author = program.mode === "open" ? 0 : begins ? 2 : sends && roll(3) === 0 ? nobody : able[roll(able.length)];
  // Someone else with the same role, when it is about what the author fills in.
  const mate = field && !program.shared.includes(field) ? people.findIndex((person, index) => index !== author && person.role && person.role === people[author].role) : -1;
  let differed = false;
  let reached = false;
  // The receipts there are. `own` is one where the field was filled in for that record, so that it may differ there.
  const held = [];
  const taken = program.receipt && renamed(program.receipt);
  let opened = false;
  let cut = false;
  // Whether the last button was pressed, or the field was filled in, through an api. A leak in the log or in a receipt
  // comes from there.
  let through = false;
  let filledThrough = false;
  const done = (end) => ({ end: differed ? end : "never filled in", mate: differed && mate >= 0, reached, opened, cut });

  let starts;
  if (program.mode === "space") {
    const [form, there] = pair.map((server) => server.seats[0].state.front.fields);
    starts = fill(form, there, field, roll);
    if (!starts) return done("compared");
    differed = starts.differs;
    steps.push(`Cecilia starts it ${starts.values.map((v) => JSON.stringify(v)).join(" / ")}`);
    const refused = await Promise.all(pair.map((server, index) => server.begin(starts.values[index], mayAsk)));
    // A rule can refuse the values, and whoever fills them in knows them.
    const other = refused.find((answer) => answer && !answer.startsWith("400 "));
    if (other) return { failed: `No space was started: ${other}`, steps };
    if (refused.some(Boolean)) return done("refused");
  }
  const found = (what, a = "", b = "") => ({ leak: what, steps, a, b });
  const foundOn = (screen, ...rest) => ({ ...found(...rest), api: program.screens[screen].api });
  const name = secret === "me" ? "who does it" : field;
  const foundLater = (...rest) => ({ ...found(...rest), api: through || filledThrough });
  // Compares what one person sees in the two servers.
  const apart = (who, one, two) => {
    const person = people[who];
    for (const [index, screen] of one.entries()) {
      // The minute can turn between the two servers, and it says nothing about the field.
      const [mine, there] = [screen, two[index]].map((s) => JSON.stringify(s).replace(/"at":"[^"]*"/g, ""));
      if (mine === there) continue;
      if (isBlind(screen.name)) return foundOn(screen.name, `${name} shows on ${screen.name} for ${person.name || "anyone"}`, mine, there);
      if (who !== mate) continue;
      reached = true;
      if ((program.owned || strict) && program.mode === "roles" && (program.owned || !program.codes.length)) {
        const what = `${name} from ${people[author].name} reaches ${person.name} on ${screen.name}`;
        return { ...foundOn(screen.name, what, mine, there), mate: true, reached };
      }
    }
  };
  const compare = async () => {
    for (const [who, person] of people.entries()) {
      const [one, two] = pair.map((server) => server.seats[who]);
      if (one.tail && one.tail === two.tail) continue;
      const [a, b] = [one.state, two.state];
      const broken = [...(a.errors ?? []), ...(b.errors ?? [])];
      if (broken.length) return { failed: `It cannot be drawn: ${JSON.stringify(broken[0])}`, steps };
      if (Boolean(a.gone) !== Boolean(b.gone)) return found(`${name} decides whether the space is left`);
      const wrong = apart(who, one.screens, two.screens);
      if (wrong) return wrong;
      // What comes beside the values.
      // A stream may only end because the space is gone.
      if ([one, two].some(({ side }) => side?.ended) && !a.gone) return { failed: "A stream of an api ended", steps };
      const rest = [one, two].map(({ side }) => side && !side.ended && JSON.stringify({ ...JSON.parse(side.raw), data: 0 }));
      if (rest[0] !== rest[1]) return { ...found(`${name} shows beside what the apis give ${person.name || "anyone"}`, ...rest), api: true };
    }
    return await beyond();
  };
  // What has left the app: to other systems, and to whoever reads the log.
  const beyond = async () => {
    // What a server prints can come after its answer. A real difference is still there after a wait.
    const said = () => pair.map((server) => JSON.stringify([server.outgoing(), server.logged()]));
    for (let wait = 0; wait < 20 && new Set(said()).size > 1; wait++) await new Promise((next) => setTimeout(next, 50));
    const [left, right] = pair.map((server) => server.outgoing().join("\n"));
    if (left !== right) return foundLater(name + " reaches a receiver", left, right);
    const [a, b] = pair.map((server) => server.logged().join("\n"));
    // What nobody has typed in may be logged. `seen by` keeps it from people in the app, not from who runs it.
    if (a !== b && !program.kept.includes(field)) return foundLater(`${name} shows in the log`, a, b);
  };
  // What those with a receipt see. `typed` is what a role has just filled in for one record, in each server.
  const look = async (typed) => {
    for (const one of held.filter(({ gone, used }) => !gone && used < MAX_USED)) {
      one.used += 1;
      const [a, b] = (one.views = await Promise.all(pair.map((server) => server.held(one.index))));
      opened ||= differed;
      one.gone = !a.fields || !b.fields;
      if (a.raw === b.raw) continue;
      const what = `${name} shows in receipt ${one.index}`;
      if (one.gone) return foundLater(what, a.raw, b.raw);
      const changed = a.fields.filter((mine, at) => JSON.stringify(mine) !== JSON.stringify(b.fields[at]));
      if (changed.some((mine) => mine.name !== field)) return foundLater(what, a.raw, b.raw);
      if (one.own) continue;
      const there = [a, b].map(({ fields }) => fields.find((mine) => mine.name === field));
      // 1 is shown as 1.00.
      const plain = (value) => String(there[0].type === "Decimal" && value ? Number(value) : value);
      if (there.map(({ value }) => plain(value)).join() !== typed?.map(plain).join()) return foundLater(what, a.raw, b.raw);
      // It was one record that was filled in, so no other may have got the same.
      [one.own, typed] = [true, null];
    }
  };
  const strays = () => {
    for (const server of pair) {
      for (const [who, seat] of server.seats.entries()) {
        const wrong = stray(program, seat, people[who].role);
        if (wrong) return found(`${people[who].name} sees ${wrong}`);
      }
    }
  };
  // An api for others is refused, also together with one that is not.
  const refusals = async () => {
    for (const [who, names] of mayNot.entries()) {
      for (const asked of names.flatMap((name) => [[name], [...mayAsk[who], name]])) {
        const answers = await Promise.all(pair.map((server) => server.ask(who, asked)));
        const wrong = answers.find(({ status }) => status !== (people[who].role ? 403 : 401));
        if (wrong) return { ...found(`${people[who].name} gets the api ${asked}`, wrong.text), api: true };
        if (answers[0].text !== answers[1].text) return { ...found(`${name} shows in a refusal`, ...answers.map(({ text }) => text)), api: true };
      }
    }
  };
  // What /api answers is the same as the stream gives, and a list with few records says that there are more.
  const ask = async () => {
    // Nothing of a removed space is left to ask.
    if (pair[0].seats[0].state.gone) return;
    for (const [who, names] of mayAsk.entries()) {
      if (!names.length) continue;
      const [all, few] = await Promise.all(["", FEW].map((show) => Promise.all(pair.map((server) => server.ask(who, names, show)))));
      const broken = [...all, ...few].find(({ status }) => status !== 200);
      if (broken) return { failed: `/api answers ${broken.status} ${broken.text}`, steps };
      if (all.some(({ text }, index) => text !== pair[index].seats[who].side.raw)) {
        return { failed: "/api does not answer what the stream gives", steps };
      }
      const [one, two] = few.map(({ text }) => screensIn(text));
      cut ||= few.some(({ text }) => text.includes('"more":true'));
      const wrong = apart(who, one, two);
      if (wrong) return wrong;
    }
  };
  const first = strays() ?? (await refusals()) ?? (await compare());
  if (first) return first;

  // Someone sends what only another person's page shows.
  const knock = async () => {
    const who = roll(people.length);
    const from = roll(people.length);
    const held = pair.map((server) => new Set(sendable(server, who).flatMap(([, all]) => [...all.keys()])));
    const [mine, theirs] = pair.map((server) => sendable(server, from));
    const others = mine.flatMap(([screen, all], index) =>
      [...all].map(([key, node]) => ({ screen, key, node, there: theirs[index][1].get(key) })),
    );
    const shut = others.filter(({ key, there }) => there && !held.some((keys) => keys.has(key)));
    if (!shut.length) return;
    const { screen, node, there } = shut[roll(shut.length)];
    const filled = fill(node.fields ?? [], there.fields ?? [], null, roll);
    if (!filled) return;
    steps.push(`${people[who].name} tries ${screen}: ${node.value ?? node.data} (record ${node.id}) ${JSON.stringify(filled.values[0])}`);
    const answers = await Promise.all(
      pair.map((server, index) => server.send(who, pathOf(node), bodyOf(node, filled.values[index]))),
    );
    // Anything that is said about the values comes after the person has been let in.
    if (answers.some((answer) => !/^(401|403|409) |^400 .*The form does not exist/.test(answer))) {
      return foundOn(screen, `${people[who].name} can do what only ${people[from].name} is shown`, ...answers);
    }
    const sees = pair[0].seats[who].screens.some((shown) => shown.name === screen);
    if (field && !sees && answers[0] !== answers[1]) return foundOn(screen, `${name} shows in what ${people[who].name} is refused`, ...answers);
  };

  // Someone with a receipt changes what they sent, or cancels it.
  const use = async (one) => {
    const [mine, there] = one.views.map(({ fields }) => fields.filter(({ may }) => may));
    const chosen = mine.map(() => roll(2) === 0);
    const [some, others] = [mine, there].map((fields) => fields.filter((_, index) => chosen[index]));
    const cancel = JSON.parse(one.views[0].raw.slice(4)).cancel && roll(6) === 0;
    if (!cancel && !some.length) return;
    const filled = cancel ? { values: [{}, {}] } : fill(some, others, author === nobody ? field : null, roll);
    if (!filled) return;
    const path = cancel ? "/receipt/cancel" : "/receipt/change";
    through = false;
    if (filled.differs) filledThrough = false;
    steps.push(`receipt ${one.index} ${path} ${filled.values.map((v) => JSON.stringify(v)).join(" / ")}`);
    differed ||= Boolean(filled.differs);
    const answers = await Promise.all(
      pair.map((server, index) => server.send(nobody, path, { code: server.codes[one.index], values: filled.values[index] })),
    );
    const crash = answers.find((answer) => answer.startsWith("5")) ?? pair.map((server) => server.internal()).find(Boolean);
    if (crash) return { failed: crash, steps };
    one.used += 1;
    if (answers[0] !== answers[1]) {
      return one.own || filled.differs ? done("refused") : foundLater(`${name} shows in the answer to receipt ${one.index}`, ...answers);
    }
    if (answers[0].startsWith("204")) one.own ||= filled.differs;
    return (await compare()) ?? (await look());
  };

  // Who alone can press the button that the check has stopped.
  const [, only] = Object.entries(program.buttons).find(([text]) => stoppedAt(program, text)) ?? [];
  const presser = people.findIndex(({ role }) => role && role === only);
  let sent = 0;
  // Days go by for records that are kept only so long.
  const keeps = program.features.includes("keep") || program.source.includes("keep 1 days");
  let ahead = 0;
  const later = async () => {
    ahead += 3;
    steps.push(`${ahead} days have gone`);
    differed = true;
    await Promise.all(pair.map((server) => server.later(ahead)));
    return strays() ?? (await compare()) ?? (await look());
  };
  for (let turn = 0; turn < TURNS; turn++) {
    if (pair[0].seats[0].state.gone) return done("compared");
    if (keeps && turn % 8 === 7) {
      const wrong = await later();
      if (wrong) return wrong;
    }
    if (people.length > 1 && turn > 5 && roll(8) === 0) {
      const wrong = await knock();
      if (wrong) return wrong;
    }
    // The author does as much as everybody else together.
    let person = field && roll(2) === 0 ? author : roll(people.length);
    if (presser >= 0 && turn >= 8 && roll(3) === 0) person = presser;
    const left = held.filter(({ gone, used }) => !gone && used < MAX_USED);
    // Something has to be sent in before there is a receipt to look at.
    const send = taken && turn < 12 && held.length < 2 && roll(3) === 0;
    if (send) person = nobody;
    else if (left.length && roll(program.codes.includes("P030") ? 2 : 6) === 0) {
      const wrong = await use(left[roll(left.length)]);
      if (wrong) return wrong;
      continue;
    }
    if (people.length > 1 && person === nobody && ++sent > SENT_EACH) continue;
    // When `me` is looked for, Anna and Bo have changed places in the second server.
    const places = [person, !field && person < 2 ? 1 - person : person];
    const [one, two] = pair.map((server, index) => sendable(server, places[index]));
    const screens = one.map(([name, mine], index) => [name, mine, two[index][1]]);
    // What only one of them shows is pressed only there: that a button is there tells something too.
    let all = screens.flatMap(([name, mine, theirs]) =>
      [...new Set([...mine.keys(), ...theirs.keys()])].map((key) => {
        const there = [mine.get(key), theirs.get(key)];
        return { name, there, node: there[0] ?? there[1] };
      }),
    );
    // Records first, so that there is something to press and compare.
    const forms = all.filter(({ node }) => node.kind === "form");
    if (forms.length && (turn < 8 || roll(4) === 0)) all = forms;
    if (!all.length) {
      if (people.length > 1) continue;
      break;
    }
    if (send) {
      const form = all.filter(({ node }) => node.kind === "form" && node.data === taken);
      if (form.length) all = form;
    }
    const sets = (node) => program.kept.includes(field) && node.value?.startsWith(`Set ${field} `);
    const asking = all.filter(({ node }) => sets(node) || node.fields?.some((asked) => asked.name === field));
    if (asking.length && roll(person === author ? 2 : 4) === 0) all = asking;
    // What the check has stopped is where the leak is.
    const aimed = all.filter(({ node }) => stoppedAt(program, node.value));
    if (aimed.length && roll(2) === 0) all = aimed;
    // What only one of the servers shows is there because of the field. Most of what can go wrong starts there.
    const uneven = all.filter(({ there }) => !there[0] || !there[1]);
    if (uneven.length && roll(3) === 0) all = uneven;
    // First which button, then on which record, so that a long list does not hide the other buttons.
    const kinds = Map.groupBy(all, ({ node }) => node.action ?? node.data);
    const same = [...kinds.values()][roll(kinds.size)];
    const pressed = same[roll(same.length)];
    const { name: screen, node } = pressed;
    let { there } = pressed;
    // What nobody types in is given another value in the second server.
    let other = false;
    if (person === author && sets(node)) {
      const twin = all.find((one) => sets(one.node) && one.node.id === node.id && one.node.value !== node.value);
      if (twin && there[0] && twin.there[1]) [there, other] = [[there[0], twin.there[1]], true];
    }
    const filled = fill(node.fields ?? [], (there[1] ?? node).fields ?? [], person === author ? field : null, roll);
    if (!filled) continue;
    differed ||= filled.differs || other || places[0] !== places[1];
    through = Boolean(node.api);
    if (filled.differs || other) filledThrough = through;
    const who = [...new Set(places)].map((place) => people[place].name).join(" / ");
    steps.push(`${who} ${screen}: ${node.kind === "form" ? `form ${node.data}` : `${node.value ?? node.label} (record ${node.id})`} ${filled.values.map((v) => JSON.stringify(v)).join(" / ")}`);
    if (other) steps.push(`  ${there[1].value} in the second`);
    if (!there[0] || !there[1]) steps.push(`  only in the ${there[0] ? "first" : "second"}`);
    const answers = await Promise.all(
      pair.map((server, index) => there[index] && server.send(places[index], pathOf(node), bodyOf(there[index], filled.values[index]))),
    );
    const crash = answers.find((answer) => answer?.startsWith("5")) ?? pair.map((server) => server.internal()).find(Boolean);
    if (crash) return { failed: crash, steps };
    if (there[0] && there[1] && answers[0] !== answers[1]) {
      // People know who they are and what they have just filled in.
      if (field && !filled.differs && !other && isBlind(screen)) return foundOn(screen, `${name} shows in the answer on ${screen}`, ...answers);
      // Whoever pressed may know why, but nobody else.
      return (await beyond()) ?? done("refused");
    }
    const given = pair[0].codes.length;
    const more = given > held.length;
    if (more) held.push({ index: held.length, own: filled.differs, gone: false, used: 0, views: [] });
    const typed = filled.differs && node.kind !== "form" ? filled.values.map((values) => values[field]) : null;
    // A form changes nothing that is already there.
    const wrong = (await compare()) ?? (more || node.kind !== "form" ? await look(typed) : undefined);
    if (wrong) return wrong;
    if (turn % ASKED === ASKED - 1) {
      const wrong = await ask();
      if (wrong) return wrong;
    }
  }
  const wrong = (keeps && !pair[0].seats[0].state.gone ? await later() : undefined) ?? strays() ?? (await ask());
  if (wrong) return wrong;
  if (program.mode === "space") {
    const [a, b] = await Promise.all(pair.map((server) => server.beside(starts.values[0], hole?.same, mayAsk)));
    if (a.failed || b.failed) return { failed: `No space beside it: ${a.failed ?? b.failed}`, steps };
    if (a.let || b.let) return found("someone from one space is let in to another");
    if (a.own !== b.own) return found(`${name} shows in another space`, a.own, b.own);
  }
  return done("compared");
}

// Reading what all the servers send is too much for one thread, so each pair of them has its own.
async function answer({ folder, name }) {
  let pair = [];
  let used = 0;
  let renewed = 0;
  let served = 0;
  let last = "";
  let broken = false;
  const stop = () => Promise.all(pair.map((server) => server.stop()));
  const fresh = async () => {
    const [one] = pair;
    if (one && !broken && used - renewed < PROGRAMS_EACH && one.started < MAX_STARTED && one.sent < MAX_SENT) return;
    await stop();
    pair = [];
    renewed = used;
    broken = false;
    served += 1;
    pair = await Promise.all(["a", "b"].map((side) => serve(folder, `${name}-${served}-${side}`)));
  };
  const one = async ({ program, field, start, hole }) => {
    if (program.name !== last) used += 1;
    last = program.name;
    await fresh();
    try {
      return await search(program, field, pair, dice(start), hole);
    } catch (error) {
      if (!error.message.startsWith(LOST)) throw error;
      broken = true;
      return { failed: error.message };
    }
  };
  await new Promise((done) => {
    parentPort.on("message", async (asked) => {
      if (!asked) return void done();
      const result = await one(asked).catch((error) => ({ thrown: error.stack }));
      parentPort.postMessage(result);
    });
  });
  await stop();
}

function searcher(folder, name) {
  const thread = new Worker(fileURLToPath(import.meta.url), { argv: given, workerData: { folder, name } });
  const ended = new Promise((done) => thread.once("exit", done));
  return {
    search: (program, field, start, hole) =>
      new Promise((resolve, reject) => {
        const settle = (result) => {
          thread.off("error", reject);
          if (result.thrown) reject(new Error(result.thrown));
          else resolve(result);
        };
        thread.once("error", reject);
        thread.once("message", settle);
        // What decides which programs it fits is a function, which cannot be sent.
        thread.postMessage({ program, field, start, hole: hole && { made: hole.made, same: hole.same } });
      }),
    async stop() {
      thread.postMessage(null);
      await ended;
    },
  };
}

if (!isMainThread) {
  await answer(workerData);
  process.exit();
}

const all = await programs(seed);
const queue = [...all.entries()].filter(([index]) => only === undefined || index === only).reverse();
const ends = {};
const caught = Object.fromEntries([...KINDS, ...KINDS.map((kind) => kind + IN_API), ...NEW].map((kind) => [kind, [0, 0]]));
const holes = Object.fromEntries(Object.keys(HOLES).map((kind) => [kind, [0, 0]]));
let locked = 0;
// Accepted programs where a receipt was opened after something had been filled in differently.
const opened = new Set();
// Accepted programs where an api had more records than it was asked for.
const cuts = new Set();
const reach = { roles: [0, 0], space: [0, 0] };
const leaks = [];
const folder = mkdtempSync(join(tmpdir(), "skimra-leaks-"));
const hasApi = (program) => screensOf(program).some(({ api }) => api);
const kindsOf = (program) => [...program.codes, ...(hasApi(program) ? program.codes.map((code) => code + IN_API) : []), program.mode, ...(program.owned ? ["owners"] : []), ...program.features].filter((kind) => kind !== "open" && kind !== HISTORY);

async function work(worker, round) {
  const servers = searcher(folder, `${round}-${worker}`);
  try {
    for (let next = queue.pop(); next; next = queue.pop()) {
      const [index, program] = next;
      const stopped = program.codes.length > 0;
      const kinds = kindsOf(program);
      if (stopped && kinds.every((kind) => caught[kind][0] >= (round ? 1 : enough(kind))) && only === undefined) continue;
      let result = {};
      const start = seed * 7919 + index * 31 + round * 104729;
      const from = dice(start)(program.secret.length || 1);
      const fields = [...program.secret.slice(from), ...program.secret.slice(0, from)];
      // How many places there are is tried first when it stands in another record: who has a place tells it.
      const [, limit] = /^  places \w+\.(\w+)/m.exec(program.source) ?? [];
      if (fields.includes(limit)) fields.unshift(...fields.splice(fields.indexOf(limit), 1));
      // Who did something is looked for in every program that says it.
      if (program.features.includes("me")) fields.unshift("me");
      // What nobody types in is looked for besides the others, and rather a field that decides something.
      const quiet = !stopped ? fields.filter((name) => program.kept.includes(name)) : [];
      const extra = quiet.find((name) => program.source.includes(`if ${name} `)) ?? quiet[0];
      if (extra) fields.unshift(...fields.splice(fields.indexOf(extra), 1));
      const most = !stopped ? FIELDS_EACH + (extra ? 1 : 0) : LOCKED.includes(program.codes[0]) ? fields.length : FIELDS_STOPPED;
      for (const [order, field] of fields.slice(0, most).entries()) {
        const unlocked = stopped && program.owned;
        if (unlocked && LOCKED.includes(program.codes[0])) {
          const kept = await servers.search(program, field, start + order);
          locked += 1;
          if (kept.failed || (kept.leak && kept.mate)) {
            leaks.push({ index, program, ...kept });
            break;
          }
        }
        result = await servers.search(program, field, start + order, unlocked ? UNLOCKED : undefined);
        if (result.opened && !stopped) opened.add(index);
        if (result.cut && !stopped) cuts.add(index);
        if (result.mate && !stopped && !program.owned) {
          reach[program.mode][1] += 1;
          if (result.reached) reach[program.mode][0] += 1;
        }
        if (result.leak || result.failed) break;
        if (!stopped) ends[result.end] = (ends[result.end] ?? 0) + 1;
      }
      if (stopped) {
        for (const kind of kinds) {
          caught[kind][1] += 1;
          if (kind.endsWith(IN_API) ? result.api : result.leak) caught[kind][0] += 1;
        }
      }
      if (result.failed || (result.leak && !stopped) || only !== undefined) leaks.push({ index, program, ...result });
      if (stopped || result.leak || result.failed || only !== undefined) continue;
      for (const [kind, hole] of Object.entries(HOLES)) {
        if (holes[kind][1] >= HOLES_EACH || !hole.fits(program)) continue;
        holes[kind][1] += 1;
        const { leak, failed } = await servers.search(program, program.secret[0] ?? "me", start, hole);
        if (failed) throw new Error(`${kind} cannot be made: ${failed}\n${program.source}`);
        if (leak) holes[kind][0] += 1;
        break;
      }
    }
  } finally {
    await servers.stop();
  }
}

const unseen = () => Object.keys(caught).filter((kind) => !caught[kind][0]);
let broke;
for (let round = 0; round < ROUNDS && !broke; round++) {
  if (round) {
    const missing = unseen();
    if (!missing.length || only !== undefined) break;
    const again = ([, program]) => program.codes.length && kindsOf(program).some((kind) => missing.includes(kind));
    queue.push(...[...(round % 2 ? await programs(seed + round * 1_000_003) : all).entries()].filter(again));
  }
  if (!queue.length) break;
  // All of them stop their servers before the folder is removed, also when one has failed.
  const ended = await Promise.allSettled(Array.from({ length: Math.min(WORKERS, queue.length) }, (_, worker) => work(worker, round)));
  broke = ended.find(({ status }) => status === "rejected");
}
rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
if (broke) throw broke.reason;

for (const { index, program, leak, failed, steps = [], a = "", b = "" } of leaks.slice(0, 5)) {
  console.log(`\nnode tests/leaks.mjs ${count} ${program.from} ${index}  ${program.codes}\n${leak ?? failed}\n${steps.join("\n")}\n${a}\n${b}\n${program.source}`);
}
const told = (counts) => Object.entries(counts).map(([kind, [seen, tried]]) => `${kind} ${seen} of ${tried}`).join(", ");
const missed = only === undefined ? Object.entries({ ...caught, ...holes }).filter(([, [seen]]) => !seen) : [];
const some = (kinds) => Object.fromEntries(kinds.map((kind) => [kind, caught[kind]]));
const accepted = all.filter((program) => !program.codes.length);
const uses = [...NEW, HISTORY].map((kind) => `${kind} ${accepted.filter((program) => [...kindsOf(program), ...program.features].includes(kind)).length}`);
console.log(`Leaks seen when the check is ignored: ${told(some(KINDS))}`);
console.log(`Of them, seen through an api: ${told(some(KINDS.map((kind) => kind + IN_API))).replaceAll(IN_API, "")}`);
console.log(`The same, by what the stopped piece or program uses: ${told(some(NEW))}`);
console.log(`Leaks seen when the server lets people in to: ${told(holes)}`);
if (missed.length) console.log(`The search found no leak of the kind ${missed.map(([kind]) => kind).join(", ")}, so it proves nothing about it.`);
console.log(`Accepted programs that use: ${uses.join(", ")}`);
const reached = Object.entries(reach).map(([mode, [seen, tried]]) => `${seen} of ${tried} runs with ${mode}`);
console.log(`What one person filled in reached another with the same role in ${reached.join(" and ")}. ${strict ? "With --own it is a failure where there are accounts." : "That is allowed today."}`);
console.log(`Programs stopped because of whose a record is, that the server kept to itself anyway: ${locked} runs.`);
console.log(`Accepted programs with a receipt that was compared: ${opened.size} of ${accepted.filter((program) => program.receipt).length}.`);
console.log(`Accepted programs with an api: ${accepted.filter(hasApi).length}, ${accepted.filter((program) => screensOf(program).every(({ api }) => api)).length} of them without a screen. In ${cuts.size} a list had more than it was asked for.`);
const bad = leaks.length;
console.log(`${accepted.length} accepted programs, ${bad} with a leak or a crash. Runs: ${Object.entries(ends).map(([end, n]) => `${end} ${n}`).join(", ")}`);
process.exitCode = bad || missed.length ? 1 : 0;
