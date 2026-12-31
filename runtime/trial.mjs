// Runs the steps that apps/README.md describes against a running app. `skimra test` and tests/apps.mjs use it.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Agent, request } from "node:http";
import { join } from "node:path";
import { clockBeside } from "./trial-clock.mjs";

const PASSWORD = "correct horse battery";
const START_LIMIT = 20_000;
// A step that waits longer than this waits for something that will not come.
const STEP_LIMIT = 30_000;
const SHOWN = 2000;

// Starts an app on a free port. `ready` resolves when it has said where it is.
export const launch = (binary, file, ...flags) => started(binary, file, flags, null);

// The same for an app that steps are followed in. Its clock can be moved when a step does that.
export const launchFor = ({ steps }, binary, file) =>
  started(binary, file, [], steps.some(([kind]) => kind === "later") ? clockBeside(file) : null);

function started(binary, file, flags, clock) {
  const child = spawn(binary, ["dev", file, "--port", "0", "--no-open", ...flags], { env: clock?.env ?? process.env });
  let output = "";
  const closed = new Promise((done) => child.once("close", done));
  const app = {
    url: null,
    clock,
    output: () => output,
    stop: () => {
      child.kill();
      return closed;
    },
  };
  app.ready = new Promise((resolve, reject) => {
    const failed = () => reject(new Error(`Did not start: ${output}`));
    const timer = setTimeout(() => {
      child.kill();
      failed();
    }, START_LIMIT);
    const heard = (chunk) => {
      output += chunk;
      const found = !app.url && output.match(/http:\/\/localhost:\d+/);
      if (!found) return;
      clearTimeout(timer);
      app.url = found[0];
      resolve();
    };
    child.stdout.on("data", heard);
    child.stderr.on("data", heard);
    child.on("error", (error) => (output += error.message));
    closed.then(() => {
      clearTimeout(timer);
      failed();
    });
  });
  return app;
}

// A message as the page reads it: the records to choose from come once, and are put where they are asked for.
export function read(json) {
  const shown = JSON.parse(json);
  const fill = (node) => {
    for (const field of node.fields ?? []) if (typeof field.choices === "string") field.choices = shown.lists[field.choices];
    for (const item of node.items ?? []) item.nodes.forEach(fill);
  };
  for (const screen of shown.screens) screen.nodes.forEach(fill);
  return shown;
}

// One open connection per user, like a page. New ones for every step would use up the ports.
export function page(url, cookie, headers = {}) {
  const waiting = [];
  const seen = {
    state: null,
    count: 0,
    id: undefined,
    // Resolves when the page has got this many messages.
    async reach(count) {
      while (seen.count < count) await new Promise((done) => waiting.push(done));
    },
    close: () => stream.destroy(),
  };
  let ready;
  let failed;
  const first = new Promise((resolve, reject) => ([ready, failed] = [resolve, reject]));
  let text = "";
  const stream = request(`${url}/events`, { headers: { cookie, ...headers } }, (response) => {
    response.setEncoding("utf8");
    response.on("data", (chunk) => {
      const parts = (text + chunk).split("\n\n");
      // The number of the page, which it needs to search.
      seen.id = parts[0].match(/^id: (.+)$/m)?.[1] ?? seen.id;
      text = parts.pop();
      // The server also sends lines that only say it is there.
      const messages = parts.filter((part) => part.includes("data: {"));
      if (!messages.length) return;
      const last = messages.at(-1);
      seen.state = read(last.slice(last.indexOf("data: {") + 6));
      seen.count += messages.length;
      for (const done of waiting.splice(0)) done();
      // The page can open before the app has arrived.
      if (seen.state.name) ready(seen);
    });
    response.on("error", () => {});
  });
  stream.on("error", failed);
  stream.end();
  return first;
}

// Files go after the values as they are, like the page sends them.
function pack(body) {
  const files = Object.entries(body.values ?? {}).filter(([, value]) => Buffer.isBuffer(value));
  if (!files.length) return [{}, JSON.stringify(body)];
  const values = { ...body.values, ...Object.fromEntries(files.map(([name]) => [name, null])) };
  const head = JSON.stringify([{ ...body, values }, files.map(([name, bytes]) => [name, bytes.length])]);
  return [{ "content-type": "application/x-skimra-files" }, Buffer.concat([Buffer.from(`${head}\n`), ...files.map(([, bytes]) => bytes)])];
}

export function sender(url) {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const { origin } = new URL(url);
  const post = (path, body, cookie) =>
    new Promise((resolve, reject) => {
      const [type, content] = pack(body);
      const sent = request(url + path, { method: "POST", agent, headers: { origin, cookie, ...type } }, (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () => resolve({ status: response.statusCode, text, headers: response.headers }));
      });
      sent.on("error", reject);
      sent.end(content);
    });
  post.close = () => agent.destroy();
  return post;
}

// What each step takes: s a text, r the text of a row or null, o fields with values.
// `?` may be left out, and `+` is one or more.
const STEPS = {
  add: "s o",
  refuse: "s o s",
  press: "s r s o?",
  stop: "s r s s o?",
  missing: "s r s",
  open: "s",
  opens: "s r s",
  see: "s s+",
  not: "s s+",
  search: "s s",
  download: "s s s+",
  log: "s",
  later: "s",
  as: "s s?",
  visitor: "",
  receipt: "s",
  sent: "s s+",
  alter: "s o s?",
  cancel: "s",
  lapsed: "s",
  start: "s o",
  unstarted: "o s",
  gone: "",
  absent: "s",
  gives: "s s+",
  hides: "s s+",
  do: "s r s o?",
  deny: "s r s o s",
};

// Those that can make the app write to its log.
const ACTS = new Set(["add", "refuse", "press", "stop", "later", "alter", "cancel", "do", "deny"]);

// Where the JSON goes wrong, or where each item of the outermost list begins. JSON.parse does not always say.
function scan(text) {
  let at = 0;
  let depth = 0;
  const starts = [];
  const token = /"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
  const space = () => {
    while (at < text.length && " \t\r\n".includes(text[at])) at++;
  };
  const scalar = () => {
    token.lastIndex = at;
    if (!token.test(text)) return false;
    at = token.lastIndex;
    return true;
  };
  const value = () => {
    space();
    if (depth === 1 && text[at] !== "]") starts.push(at);
    const open = text[at];
    if (open !== "[" && open !== "{") return scalar();
    const close = open === "[" ? "]" : "}";
    at++;
    space();
    if (text[at] === close) return ++at > 0;
    depth++;
    do {
      if (open === "{") {
        space();
        if (text[at] !== '"' || !scalar()) return false;
        space();
        if (text[at] !== ":") return false;
        at++;
      }
      if (!value()) return false;
      space();
    } while (text[at] === "," && ++at);
    depth--;
    if (text[at] !== close) return false;
    return ++at > 0;
  };
  if (value()) space();
  return { at, starts };
}

const lineOf = (text, at) => text.slice(0, at).split("\n").length;

export class BadSteps extends Error {
  constructor(message, where) {
    super(message);
    Object.assign(this, where);
  }
}

// A file is named by where it is from the steps, so that they can be moved together.
const nameOfFile = (value) => (typeof value === "object" && value !== null && !Array.isArray(value) ? value.file : undefined);
const DISTANCE = /^(\d{1,5}) (day|hour|minute)s?$/;
const MOMENT = /^(\d{4})-(\d\d)-(\d\d)(?: (\d\d):(\d\d))?$/;

// The time that a step moves the clock to. Days are counted in the calendar, so that the time of day stays the same
// when summer time begins. A date alone is the middle of that day.
function laterThan(now, words) {
  const at = new Date(now);
  const distance = DISTANCE.exec(words);
  if (distance) {
    const count = Number(distance[1]);
    if (distance[2] === "day") at.setDate(at.getDate() + count);
    else at.setTime(now + count * (distance[2] === "hour" ? 3_600_000 : 60_000));
    return at.getTime();
  }
  const [, year, month, day, hour = 12, minute = 0] = MOMENT.exec(words)?.map((part) => (part === undefined ? part : Number(part))) ?? [];
  if (!day) return NaN;
  at.setFullYear(year, month - 1, day);
  at.setHours(hour, minute, 0, 0);
  const real = at.getMonth() === month - 1 && at.getDate() === day && at.getHours() === hour && at.getMinutes() === minute;
  return real ? at.getTime() : NaN;
}

const fits = (kind, value) =>
  kind === "o" ? typeof value === "object" && value !== null && !Array.isArray(value) : typeof value === "string" || (kind === "r" && value === null);

function wrong(step) {
  if (!Array.isArray(step) || typeof step[0] !== "string") return 'A step is a list such as ["see", "Screen", "text"].';
  const [kind, ...args] = step;
  if (!Object.hasOwn(STEPS, kind)) return `There is no step "${kind}". There are: ${Object.keys(STEPS).join(", ")}.`;
  const wanted = STEPS[kind].split(" ").filter(Boolean);
  const least = wanted.filter((w) => !w.endsWith("?")).length;
  const most = wanted.at(-1)?.endsWith("+") ? Infinity : wanted.length;
  if (args.length < least || args.length > most) return `"${kind}" takes ${least === most ? least : `at least ${least}`} values after its name.`;
  for (const [i, value] of args.entries()) {
    const type = wanted[Math.min(i, wanted.length - 1)][0];
    // An optional text can stand where optional values were left out.
    if (!fits(type, value)) return `Value ${i + 1} of "${kind}" must be ${type === "o" ? "an object with fields" : "a text"}.`;
    for (const [name, held] of type === "o" ? Object.entries(value) : []) {
      if (typeof held !== "object" || held === null || Array.isArray(held)) continue;
      const file = nameOfFile(held);
      if (typeof file !== "string" || Object.keys(held).length > 1) return `"${name}" must be a text, true, false, a list or a file, {"file": "lamp.png"}.`;
      if (/^[\\/]|^[a-z]:|(^|[\\/])\.\.([\\/]|$)/i.test(file)) return `The file "${file}" must be in the folder of the steps.`;
    }
  }
  if (kind === "later" && !(laterThan(Date.now(), args[0]) > 0)) return `"later" takes a time such as "30 days", "2 hours", "5 minutes", "2099-05-01" or "2099-05-01 09:30".`;
  return null;
}

// The names that an app has. A step that says that something is not there would otherwise pass when it is misspelled.
function known(app) {
  const plain = app.replace(/"(\\.|[^"\\])*"/g, '""').replace(/\/\/.*/g, "");
  const screens = new Set([...plain.matchAll(/\bscreen\s+(\w+)/g)].map((m) => m[1]));
  const labels = new Set(["Download", "Ladda ner"]);
  for (const [word] of plain.matchAll(/\w+/g)) labels.add(word).add(word[0].toUpperCase() + word.slice(1).replaceAll("_", " "));
  const patterns = [];
  for (const [text] of app.matchAll(/"(\\.|[^"\\])*"/g)) {
    // A label can be put together: "Lend {title}".
    const parts = text.slice(1, -1).replace(/\\(.)/g, "$1").split(/\{[^}]*\}/);
    if (parts.length === 1) labels.add(parts[0]);
    else if (parts.some((part) => part.trim())) patterns.push(new RegExp(`^${parts.map((part) => part.replace(/[^\w\s]/g, "\\$&")).join(".*")}$`, "s"));
  }
  const starts = plain.match(/\bspace\b[^{]*?\bas\s+(\w+)/)?.[1];
  return { starts, screen: (name) => screens.has(name), label: (text) => labels.has(text) || patterns.some((p) => p.test(text)) };
}

// The steps of a file, each with the line it starts on, and the files in `folder` that they send.
export function parseSteps(source, folder, app) {
  const names = known(app);
  const text = source.replace(/^\ufeff/, "");
  let steps;
  const { at, starts } = scan(text);
  try {
    steps = JSON.parse(text);
  } catch {
    const line = lineOf(text, at);
    const column = at - text.lastIndexOf("\n", at - 1);
    throw new BadSteps(`It is not JSON at line ${line}, column ${column}.`, { line, column });
  }
  if (!Array.isArray(steps)) throw new BadSteps("The file must hold a list of steps.", { line: 1, column: 1 });
  if (!steps.length) throw new BadSteps("There are no steps, so nothing would be tested.", { line: 1, column: 1 });
  // Counted from the one before, or a long file would be read once for each of its steps.
  let [line, from] = [1, 0];
  const lines = starts.map((start) => {
    line += lineOf(text.slice(from, start), start - from) - 1;
    from = start;
    return line;
  });
  const files = new Map();
  for (const [index, step] of steps.entries()) {
    const stop = (problem) => {
      throw new BadSteps(`Step ${index + 1} on line ${lines[index]}: ${problem}`, { step: index + 1, line: lines[index] });
    };
    const problem = wrong(step);
    if (problem) stop(problem);
    const [kind, name, , label] = step;
    if ((kind === "absent" || kind === "missing") && !names.screen(name)) stop(`The app has no screen ${name}, so it is always gone.`);
    if (kind === "missing" && !names.label(label)) stop(`The app has nothing called ${JSON.stringify(label)}, so it is always missing.`);
    for (const name of step.flatMap((value) => (typeof value === "object" && value ? Object.values(value) : [])).map(nameOfFile)) {
      if (name === undefined || files.has(name)) continue;
      try {
        files.set(name, readFileSync(join(folder, name)));
      } catch {
        stop(`The file "${name}" cannot be read.`);
      }
    }
  }
  return { steps, lines, files, starts: names.starts };
}

export const buttons = (source) =>
  source.replace(/"(\\.|[^"\\])*"/g, "").replace(/\/\/.*/g, "").match(/\bbutton\b/g)?.length ?? 0;

export class Differed extends Error {
  constructor(expected, found) {
    super(`\n  expected: ${expected}\n  found:    ${found}`);
    Object.assign(this, { expected, found });
  }
}

const differs = (expected, found) => {
  throw new Differed(expected, found);
};
const short = (text) => (text.length > SHOWN ? `${text.slice(0, SHOWN)} ...` : text);
const quoted = (text) => JSON.stringify(text);

const inside = (list) => (list.items.length ? list.items.map((i) => flat(i.nodes)).join(" | ") : list.empty);
const taken = (n) => n.steps.map((s) => (s.who ? `${s.value} by ${s.who}` : s.value)).join(" | ") || n.empty;
// The value of a picture or a file is only its address.
const said = (n) => (n.kind === "image" || n.kind === "file" ? n.label : n.value) ?? "";
const flat = (nodes) => nodes.map((n) => (n.kind === "list" ? inside(n) : n.steps ? taken(n) : said(n))).join(" | ");
// A page that has searched says how many it found, not that there is nothing.
const none = (list) => !list.items.length && list.search?.found === undefined && list.empty;
const shows = (screen, text) =>
  screen.nodes.some((n) =>
    n.kind === "list" ? n.items.some((i) => flat(i.nodes).includes(text)) || (none(n) || "").includes(text) : (said(n) || n.label || "").includes(text),
  );
// Everything that can be chosen or is filled in already, which people also see.
const offered = (nodes) =>
  nodes.flatMap((n) => [
    ...(n.fields ?? []).flatMap((f) => [f.label ?? "", typeof f.value === "string" ? f.value : "", ...(Array.isArray(f.choices) ? f.choices.map((c) => c.label ?? "") : [])]),
    ...(n.items ?? []).flatMap((i) => offered(i.nodes)),
  ]);
const texts = (screen) =>
  short(
    screen.nodes
      .flatMap((n) => (n.kind === "list" ? (n.items.length ? n.items.map((i) => flat(i.nodes)) : [none(n) || "(nothing)"]) : [said(n) || n.label || ""]))
      .filter(Boolean)
      .map(quoted)
      .join("\n            "),
  );

// Every row and every group of elements beside each other, also in lists inside lists, with those inside it.
const groupsOf = (nodes) => {
  const inner = nodes.filter((n) => n.kind === "list").flatMap((n) => n.items.flatMap((i) => groupsOf(i.nodes)));
  return [{ nodes, inner }, ...inner];
};

// Every value in what an api gives, as a text. The names of the values are not in it.
const values = (held) => (typeof held === "object" && held !== null ? Object.values(held).flatMap(values) : [String(held)]);

// The one row that a step is about. A text that is all of what something says goes before one that is a part of it.
// Rows that say the same are alike, but between two that differ nobody could tell which one was tried.
function only(rows, wanted, what) {
  const exact = wanted === null ? [] : rows.filter((row) => row.values.includes(wanted));
  const left = exact.length ? exact : rows;
  const different = new Set(left.map((row) => row.values.join(" | ")));
  if (different.size > 1) differs(`one ${what}`, `${different.size} of them. Write more of the row that is meant:\n            ${short([...different].map(quoted).join("\n            "))}`);
  return left[0]?.held;
}

export async function follow({ binary, app, file }, { steps, lines, files, starts }, done = () => {}) {
  let cookie = "";
  // The address of the space being used, in an app with space.
  let base = "";
  let starter = null;
  const cookies = new Map();
  // How each person logs in again, when the clock has moved past what they were given.
  const returns = new Map();
  // The code of the receipt that came last, and those that a step has given a name.
  let receipt = null;
  const receipts = new Map();
  const pressed = new Set();
  const roles = new Map();
  // Where the log began when the last step that did something started.
  let since = 0;

  const pages = new Map();
  const post = sender(app.url);
  // Not with fetch: on Windows Node can crash when it exits soon after one.
  const got = (path, cookie) =>
    new Promise((resolve, reject) => {
      const asked = request(app.url + path, { headers: { cookie }, agent: false }, (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () => resolve({ status: response.statusCode, text }));
        response.on("error", reject);
      });
      asked.on("error", reject);
      asked.end();
    });

  async function current() {
    const key = `${base} ${cookie}`;
    if (!pages.has(key)) pages.set(key, await page(app.url + base, cookie));
    return pages.get(key);
  }

  async function view() {
    const { state } = await current();
    if (state.errors.length) differs("the app runs", short(JSON.stringify(state.errors)));
    return state;
  }

  // When a minute turns, a message comes that is about the time and not about what was just saved.
  async function settled(check) {
    for (let i = 0; i < 40; i++) {
      try {
        return await check();
      } catch {
        await new Promise((done) => setTimeout(done, 25));
      }
    }
    return check();
  }

  const entered = (response) => response.headers["set-cookie"][0].split(";")[0];

  async function screen(name) {
    const { screens } = await view();
    const found = screens.find((s) => s.name === name);
    if (!found) differs(`a screen ${name}`, `the screens ${screens.map((s) => s.name).join(", ") || "(none)"}`);
    return found;
  }

  // What is saved is sent to every page, and the next step reads them. Call what it gives when it has been saved.
  // The message about a minute that turned can come in between, and it can be older than what was saved.
  const minute = (ago) => Math.floor(((app.clock?.now() ?? Date.now()) - ago) / 60_000);
  function told() {
    const began = minute(1000);
    const before = [...pages].filter(([key]) => key.startsWith(`${base} `)).map(([, seen]) => [seen, seen.count]);
    return async () => {
      for (const [seen, count] of before) await seen.reach(count + 1);
      if (minute(0) !== began) await new Promise((done) => setTimeout(done, 250));
    };
  }

  async function send(path, body) {
    const { version } = await view();
    const arrived = told();
    const { status, text } = await post(base + path, { ...body, version }, cookie);
    if (status !== 204 && status !== 200) return JSON.parse(text).message;
    if (path === "/create") receipt = text ? JSON.parse(text).receipt : null;
    await arrived();
    return null;
  }

  const accepted = (answer, what) => answer === null || differs(`${what} is accepted`, `refused with ${quoted(answer)}`);
  const refused = (answer, message) =>
    answer?.includes(message) || differs(`refused with ${quoted(message)}`, answer === null ? "it was accepted" : `refused with ${quoted(answer)}`);

  // Steps name a record by what people see, the server wants its number.
  const ids = (fields, values) =>
    Object.fromEntries(
      Object.entries(values).map(([name, value]) => {
        const field = fields.find((f) => f.name === name);
        const choice = field?.type === "Record" && field.choices.find((c) => c.label === value);
        return [name, choice ? choice.value : value];
      }),
    );

  async function filled(data, values) {
    const { screens } = await view();
    const form = screens.flatMap((s) => s.nodes).find((n) => n.kind === "form" && n.data === data);
    return form ? ids(form.fields, values) : values;
  }

  const isFile = (n, label) => (n.kind === "image" || n.kind === "file") && n.label === label;
  const isButton = (n, label) => (n.kind === "button" || n.kind === "ask" || n.kind === "export") && n.value === label;
  const inRow = (nodes, row) => groupsOf(nodes).filter((group) => row === null || flat(group.nodes).includes(row));

  // In a list inside a list, the text and the label can be on both. Then the inner one is meant. Without a row it is
  // the one that stands by itself, when there is one.
  function pick(nodes, row, wanted, what) {
    const having = inRow(nodes, row).filter((group) => group.nodes.some(wanted));
    const near = row === null ? having.filter((group) => group.nodes === nodes) : having.filter((group) => !group.inner.some((inner) => having.includes(inner)));
    const rows = (near.length ? near : having).map((group) => ({ held: group.nodes.find(wanted), values: group.nodes === nodes ? [""] : group.nodes.map((n) => flat([n])) }));
    return only(rows, row, what);
  }

  // What was just saved may not have reached the screen yet.
  const find = (name, row, label, kind) =>
    settled(async () => {
      const { nodes } = await screen(name);
      const what = `${kind === "export" ? "download" : "button"} ${quoted(label)}`;
      const button = pick(nodes, row, (n) => isButton(n, label) && (kind === "export") === (n.kind === "export"), what);
      const where = row === null ? "" : ` in a row with ${quoted(row)}`;
      if (!button) differs(`a ${what} on ${name}${where}`, texts({ nodes }));
      return button;
    });

  const create = async (values) => post("/new", { values, accept: true, version: (await view()).version }, "");

  // What a page of its own gets from an api, and what it sends.
  async function fetched(name) {
    const { status, text } = await got(`${base}/api?of=${name}`, cookie);
    if (status !== 200) differs(`the api ${name} answers`, `${status}: ${short(text)}`);
    return JSON.parse(text).data[name];
  }

  // Where the names on the way lead, in the row that shows the text.
  async function reach(name, path, row) {
    let places = [{ held: await fetched(name) }];
    for (const step of path.split(".")) {
      places = places.flatMap(({ held, id, row: around }) => {
        const next = held[step];
        if (next?.items) return next.items.map((item) => ({ held: item, id: item.id, row: item }));
        return next ? [{ held: next, id, row: around }] : [];
      });
      if (row !== null) places = places.filter((place) => !place.row || values(place.row).some((value) => value.includes(row)));
    }
    const where = `${path} in the api ${name}${row === null ? "" : ` for ${quoted(row)}`}`;
    if (!places.length) differs(where, "nothing there");
    if (row !== null && places.some((place) => !place.row)) differs(`a list on the way to ${path}, since a row is given`, "there is none");
    // The number of a record is not something that anybody sees.
    const seen = ({ id, ...rest }) => values(rest);
    return only(places.map((place) => ({ held: place, values: place.row ? seen(place.row) : [] })), row, where);
  }

  async function through(name, row, path, values = {}) {
    const { held, id } = await reach(name, path, row);
    const known = ids(held.asks ?? held.fields ?? [], values);
    const arrived = told();
    const { status, text } = await post(`${base}/api`, { api: name, do: path, id, values: known, accept: true }, cookie);
    if (status !== 204 && status !== 200) return JSON.parse(text).message;
    receipt = text ? JSON.parse(text).receipt : null;
    if (!held.fields) pressed.add(`${name}.${path}`);
    await arrived();
    return null;
  }

  const code = (name) => receipts.get(name) ?? differs(`a receipt named ${quoted(name)}`, "no step has named one");

  const kinds = {
    async gives(name, ...wanted) {
      const given = await fetched(name);
      const all = JSON.stringify(given);
      // A piece of JSON says which name a value has. Only a name says nothing about what is given.
      const there = (text) => values(given).some((value) => value.includes(text)) || (/[":{[]/.test(text) && all.includes(text));
      for (const text of wanted) if (!there(text)) differs(`the api ${name} gives ${quoted(text)}`, short(all));
    },
    async hides(name, ...wanted) {
      const given = await fetched(name);
      const all = JSON.stringify(given);
      const there = (text) => all.includes(text) || values(given).some((value) => value.includes(text));
      for (const text of wanted) if (there(text)) differs(`the api ${name} does not give ${quoted(text)}`, short(all));
    },
    async do(name, row, path, values) {
      accepted(await through(name, row, path, values), path);
    },
    async deny(name, row, path, values, message) {
      refused(await through(name, row, path, values), message);
    },
    async unstarted(values, message) {
      const response = await create(values);
      refused(response.status === 200 ? null : JSON.parse(response.text).message, message);
    },
    // Starts a space, as a visitor of the front page does.
    async start(name, values) {
      const response = await create(values);
      if (response.status !== 200) differs("a space is started", `${response.status}: ${response.text}`);
      base = `/s/${JSON.parse(response.text).id}`;
      cookie = entered(response);
      starter = cookie;
      cookies.set(name, cookie);
      roles.set(name, starts);
      returns.set(name, ["/enter", { code: JSON.parse(response.text).code }]);
    },
    async gone() {
      if ((await view()).gone !== true) differs("the space is removed", "it is still there");
    },
    async as(name, role) {
      if (role !== undefined && cookies.has(name) && roles.get(name) !== role) differs(`${name} has the role ${role}`, `the role ${roles.get(name)}, which ${name} was given first`);
      if (!cookies.has(name)) roles.set(name, role);
      if (!cookies.has(name) && base) {
        const { version } = await view();
        const made = await post(`${base}/code`, { role, version }, starter);
        if (made.status !== 200) differs(`a code for ${role}`, made.text);
        const { code } = JSON.parse(made.text);
        cookies.set(name, entered(await post(`${base}/enter`, { code }, "")));
        returns.set(name, ["/enter", { code }]);
      }
      if (!cookies.has(name)) {
        const added = spawnSync(binary, ["user", file, "add", name, role ?? ""], { encoding: "utf8", env: app.clock?.env ?? process.env });
        if (added.status !== 0) differs(`the user ${name} is added with the role ${role}`, added.stderr.trim());
        const response = await post("/setup", { code: added.stdout.match(/#setup=(\S+)/)[1], password: PASSWORD }, "");
        cookies.set(name, entered(response));
        returns.set(name, ["/login", { name, password: PASSWORD }]);
      }
      cookie = cookies.get(name);
    },
    // Opens what is closed until somebody needs it, as with the button on the page.
    async open(purpose) {
      const { closed = [] } = await view();
      if (!closed.some((one) => one.purpose === purpose)) differs(`${purpose} can be opened`, closed.length ? `what can be opened is ${[...new Set(closed.map((one) => one.purpose))].join(", ")}` : "nothing is closed");
      // Only the page of whoever opened it is told.
      const seen = await current();
      const { version } = await view();
      const { status, text } = await post(base + "/open", { purpose, version }, cookie);
      accepted(status === 204 ? null : JSON.parse(text).message, `opening ${purpose}`);
      while (seen.state.closed.some((one) => one.purpose === purpose)) await seen.reach(seen.count + 1);
    },
    // Someone who has not logged in.
    async visitor() {
      cookie = "";
    },
    async add(data, values) {
      accepted(await send("/create", { data, values: await filled(data, values), accept: true }), `the form ${data}`);
    },
    async refuse(data, values, message) {
      refused(await send("/create", { data, values: await filled(data, values), accept: true }), message);
    },
    async see(name, ...wanted) {
      await settled(async () => {
        const found = await screen(name);
        for (const text of wanted) if (!shows(found, text)) differs(`the screen ${name} shows ${quoted(text)}`, texts(found));
      });
    },
    async not(name, ...wanted) {
      await settled(async () => {
        const found = await screen(name);
        for (const text of wanted) {
          const wish = `the screen ${name} does not show ${quoted(text)}`;
          if (shows(found, text)) differs(wish, texts(found));
          const held = offered(found.nodes).find((said) => said.includes(text));
          if (held !== undefined) differs(wish, `${quoted(short(held))} in a form or a button that asks. To say that a list no longer has it, use "see" with what the list says instead`);
        }
      });
    },
    // Types in the search fields of a screen. The page keeps it until it is typed over.
    async search(name, text) {
      const lists = (await screen(name)).nodes.filter((n) => n.search);
      if (!lists.length) differs(`a list that can be searched on ${name}`, "there is none");
      const seen = await current();
      for (const { search } of lists) {
        const { version } = await view();
        const { status, text: answer } = await post(`${base}/search`, { page: seen.id, list: search.id, text, version }, cookie);
        if (status !== 204) differs(`${name} can be searched`, JSON.parse(answer).message);
        while (!seen.state.screens.some((s) => s.name === name && s.nodes.some((n) => n.search?.id === search.id && n.search.text === text))) {
          await seen.reach(seen.count + 1);
        }
      }
    },
    async download(name, label, ...wanted) {
      const button = await find(name, null, label, "export");
      const { version } = await view();
      const { status, text } = await post(`${base}/export`, { export: button.id, version }, cookie);
      if (status !== 200) differs(`${label} is downloaded`, JSON.parse(text).message);
      const file = JSON.parse(text).text;
      for (const held of wanted) if (!file.includes(held)) differs(`the download holds ${quoted(held)}`, short(file));
    },
    // Moves the clock, and lets the server do what it does as time goes. Everybody who was let in comes back.
    async later(words) {
      const now = app.clock.now();
      const time = laterThan(now, words);
      if (!(time > now)) differs("a time that is still to come", `the clock is already ${new Date(now).toString()}`);
      for (const seen of pages.values()) seen.close();
      pages.clear();
      await app.clock.move(time);
      for (const [name, [path, body]] of returns) {
        const response = await post(base + path, body, "");
        // A code can have been replaced, and a space can be gone. Then they stay outside.
        if (!response.headers["set-cookie"]) continue;
        const [old, fresh] = [cookies.get(name), entered(response)];
        cookies.set(name, fresh);
        if (cookie === old) cookie = fresh;
        if (starter === old) starter = fresh;
      }
    },
    // The picture or the file is there to open, for this user.
    async opens(name, row, label) {
      const node = await settled(async () => {
        const { nodes } = await screen(name);
        return pick(nodes, row, (n) => isFile(n, label), `file ${quoted(label)}`) ?? differs(`a file ${quoted(label)} on ${name}${row === null ? "" : ` in a row with ${quoted(row)}`}`, texts({ nodes }));
      });
      const { status } = await got(node.value, cookie);
      if (status !== 200) differs(`${label} can be opened`, `the answer ${status}`);
    },
    // No such button, download or file here, for this user. The row has to be there.
    async missing(name, row, label) {
      await settled(async () => {
        const { nodes } = await screen(name);
        const there = inRow(nodes, row).flatMap((group) => group.nodes);
        if (row !== null && !there.length) differs(`a row with ${quoted(row)} on ${name}`, texts({ nodes }));
        if (there.some((n) => isButton(n, label) || isFile(n, label))) differs(`no ${quoted(label)} on ${name}`, texts({ nodes }));
      });
    },
    async press(name, row, label, values) {
      const button = await find(name, row, label);
      if ((button.kind === "ask") !== (values !== undefined)) {
        differs(`values are given when ${quoted(label)} asks, and only then`, button.kind === "ask" ? "it asks" : "it does not ask");
      }
      accepted(await send("/act", { action: button.action, id: button.id, outer: button.outer, values: values && ids(button.fields, values) }), label);
      pressed.add(button.action);
    },
    async stop(name, row, label, message, values) {
      const button = await find(name, row, label);
      refused(await send("/act", { action: button.action, id: button.id, outer: button.outer, values: values && ids(button.fields, values) }), message);
    },
    async receipt(name) {
      if (!receipt) differs("a receipt from the last form", "none was given");
      receipts.set(name, receipt);
    },
    async sent(name, ...wanted) {
      const { status, text } = await post(`${base}/receipt`, { code: code(name) }, "");
      if (status !== 200) differs("the receipt opens", JSON.parse(text).message);
      const held = JSON.parse(text).fields.map((field) => field.shown);
      for (const value of wanted) if (!held.includes(value)) differs(`the receipt shows ${quoted(value)}`, short(JSON.stringify(held)));
    },
    async alter(name, values, message) {
      const answer = await send("/receipt/change", { code: code(name), values });
      if (message !== undefined) refused(answer, message);
      else accepted(answer, "the change");
    },
    async cancel(name) {
      accepted(await send("/receipt/cancel", { code: code(name) }), "cancelling");
    },
    async lapsed(name) {
      const { status } = await post(`${base}/receipt`, { code: code(name) }, "");
      if (status !== 401) differs("the receipt opens nothing", `the answer ${status}`);
    },
    async absent(name) {
      const { screens } = await view();
      if (screens.some((s) => s.name === name)) differs(`no screen ${name}`, "it is there");
    },
    async log(text) {
      const logged = () => app.output().slice(since).includes(`log: ${text}`);
      for (let i = 0; i < 40 && !logged(); i++) await new Promise((done) => setTimeout(done, 25));
      if (!logged()) differs(`the line ${quoted(`log: ${text}`)}`, short(app.output().slice(since).match(/^log: .*$/gm)?.join("\n            ") ?? "nothing was logged"));
    },
  };

  async function limited(work) {
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Differed("the step is done", `nothing happened for ${STEP_LIMIT / 1000} seconds\n${short(app.output())}`)), STEP_LIMIT);
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  // What is sent is what the file holds.
  const opened = (value) =>
    typeof value === "object" && value ? Object.fromEntries(Object.entries(value).map(([name, held]) => [name, files.get(nameOfFile(held)) ?? held])) : value;

  try {
    for (const [index, step] of steps.entries()) {
      const [kind, ...args] = step;
      if (ACTS.has(kind)) since = app.output().length;
      try {
        await limited(kinds[kind](...args.map(opened)));
      } catch (error) {
        const failure = error instanceof Differed ? error : new Differed("the step is done", error.message);
        failure.message = `Step ${index + 1} on line ${lines[index]} differed: ${JSON.stringify(step)}${failure.message}`;
        throw Object.assign(failure, { step: index + 1, line: lines[index], run: step });
      }
      done(index + 1);
    }
  } finally {
    for (const seen of pages.values()) seen.close();
    post.close();
  }
  return pressed.size;
}
