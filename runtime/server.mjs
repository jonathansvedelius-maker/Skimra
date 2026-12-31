import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { isIP } from "node:net";
import { extname } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { AccountError, openAccounts } from "./accounts.mjs";
import { age, copy, copyAside, folderFor, prune } from "./backup.mjs";
import { deleteRemoved, removedFromApp, sweep } from "./keep.mjs";
import { counted, firstTurn, lineUp, LONG, longest, MADE, nextTurn, ranked } from "./line.mjs";
import { mayChange, maySee, ownView, sees, seesAll } from "./owners.mjs";
import { changePeople, invitable, reachable } from "./people.mjs";
import { changeable as mayAlter, openReceipts, sent, TABLES } from "./receipts.mjs";
import { redact } from "./redact.mjs";
import { loginPolicy, openLogin } from "./openid.mjs";
import { siteAt } from "./site.mjs";
import { ephemeralSecret, openSecret } from "./secret.mjs";
import { outbox } from "./outbox.mjs";
import { folderOf, openSpaces, VISIT } from "./spaces.mjs";
import * as files from "./files.mjs";
import * as history from "./steps.mjs";
import { word } from "./words.js";

const [, , databasePath, portArgument, openMode, settings = "{}"] = process.argv;
const importing = openMode === "import";
// Only `skimra run` gives an address. Then the app is open to others, and stricter.
const { address, cloudflare, cert, key, backups, web = {} } = JSON.parse(settings);
const site = web.site && siteAt(web.site, key);
let openid;
if (web.login != null) {
  try {
    openid = openLogin(web.login, web.site, !!address);
  } catch {
    console.error("Check --login, the issuer address and the secret file outside the site folder.");
    process.exit(1);
  }
}
let outgoing;
const HEARTBEAT = 25_000;
const DAILY = 24 * 60 * 60 * 1000;
const HOURLY = 60 * 60 * 1000;
// Many can share an address, for example on the same wireless network.
const MAX_PAGES_PLACE = 300;
const MAX_BODY = 256 * 1024;
const MAX_TEXT = 10_000;
const CHECK_SESSIONS = 2000;
const PAGE = 100;
const MAX_CHOICES = 1000;
// Everyone waits while one page is drawn, so nobody may ask for more than this.
const MAX_SHOW = 5000;
const MAX_PAGES = 200;
// An app with a screen for anyone is meant to be opened by many.
const MAX_VISITORS = 1000;
const MAX_PAGES_EACH = 20;
// Anyone may start a space, so there is a limit to how many, and to how large each one can grow.
const MAX_SPACES = 1000;
const MAX_NEW = 60;
const MAX_NEW_PLACE = 10;
// Accounts that can be added on the page People in an hour, by all who invite together.
const MAX_INVITED = 60;
const MAX_SPACE_PAGES = 2500;
const MAX_OPEN = 50;
// A space is anyone's to fill and to open, so there is also a limit to what one may ask of the server:
// records of one kind, milliseconds for a button, and open pages without a code and for each role with one.
const MAX_SPACE_ROWS = 2000;
const MAX_SPACE_STEPS = 10 * MAX_SPACE_ROWS;
const MAX_WORK = 2000;
const MAX_SPACE_VISITORS = 300;
const MAX_SPACE_SIGNED = 100;
// How many can come in with one code in an hour, from one place and in all.
const MAX_IN_PLACE = 60;
const MAX_IN = 500;
// Wrong codes in an hour, from one place and for one space. A code is short, so this is what stops guessing:
// at this rate for half a year, the chance of finding one is less than one in 9,000.
const MAX_WRONG_PLACE = 100;
const MAX_WRONG = 10_000;
// On the start page a guess is tried on every space, so there are far fewer. With as many spaces as there
// can be and guessing without a pause for a year, the chance of finding any code is about one in 50.
const MAX_WRONG_ANY = 1000;
const MAX_TRIED_PLACE = 60;
const MAX_TRIED = 600;
// What pages have not taken is kept in memory, so there is a limit to all of it together. When it is
// reached, pages that have not taken theirs for a while are closed.
const MAX_UNREAD = 64 * 1024 * 1024;
const STUCK = 1000;
// A page that there is no room to keep told asks again after this long.
const LATER = 30_000;
// "Show more" goes through these, so there are only a few views to draw.
const STEPS = [PAGE, 300, 1000, MAX_SHOW];
// How much a screen may hold and a page may take to draw before its lists are cut short,
// and how many records a list shows even then. Spaces are anyone's to fill, so they get less.
const DRAW = { size: 4_000_000, ms: 5000 };
const DRAW_SPACE = { size: 1_000_000, ms: 500 };
const LEAST = 20;
// How long a text someone can search for, and how many milliseconds a search may take.
const MAX_SEARCH = 100;
const MAX_SEEK = 1000;
// In a space, searches may use one part in this many of the server's time.
const SEEK_SHARE = 4;
// How many records one download can hold. Everyone waits while it is made, and one that is cut short
// would look complete, so a larger one is refused.
const MAX_DOWNLOAD = 50_000;
// How many drawn views are kept for others who are to see the same.
const MAX_DRAWN = 20;
const MAX_LABEL = 200;
// What people without a login may send in: an hour from one place and to one app or space,
// how much of it can wait, and how long a text can be.
const MAX_SENT_PLACE = 20;
const MAX_FORMS_PLACE = 100;
// Whoever runs the app can raise this one. The limits for one place are not changed by it.
const MAX_SENT = web.forms ?? 100;
const MAX_WAITING = 500;
const MAX_SENT_TEXT = 1000;
// How many times one receipt can be used in an hour. Each change is told to every page.
const MAX_HELD = 60;
const SPACE = /^\/s\/([a-z0-9]{8})(?=\/|$)/;
const EVENTS = /^\/events(?:\?show=(\d{1,7}))?$/;
const SQL_TYPES = { Image: "IMAGE", File: "FILE", Text: "TEXT", Int: "INTEGER", Bool: "BOOLEAN", Date: "DATE", Time: "TIME", Choices: "TEXT_CHOICES", Record: "RECORD", Person: "PERSON" };
const sqlTypeOf = (field) => (field.type === "Decimal" ? `INT_DECIMAL${field.decimals}` : SQL_TYPES[field.type]);
const EMPTY = { Image: "", File: "", Text: "", Int: 0, Decimal: 0, Bool: false, Date: "", Time: "", Choices: "[]", Record: 0, Person: 0 };
const DECIMAL_MAX = BigInt(Number.MAX_SAFE_INTEGER);
const DECIMAL_MIN = BigInt(Number.MIN_SAFE_INTEGER);
const boot = Math.random().toString(36).slice(2);

const lower = (text) => text.toLowerCase();
function openDatabase(path, wal = true) {
  const db = new DatabaseSync(path, { timeout: 5000 });
  try {
    // FULL waits for the disk, so what the page calls saved survives a power cut.
    db.exec(`${wal ? "PRAGMA journal_mode = WAL; " : ""}PRAGMA synchronous = FULL; PRAGMA secure_delete = ON;`);
    // Sorting many records would otherwise write protected values to a file as they are.
    db.exec("PRAGMA temp_store = MEMORY;");
    db.function("lower_all", { deterministic: true }, lower);
  } catch (error) {
    db.close();
    throw error;
  }
  return { db, statements: new Map(), version: 0 };
}

function keyed() {
  try {
    return openSecret(main.db, databasePath);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

// Lets SQLite open and seal protected values. `space` is empty for the app's own database.
function lock(store, space) {
  store.vault = secret.vault(space);
  store.keepsOld = uncopied.has(space);
  store.db.function("open_value", { deterministic: true }, store.vault.open);
  store.db.function("seal_value", store.vault.seal);
  store.db.function("sees", { varargs: true }, (name, id, ...ids) =>
    Number(sees(findData(current.app, name), id, ids, current)),
  );
  return store;
}

// The database that is worked with: the app's own, or that of one space.
let main, accounts, secret, spaces, receipts, db, statements, vault;
let keepsOld = false;
const use = (store) => void ({ db, statements, vault, keepsOld = false } = store);
// The spaces that could not be copied at the start, so nothing in them is deleted this time.
const uncopied = new Set();

function initStore(path = databasePath, { wal = true, ephemeral = false, beginTx = false, dry = false } = {}) {
  main = openDatabase(path, wal);
  try {
    if (beginTx) main.db.exec("BEGIN IMMEDIATE");
    const hasKey =
      !ephemeral &&
      Boolean(
        main.db.prepare("SELECT 1 FROM sqlite_master WHERE name = '_settings'").get() &&
          main.db.prepare("SELECT 1 FROM _settings WHERE name = 'key'").get(),
      );
    accounts = openAccounts(main.db);
    if (!site && !importing) accounts.setAddress(address);
    secret = ephemeral || (dry && !hasKey) ? ephemeralSecret() : importing ? openSecret(main.db, databasePath) : keyed();
    lock(main, "");
    use(main);
    spaces = openSpaces(main.db, databasePath, secret);
    receipts = openReceipts((space, code) => secret.mark(`receipt ${space}`, code), (sql) => statement(sql));
  } catch (error) {
    try {
      if (beginTx) main.db.exec("ROLLBACK");
    } catch {}
    main.db.close();
    main = null;
    throw error;
  }
}
if (!importing) initStore();
// Spaces that are open, the least recently used first.
const opened = new Map();
// When the button or form that is running has to be done. Zero when there is no such limit.
let until = 0;
function timed(work) {
  until = Date.now() + MAX_WORK;
  try {
    return work();
  } finally {
    until = 0;
  }
}
// Every question to the database passes here, so this is where work that goes on too long is stopped.
function statement(sql) {
  if (until && Date.now() > until) throw new UserError(400, "It takes too long, because so much is stored.");
  if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
  return statements.get(sql);
}
// Each open page, with its session, how many records it shows and the role it was last drawn for.
const clients = new Map();
let app = null;
let version = 0;
let state = { version: `${boot}-0`, name: null, theme: null, errors: [] };

// `values` fill the braces in the message. `field` is the one that the person has to change.
class UserError extends Error {
  constructor(status, message, values, field) {
    super(say(message, values));
    this.status = status;
    this.field = field;
  }
}

// Everything is drawn and run in one go, so one place is enough for who and what it is about.
// `held` is the record that somebody without an account has a receipt for.
// `granted` is what a button has been allowed so far, and `whole` lets the server itself look at everything.
let current = {
  app: null,
  user: null,
  whole: false,
  granted: null,
  records: new Map(),
  choices: new Map(),
  listed: new Map(),
  drawing: false,
  personal: false,
  sawPersonal: false,
  screen: "",
  screenListed: null,
  queries: null,
  space: "",
  save() {},
};

const say = (text, values) => word((current.app ?? app)?.language, text, values);

// `save` stores what a running button has changed so far, so that questions see it.
function begin(from, user = null, save = () => {}, granted = null) {
  current = {
    app: from,
    user,
    whole: false,
    granted,
    records: new Map(),
    choices: new Map(),
    listed: new Map(),
    drawing: false,
    personal: false,
    sawPersonal: false,
    screen: "",
    screenListed: null,
    queries: null,
    space: "",
    save,
  };
}

const DAY = 24 * 60 * 60 * 1000;
const days = (date) => Date.parse(`${date}T00:00:00Z`) / DAY;

const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

const two = (number) => String(number).padStart(2, "0");

function today(at = new Date()) {
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

function now() {
  const at = new Date();
  return `${two(at.getHours())}:${two(at.getMinutes())}`;
}

const decimalMark = () => ((current.app ?? app)?.language === "sv" ? "," : ".");

function formatDecimal(value, scale, sep) {
  if (!Number.isSafeInteger(value)) return NaN;
  const neg = value < 0;
  const abs = BigInt(Math.abs(value));
  const factor = 10n ** BigInt(scale);
  const whole = abs / factor;
  const frac = String(abs % factor).padStart(scale, "0");
  return `${neg ? "-" : ""}${whole}${sep}${frac}`;
}

function parseDecimal(text, decimals, allowComma) {
  const sep = allowComma ? "[.,]" : "\\.";
  const match = new RegExp(`^(-?)(\\d+)(?:${sep}(\\d+))?$`).exec(text);
  if (!match) return { bad: "format" };
  const [, sign, whole, frac = ""] = match;
  if (frac.length > decimals) return { bad: "scale" };
  const scaled = (sign ? -1n : 1n) * BigInt(whole + frac.padEnd(decimals, "0"));
  if (scaled > DECIMAL_MAX || scaled < DECIMAL_MIN) return { bad: "range" };
  return { value: Number(scaled) + 0 };
}

// Exact division with halves rounded away from zero, using BigInt so Decimals never become floats.
function divRoundBig(num, den) {
  const sign = (num < 0n) !== (den < 0n) ? -1n : 1n;
  const a = num < 0n ? -num : num;
  const b = den < 0n ? -den : den;
  const q = (a * 2n + b) / (b * 2n);
  const result = sign * q;
  if (result > DECIMAL_MAX || result < DECIMAL_MIN) return rt.int(NaN);
  return rt.int(Number(result));
}

function divRound(a, b) {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return rt.int(NaN);
  return divRoundBig(BigInt(a), BigInt(b));
}

// The functions that the compiled code uses. An empty date means that no date is given.
const rt = {
  today,
  now,
  me: () => ((current.personal = true), current.user?.name ?? ""),
  self: () => ((current.personal = true), current.user?.id ?? 0),
  person: (id) => (id === 0 ? "" : (accounts.nameOf(id) ?? say("Removed user"))),
  decimal(value, scale) {
    const text = formatDecimal(value, scale, decimalMark());
    return Number.isNaN(text) ? say("Too large") : text;
  },
  apiDecimal: (value, scale) => formatDecimal(value, scale, "."),
  choices: (value) => (value ? JSON.parse(value).join(", ") : ""),
  apiChoices: (value) => (value ? JSON.parse(value) : []),
  hasText: (text, part) => text.includes(part),
  hasChoice: (stored, choice) => Boolean(stored) && JSON.parse(stored).includes(choice),
  length: (text) => [...text].length,
  choiceCount: (stored) => (stored ? JSON.parse(stored).length : 0),
  lower: (text) => text.toLowerCase(),
  round(value, from, to) {
    if (!Number.isSafeInteger(value)) return rt.int(NaN);
    if (from === to) return value + 0;
    if (to > from) {
      const scaled = BigInt(value) * 10n ** BigInt(to - from);
      if (scaled > DECIMAL_MAX || scaled < DECIMAL_MIN) return rt.int(NaN);
      return rt.int(Number(scaled));
    }
    return divRoundBig(BigInt(value), 10n ** BigInt(from - to));
  },
  divRound: (a, b) => divRound(a, b),
  shareRound: (a, b, other) => (b === 0 ? other : divRound(a, b)),
  join: (...values) => values.map(shown).join(""),
  divide: (value, by) => (value - (value % by)) / by + 0,
  share: (value, by, other) => (by === 0 ? other : rt.divide(value, by)),
  // Has the sign of the first number, so that `a / b * b + a % b` is always `a`.
  rest: (value, by) => (value % by) + 0,
  restShare: (value, by, other) => (by === 0 ? other : rt.rest(value, by)),
  year: (date) => Number(date.slice(0, 4)),
  month: (date) => Number(date.slice(5, 7)),
  // 1970-01-01 was a Thursday, and 1 is Monday. A missing date has no weekday, and gives 0 like the others.
  weekday: (date) => (date === "" ? 0 : ((((days(date) + 3) % 7) + 7) % 7) + 1),
  // The Monday that the week starts with. The first day there is, 0001-01-01, was a Monday too.
  week: (date) => rt.later(date, 1 - rt.weekday(date)),
  before: (a, b) => a !== "" && b !== "" && a < b,
  until: (a, b) => a !== "" && b !== "" && a <= b,
  days: (a, b) => (a === "" || b === "" ? 0 : days(a) - days(b)),
  later(date, count) {
    if (date === "") return "";
    const result = new Date((days(date) + count) * DAY);
    const year = result.getUTCFullYear();
    if (!(year >= 1 && year <= 9999) && current.drawing) return "";
    if (!(year >= 1 && year <= 9999)) throw new UserError(400, "The date is too far away.");
    return result.toISOString().slice(0, 10);
  },
  minutes: (a, b) => (a === "" || b === "" ? 0 : minutes(a) - minutes(b)),
  clock(time, count) {
    if (time === "") return "";
    const result = minutes(time) + count;
    if (result >= 0 && result < 24 * 60) {
      return `${String(Math.floor(result / 60)).padStart(2, "0")}:${String(result % 60).padStart(2, "0")}`;
    }
    if (current.drawing) return "";
    throw new UserError(400, "The time is not on the same day.");
  },
  stored: (value) => stored(value),
  // The record another one points to, or an empty one when nothing is chosen.
  get(name, id) {
    current.save();
    const key = `${name}:${id}`;
    let found = current.records.get(key);
    if (found === undefined) {
      const data = findData(current.app, name);
      found = rowById(data, id) ?? data.empty;
      current.records.set(key, found);
    }
    return found;
  },
  // `count` is what each record computes, when it is more than a field.
  fold(name, field, query, count, kind = "count", other = null, date = false) {
    current.save();
    const data = findData(current.app, name);
    if (query.test || count) {
      const found = rows(data, query, null);
      if (kind === "count") return found.length;
      const get = count ?? ((item) => item[field]);
      const values = date ? found.map(get).filter((v) => v !== "") : found.map(get);
      if (kind === "sum") {
        if (values.some((v) => !Number.isSafeInteger(v))) return rt.int(NaN);
        // Like SQLite, only the answer has to fit.
        return rt.int(Number(values.reduce((sum, v) => sum + BigInt(v), 0n)));
      }
      if (!values.length) return other();
      if (!date && values.some((v) => !Number.isSafeInteger(v))) return rt.int(NaN);
      if (kind === "least") return values.reduce((best, v) => (v < best ? v : best));
      if (kind === "most") return values.reduce((best, v) => (v > best ? v : best));
      const total = values.reduce((sum, v) => sum + BigInt(v), 0n);
      return divRoundBig(total, BigInt(values.length));
    }
    const filter = query.where ? ` WHERE ${query.where}` : "";
    const from = sourceOfMany(data, `${field === null ? "" : quoted(field)}${filter}`);
    if (kind === "count") {
      const { answer } = statement(`SELECT COUNT(*) AS answer FROM ${from}${filter}`).get(...query.params);
      return rt.int(answer);
    }
    const col = quoted(field);
    if (kind === "sum") {
      try {
        const { answer } = statement(`SELECT CAST(SUM(${col}) AS TEXT) AS answer FROM ${from}${filter}`).get(
          ...query.params,
        );
        if (answer === null) return 0;
        const total = BigInt(answer);
        if (total > DECIMAL_MAX || total < DECIMAL_MIN) return rt.int(NaN);
        return rt.int(Number(total));
      } catch (error) {
        if (String(error.message).includes("overflow")) return rt.int(NaN);
        throw error;
      }
    }
    if (kind === "least" || kind === "most") {
      const fn = kind === "least" ? "MIN" : "MAX";
      const target = date ? `CASE WHEN ${col} != '' THEN ${col} END` : col;
      const { answer } = statement(`SELECT ${fn}(${target}) AS answer FROM ${from}${filter}`).get(...query.params);
      return answer === null ? other() : answer;
    }
    try {
      const { s, n } = statement(`SELECT CAST(SUM(${col}) AS TEXT) AS s, COUNT(*) AS n FROM ${from}${filter}`).get(
        ...query.params,
      );
      if (!n || s === null) return other();
      return divRoundBig(BigInt(s), BigInt(n));
    } catch (error) {
      if (!String(error.message).includes("overflow")) throw error;
      const found = rows(data, query, null);
      if (!found.length) return other();
      const total = found.reduce((sum, item) => sum + BigInt(item[field]), 0n);
      return divRoundBig(total, BigInt(found.length));
    }
  },
  // One absurd number must not take the screen from everybody. It is shown as too large, and buttons refuse it.
  int(value) {
    if (!Number.isSafeInteger(value) && current.drawing) return NaN;
    if (!Number.isSafeInteger(value)) throw new UserError(400, "The number became too large.");
    return value + 0;
  },
  mask: () => "•••",
};

// Where records are read from: everything, or what the person may see.
const source = (data) => (seesEverything(data) ? data.open : data.own);
const seesEverything = (data) => (seesAll(data, current) && (current.whole || !data.guarded));

// For a question about many records. `used` is the columns and the filters in it. Both ways give the same answer, so
// how long the lines are may be a second old.
const lines = new WeakMap();
function sourceOfMany(data, used) {
  if (!data.places || !MADE.some(({ name }) => used.includes(quoted(name)))) return source(data);
  if (!lines.has(db)) lines.set(db, new Map());
  const known = lines.get(db);
  if (!(known.get(data.name)?.until > performance.now())) known.set(data.name, { n: longest(statement, data), until: performance.now() + 1000 });
  if (known.get(data.name).n <= LONG) return source(data);
  return seesEverything(data) ? data.openRanked : data.ownRanked;
}

// Names come from the compiler and hold only letters, digits and underscores.
const quoted = (name) => `"${name}"`;
const table = (data) => quoted(`data_${data.name}`);
const stored = (value) => (typeof value === "boolean" ? Number(value) : value);
const kept = (field, value) => (field.sealed ? vault.seal(stored(value), field.at) : stored(value));
const fallback = (field) => field.default ?? EMPTY[field.type];

function transaction(work) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    // SQLite has sometimes ended the transaction itself, for example when the disk is full.
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw error;
  }
}

// SQLite ignores case only for the letters a to z.
const folded = (name) => name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

// Precomputes table names, lookups and unique checks once per app version.
function prepare(next) {
  next.byName = new Map();
  for (const data of next.data) {
    next.byName.set(data.name, data);
    data.table = table(data);
    // Letters in names can change case, and what is stored is still the same.
    data.stem = folded(data.name);
    // With places, two more can be read than are stored.
    data.readable = data.places ? [...data.fields, ...MADE] : data.fields;
    data.stepped = data.fields.filter((field) => field.steps);
    for (const field of data.fields) {
      // Records are found by the links to them, and a link is only a number. So is a person.
      field.sealed = files.isFile(field) || (field.personal && field.type !== "Record" && field.type !== "Person");
      // Only roles that see every record may see who there is to choose from.
      field.choosers = (data.seen ?? data.changed)?.roles;
      field.at = folded(`${data.name}.${field.name}`);
    }
    data.own = quoted(`own_${data.name}`);
    // What is read goes through a view where the protected values are open. What is written does not.
    data.open = data.places || data.fields.some((field) => field.sealed) ? quoted(`open_${data.name}`) : data.table;
    // The same two when a line is long. A space in the name, so that no other data has it.
    data.openRanked = quoted(`open line ${data.name}`);
    data.ownRanked = quoted(`own line ${data.name}`);
    data.hasBool = data.readable.some((f) => f.type === "Bool");
    data.allCols = columnsOf(data.readable);
    data.empty = Object.freeze({ _id: 0, ...Object.fromEntries(data.readable.map((f) => [f.name, EMPTY[f.type]])) });
    data.fieldByName = new Map(data.fields.map((f) => [f.name, f]));
    for (const rule of data.rules) {
      if (!rule.unique.length) continue;
      const same = rule.unique
        .map((name) =>
          data.fieldByName.get(name).type === "Text" ? `${quoted(name)} = ? COLLATE NOCASE` : `${quoted(name)} = ?`,
        )
        .join(" AND ");
      rule.sql = `SELECT _id FROM ${data.open} WHERE ${same} AND _id != ?`;
      // SQLite ignores case only for a to z, so other letters take the longer way.
      const wide = rule.unique
        .map((name) =>
          data.fieldByName.get(name).type === "Text"
            ? `length(${quoted(name)}) = ? AND lower_all(${quoted(name)}) = ?`
            : `${quoted(name)} = ?`,
        )
        .join(" AND ");
      rule.wideSql = `SELECT _id FROM ${data.open} WHERE ${wide} AND _id != ?`;
      rule.optional = rule.unique.filter((name) => data.fieldByName.get(name).optional);
    }
  }
}

// What was stored before it was protected is sealed, and what is no longer protected is opened.
let resealed = false;
function reseal(data, find) {
  for (const field of data.fields) {
    const column = quoted(field.name);
    const [call, those] = field.sealed ? ["seal_value", "!="] : ["open_value", "="];
    const { changes } = db
      .prepare(`UPDATE ${data.table} SET ${column} = ${call}(${column}, ?) WHERE typeof(${column}) ${those} 'blob'`)
      .run(field.at);
    const steps = field.type === "Text" ? history.reseal(db, field) : 0;
    if (changes || steps) resealed = true;
  }
  const columns = data.fields.map((field) => quoted(field.name));
  const values = data.fields.map((field, index) => {
    if (!field.sealed) return columns[index];
    const opened = `open_value(${columns[index]}, '${field.at}')`;
    return field.type === "Int" || field.type === "Decimal" || field.type === "Bool"
      ? `CAST(${opened} AS INTEGER)`
      : opened;
  });
  const made = data.places ? counted(data, find) : [];
  // The number of places can be in a record that not everybody sees.
  data.guarded = made.some(({ known }) => known);
  if (data.seen || data.guarded) {
    db.exec(`DROP VIEW IF EXISTS temp.${data.own}`);
    db.exec(`CREATE TEMP VIEW ${data.own} AS ${ownView(data, values, made, find)}`);
    if (made.length) {
      db.exec(`DROP VIEW IF EXISTS temp.${data.ownRanked}`);
      db.exec(`CREATE TEMP VIEW ${data.ownRanked} AS ${ownView(data, values, counted(data, find, true), find, ranked(data))}`);
    }
  }
  if (data.open === data.table) return;
  const opened = values.map((value, index) => `${value} AS ${columns[index]}`);
  if (made.length) {
    const all = counted(data, find, true).map(({ name, sql }) => `${sql} AS ${quoted(name)}`);
    db.exec(`DROP VIEW IF EXISTS temp.${data.openRanked}`);
    db.exec(`CREATE TEMP VIEW ${data.openRanked} AS SELECT _id, ${[...opened, ...all].join(", ")} FROM ${ranked(data)} AS r`);
  }
  for (const { name, sql } of made) opened.push(`${sql} AS ${quoted(name)}`);
  if (made.length) opened.push("r._turn AS _turn");
  db.exec(`DROP VIEW IF EXISTS temp.${data.open}`);
  db.exec(`CREATE TEMP VIEW ${data.open} AS SELECT _id, ${opened.join(", ")} FROM main.${data.table} AS r`);
}

// What is chosen is stored in the order of the code, so that the same choices are the same value for `unique`.
// A choice that the code no longer has stays, last, until somebody chooses again.
function reorder(data, field) {
  const column = quoted(field.name);
  const place = (choice) => (field.choices.includes(choice) ? field.choices.indexOf(choice) : field.choices.length);
  const write = db.prepare(`UPDATE ${data.table} SET ${column} = ? WHERE _id = ?`);
  let strange = 0;
  for (const { _id, value } of db.prepare(`SELECT _id, ${column} AS value FROM ${data.open}`).all()) {
    if (!value) continue;
    const chosen = JSON.parse(value);
    if (chosen.some((choice) => !field.choices.includes(choice))) strange += 1;
    const now = JSON.stringify(chosen.sort((a, b) => place(a) - place(b)));
    if (now !== value) write.run(kept(field, now), _id);
  }
  if (strange) console.log(`${data.name}.${field.name}: ${strange} with a choice that is no longer in the code. It is still shown.`);
}

// A name that was stored for a person becomes the person who has the account now. The names stay in a column of
// their own, because some may belong to nobody, and what cannot be read back should not be thrown away.
function toPeople(data, field) {
  const [name, old] = [quoted(field.name), quoted(`_was_${field.name}`)];
  // Also those of other data, since they can lead here. They are made again after this.
  const views = db.prepare("SELECT name FROM temp.sqlite_master WHERE type = 'view'").all();
  for (const view of views) db.exec(`DROP VIEW temp.${quoted(view.name)}`);
  for (const index of db.prepare(`PRAGMA index_list(${data.table})`).all()) db.exec(`DROP INDEX ${quoted(index.name)}`);
  db.exec(`ALTER TABLE ${data.table} RENAME COLUMN ${name} TO ${old}`);
  db.exec(`ALTER TABLE ${data.table} ADD COLUMN ${name} ${SQL_TYPES.Person} NOT NULL DEFAULT 0`);
  db.prepare(
    `UPDATE ${data.table} SET ${name} = COALESCE((SELECT id FROM main._people p WHERE p.name = open_value(${old}, ?)), 0)`,
  ).run(field.at);
  const { n } = db.prepare(`SELECT COUNT(*) AS n FROM ${data.table} WHERE ${name} = 0 AND open_value(${old}, ?) != ''`).get(field.at);
  if (n) console.log(`${data.name}.${field.name}: ${n} without an account, so they are nobody's own.`);
}

// The values from before are also in the log that SQLite writes to first, so that is emptied.
function forget() {
  // Rewrites the file, so that nothing of what was deleted is left in pages that are not used.
  if (deleted) {
    try {
      db.exec("VACUUM");
    } catch (error) {
      console.error(`The database was not rewritten: ${error.message}`);
    }
  }
  if (resealed || deleted) db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  resealed = false;
  deleted = false;
}

let deleted = false;
const told = new Set();

// Adds. Fields that disappear from the code are deleted by `skimra run`, which has a copy of them, and are
// left alone by `skimra dev`.
function migrate(next) {
  statements.clear();
  if (!next.roles.length && accounts.any()) {
    throw new UserError(
      400,
      "The app has users, so removing roles would open it to everyone. Remove the users first.",
    );
  }
  db.exec(TABLES);
  db.exec(history.TABLES);
  db.exec(files.TABLE);
  if (address && !keepsOld) {
    for (const what of deleteRemoved(db, next)) {
      deleted = true;
      // The same in every space, so it is said once.
      if (!told.has(what)) console.log(`Deleted from the database: ${what}`);
      told.add(what);
    }
  }
  for (const data of next.data) {
    const literal = (field) => {
      const value = stored(fallback(field));
      return typeof value === "string" ? `'${value.replaceAll("'", "''")}'` : String(value);
    };
    const column = (field) =>
      `${quoted(field.name)} ${sqlTypeOf(field)} NOT NULL DEFAULT ${literal(field)}`;
    db.exec(
      `CREATE TABLE IF NOT EXISTS ${data.table} (_id INTEGER PRIMARY KEY AUTOINCREMENT, ${data.fields.map(column).join(", ")})`,
    );
    const existing = new Map(
      db.prepare(`PRAGMA table_info(${data.table})`).all().map((c) => [folded(c.name), c.type]),
    );
    for (const field of data.fields) {
      const type = existing.get(folded(field.name));
      if (type === SQL_TYPES.Text && field.type === "Person") toPeople(data, field);
      else if (!type) db.exec(`ALTER TABLE ${data.table} ADD COLUMN ${column(field)}`);
      else if (type !== sqlTypeOf(field)) {
        throw new UserError(
          400,
          `${data.name}.${field.name} is already stored with another type. Give the field a new name.`,
        );
      }
    }
    if (data.places && !existing.has("_turn")) {
      db.exec(`ALTER TABLE ${data.table} ADD COLUMN _turn INTEGER NOT NULL DEFAULT 0`);
    }
    if (data.keep && !data.keep.after) {
      if (!existing.has("_made")) db.exec(`ALTER TABLE ${data.table} ADD COLUMN _made TEXT NOT NULL DEFAULT ''`);
      // Nobody knows when records from before were made, so their time starts now.
      db.prepare(`UPDATE ${data.table} SET _made = ? WHERE _made = ''`).run(today());
    }
  }
  for (const data of next.data) {
    // After every table is there, since a view can lead to the next one.
    reseal(data, (name) => findData(next, name));
    if (data.places) lineUp(db, data, record);
    for (const field of data.stepped) {
      const n = history.stray(db, data, field);
      if (n) console.log(`${data.name}.${field.name}: ${n} with a value that has no steps, so they cannot change.`);
    }
    for (const field of data.fields.filter((field) => field.type === "Choices")) reorder(data, field);
    // An index of sealed values finds nothing.
    const sealed = (name) => data.fieldByName.get(name).sealed;
    for (const column of data.indexes) {
      const index = quoted(`index_${data.name}.${column}`);
      if (sealed(column)) db.exec(`DROP INDEX IF EXISTS ${index}`);
      else db.exec(`CREATE INDEX IF NOT EXISTS ${index} ON ${data.table} (${quoted(column)})`);
    }
    for (const rule of data.rules) {
      if (!rule.unique.length) continue;
      const open = rule.unique.filter((name) => !sealed(name));
      if (open.length < rule.unique.length) {
        db.exec(`DROP INDEX IF EXISTS ${quoted(`unique_${data.name}.${rule.unique.join(".")}`)}`);
      }
      if (!open.length) continue;
      const cols = open
        .map((name) =>
          data.fieldByName.get(name).type === "Text" ? `${quoted(name)} COLLATE NOCASE` : quoted(name),
        )
        .join(", ");
      db.exec(
        `CREATE INDEX IF NOT EXISTS ${quoted(`unique_${data.name}.${open.join(".")}`)} ON ${data.table} (${cols})`,
      );
    }
  }
}

function record(fields, row) {
  const item = { _id: row._id };
  for (const field of fields) {
    item[field.name] = field.type === "Bool" ? row[field.name] === 1 : row[field.name];
  }
  return item;
}

// The column keeps its first spelling in SQLite, so the current one is asked for by name.
const columnsOf = (fields) =>
  ["_id", ...fields.map((f) => `${quoted(f.name)} AS ${quoted(f.name)}`)].join(", ");

const collators = { en: new Intl.Collator("en", { numeric: true }), sv: new Intl.Collator("sv", { numeric: true }) };

// The same order as `sorted` asks SQLite for, with texts the way people sort them. The newest comes first
// among equals, and records without a date come last.
function comparing(order) {
  const collator = collators[current.app.language];
  return (a, b) => {
    for (const { field, down, text } of order) {
      const [one, two] = [a[field], b[field]];
      if (one === two) continue;
      if (!text && (one === "" || two === "")) return one === "" ? 1 : -1;
      const found = text ? collator.compare(one, two) : one < two ? -1 : 1;
      if (found) return down ? -found : found;
    }
    return b._id - a._id;
  };
}
const sorted = (order) =>
  order.map(({ field, down }) => `${quoted(field)} = '', ${quoted(field)} ${down ? "DESC" : "ASC"}, `).join("");

// Keeps the first `limit` items.
function topK(items, order, limit) {
  if (limit === 0) return [];
  const cmp = comparing(order);
  if (limit === null || items.length <= limit * 2) {
    items.sort(cmp);
    return limit === null ? items : items.slice(0, limit);
  }
  const heap = items.slice(0, limit);
  const siftDown = (i) => {
    while (true) {
      let worst = i;
      const left = i * 2 + 1;
      const right = left + 1;
      if (left < limit && cmp(heap[left], heap[worst]) > 0) worst = left;
      if (right < limit && cmp(heap[right], heap[worst]) > 0) worst = right;
      if (worst === i) break;
      const tmp = heap[i];
      heap[i] = heap[worst];
      heap[worst] = tmp;
      i = worst;
    }
  };
  for (let i = (limit >> 1) - 1; i >= 0; i--) siftDown(i);
  for (let i = limit; i < items.length; i++) {
    if (cmp(items[i], heap[0]) < 0) {
      heap[0] = items[i];
      siftDown(0);
    }
  }
  return heap.sort(cmp);
}

// Finds the records where each word is somewhere in what is searched. It is done here and never in SQL, so
// protected values are treated like others, and what someone looks for is not part of any question.
function seeker({ columns, values }, text) {
  const words = lower(text.normalize("NFC")).split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const late = Date.now() + MAX_SEEK;
  let looked = 0;
  const seek = {
    columns,
    found: 0,
    stopped: false,
    fits(item) {
      if (!seek.stopped && ++looked % 64 === 0) seek.stopped = Date.now() > late;
      if (seek.stopped) return false;
      const texts = values(item).map((value) => lower(shown(value).normalize("NFC")));
      const fits = words.every((word) => texts.some((text) => text.includes(word)));
      if (fits) seek.found += 1;
      return fits;
    },
  };
  return seek;
}

// `limit` is null when every record is needed.
function rows(data, { where, params, test, columns, order }, limit, seek = null) {
  const fields = columns ? data.readable.filter((f) => columns.includes(f.name)) : data.readable;
  const filter = where ? ` WHERE ${where}` : "";
  const byText = order.some((by) => by.text);
  const orderSql = byText ? "" : ` ORDER BY ${sorted(order)}_id DESC`;
  const cache = current.drawing && !current.whole && !test && !seek && current.queries;
  const queryKey = cache
    ? JSON.stringify([current.space, current.user?.role ?? "", data.name, source(data), columns, where, sorted(order), limit, params])
    : null;
  if (queryKey && cache.has(queryKey)) return cache.get(queryKey);
  const wasSaw = current.sawPersonal;
  if (queryKey) current.sawPersonal = false;
  const finish = (result) => {
    if (queryKey) {
      if (!current.sawPersonal && result.length > 0 && cache.size < MAX_DRAWN) cache.set(queryKey, result);
      current.sawPersonal = wasSaw || current.sawPersonal;
    }
    return result;
  };
  try {
    // Without a JS filter, only what decides which records come first is asked for, and then the winners are loaded.
    const deciding = [...new Set([...order.map((by) => by.field), ...(seek?.columns ?? [])])];
    if ((byText || seek) && limit !== null && test === null && fields.length > deciding.length) {
      const wanted = deciding.map((name) => `, ${quoted(name)} AS ${quoted(name)}`).join("");
      let thin = statement(`SELECT _id${wanted} FROM ${sourceOfMany(data, wanted + filter + orderSql)}${filter}${orderSql}`).all(...params);
      if (seek) thin = thin.filter(seek.fits);
      const winners = byText ? topK(thin, order, limit) : thin.slice(0, limit);
      if (!winners.length) return finish([]);
      const cols = columns ? columnsOf(fields) : data.allCols;
      const hasBool = columns ? fields.some((f) => f.type === "Bool") : data.hasBool;
      const byId = statement(`SELECT ${cols} FROM ${source(data)} WHERE _id = ?`);
      return finish(
        winners.map(({ _id }) => {
          const row = byId.get(_id);
          return hasBool ? record(fields, row) : row;
        }),
      );
    }
    // SQLite cannot answer every filter, or sort texts the way people do.
    const all = limit === null || test !== null || byText || seek;
    const cols = columns ? columnsOf(fields) : data.allCols;
    const found = statement(
      `SELECT ${cols} FROM ${sourceOfMany(data, cols + filter + orderSql)}${filter}${orderSql}${all ? "" : ` LIMIT ${limit}`}`,
    ).all(...params);
    const hasBool = columns ? fields.some((f) => f.type === "Bool") : data.hasBool;
    let items = hasBool ? found.map((row) => record(fields, row)) : found;
    if (test) items = items.filter(test);
    if (seek) items = items.filter(seek.fits);
    if (byText) return finish(topK(items, order, limit));
    return finish(limit === null ? items : items.slice(0, limit));
  } catch (error) {
    if (queryKey) current.sawPersonal = wasSaw || current.sawPersonal;
    throw error;
  }
}

function rowById(data, id) {
  const row = statement(`SELECT ${data.allCols} FROM ${source(data)} WHERE _id = ?`).get(id);
  return row ? (data.hasBool ? record(data.readable, row) : row) : null;
}

function existsById(data, { where, params, test }, id) {
  if (!Number.isInteger(id)) return false;
  if (test) {
    const item = rowById(data, id);
    return item !== null && test(item);
  }
  const filter = where ? `_id = ? AND (${where})` : `_id = ?`;
  return Boolean(statement(`SELECT 1 FROM ${source(data)} WHERE ${filter}`).get(id, ...params));
}

const findData = (from, name) => from.byName.get(name);
const nameOf = (field) => field.label ?? field.name.replaceAll("_", " ");
const describe = (field) => {
  const { name, type, decimals, label, choices, optional, target } = field;
  const some = choices.map((choice) => ({ value: choice, label: choice }));
  if (type === "Person") return { name, type: "Record", label, optional, choices: listOf(field, people) };
  const extra = type === "Decimal" ? { decimals } : {};
  return { name, type, ...extra, label, optional, choices: target ? listOf(target) : some };
};

// The people to choose from, which are those with an account.
function people(field) {
  if (!current.whole && !field.choosers?.includes(current.user?.role)) return [];
  const known = accounts.people().filter((person) => current.app.roles.includes(person.role));
  return known.map((person) => ({ value: String(person.id), label: person.name }));
}

// The records to choose from are put in the page once, however many buttons ask for one.
function listOf(target, make = records) {
  const listed = current.screenListed ?? current.listed;
  if (!listed.has(target)) {
    const id = current.screenListed ? `${current.screen}:${listed.size}` : String(listed.size);
    listed.set(target, [id, make(target)]);
  }
  return listed.get(target)[0];
}

const clip = (text) => (text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL - 1)}…` : text);

// People choose a record by its first field, or by what the data says is shown.
function recordLabel(data, item) {
  if (data.shown) return shown(data.shown(item));
  const [{ name, type, decimals }] = data.fields;
  const value = item[name];
  if (type === "Person") return shown(rt.person(value));
  if (type === "Decimal") return rt.decimal(value, decimals);
  return type === "Choices" ? rt.choices(value) : shown(value);
}

function records(target) {
  let cached = current.choices.get(target);
  if (cached) return cached;
  const data = findData(current.app, target.data);
  const query = target.query();
  if (!query.test && !data.shown) query.columns = [data.fields[0].name];
  cached = rows(data, query, MAX_CHOICES)
    .map((item) => ({ value: String(item._id), label: clip(recordLabel(data, item)) }))
    .sort((a, b) => collators[current.app.language].compare(a.label, b.label));
  current.choices.set(target, cached);
  return cached;
}
const visible = (data) => data.fields.filter((field) => field.default === undefined);
const shown = (value) => {
  if (typeof value === "boolean") return say(value ? "Yes" : "No");
  return Number.isNaN(value) ? say("Too large") : String(value);
};

function allowed(from, screen, user) {
  return meant(from, screen, user) && !shutFor(screen, user);
}

// Whether the screen is for this role, open or not.
function meant(from, screen, user) {
  if (!from.roles.length || screen.anyone) return true;
  return user !== null && from.roles.includes(user.role) && screen.who.includes(user.role);
}

// A purpose with `open for` shows nothing until this person has opened it.
const shutFor = (screen, user) => Boolean(screen.opens) && !(user?.open && Object.hasOwn(user.open, screen.opens));

// What decides which screens somebody gets. Whatever is shared or compared has all of it.
const seat = (user) => (user ? [user.role, ...Object.keys(user.open ?? {}).sort()].join(" ") : "");

// A value for a page of its own, which decides itself how it looks. A too large number is missing.
const raw = (value, optional) => ((optional && value === "") || Number.isNaN(value) ? null : value);

// The value that a button in an api asks for, as it can be sent back.
function sendable(field, value) {
  if (field.type === "Record" || field.type === "Person") return value ? String(value) : null;
  if (field.type === "Decimal") return raw(formatDecimal(value, field.decimals, "."), false);
  if (field.type === "Choices") return value ? JSON.parse(value) : [];
  return raw(value, field.optional);
}

// About how much the choices of a field take, where they are repeated for each record.
function weight(choices, listed, known) {
  if (typeof choices !== "string") return choices.reduce((sum, { value }) => sum + 30 + 2 * value.length, 0);
  if (!known.has(choices)) {
    const [, all] = [...listed.values()].find(([id]) => id === choices);
    known.set(choices, all.reduce((sum, { label }) => sum + 30 + label.length, 0));
  }
  return known.get(choices);
}

// What an api gives: names with values, instead of elements in a row.
function given(nodes, listed) {
  const filled = (fields) =>
    fields.map((field) => (typeof field.choices === "string" ? { ...field, choices: listed.get(field.choices) } : field));
  const one = (node) => {
    if (node.kind === "value") return node.value;
    if (node.kind === "form") return { reason: node.open?.reason, fields: filled(node.fields) };
    if (node.kind !== "list") return node.fields.length ? { asks: filled(node.fields) } : {};
    const items = node.items.map((item) => ({ id: item.id, ...given(item.nodes, listed) }));
    return { items, more: Boolean(node.more || node.full) };
  };
  return Object.fromEntries(nodes.map((node) => [node.name, one(node)]));
}

// `show` is how many records a list may hold, or null for all of them.
// `searches` is what the page searches for. `TRIAL` instead of a user draws everything, to try a new version.
const TRIAL = Object.freeze({});
function filePath(space, screen, ref) {
  return ref ? `${space ? "/s/" + space : ""}/files/${screen}/${ref}` : null;
}

function draw(from, screens, show, who, limit, searches, shared = null, space = "", visit = null) {
  const user = who === TRIAL ? null : who;
  begin(from, user);
  current.whole = who === TRIAL;
  current.drawing = true;
  current.space = space ?? "";
  const canShare = Boolean(shared && who !== TRIAL && !searches?.size);
  current.queries = canShare ? shared.queries : null;
  const late = limit ? Date.now() + limit.ms : 0;
  return screens.map((screen) => {
    const screenKey = canShare ? `${current.space}:${user?.role ?? ""}:${show}:${screen.name}` : null;
    if (screenKey && shared.screens.has(screenKey)) {
      const cached = shared.screens.get(screenKey);
      for (const [id, choices] of cached.listed) current.listed.set(id, [id, choices]);
      return cached.json;
    }
    current.records.clear();
    current.choices.clear();
    current.personal = false;
    current.sawPersonal = false;
    current.screen = screen.name;
    const screenListed = new Map();
    current.screenListed = screenListed;
    let nodes = [];
    let id = null;
    let outer = null;
    let size = 0;
    let cutAny = false;
    // In an api, what the next thing is called.
    let called;
    const weights = new Map();
    const add = (node) => {
      size += 60 + (node.value?.length ?? 0);
      for (const field of node.fields ?? []) {
        size += 100 + String(field.value ?? "").length;
        if (screen.api) size += weight(field.choices, screenListed, weights);
      }
      if (screen.api) node.name = called;
      nodes.push(node);
    };
    const ui = {
      named: (name) => (called = name),
      file(image, ref, name, key) {
        const field = findData(from, name).fieldByName.get(key);
        const value = filePath(space, from.screens.indexOf(screen), ref);
        if (ref && visit) visit(field, id, ref, image);
        if (screen.api) add({ kind: "value", value });
        else if (value) add({ kind: image ? "image" : "file", value, label: nameOf(field) });
      },
      value: (value, optional) => add({ kind: "value", value: raw(value, optional) }),
      heading: (value) => add({ kind: "heading", value: shown(value) }),
      text: (value) => add({ kind: "text", value: shown(value) }),
      warning: (value) => add({ kind: "warning", value: shown(value) }),
      link: (to, value) => add({ kind: "link", to, value: shown(value) }),
      open: (to, value) => add({ kind: "open", to, value: shown(value) }),
      print: (label) => add({ kind: "print", value: label ?? say("Print") }),
      export(label, id) {
        const { who } = from.exports[id];
        if (!user || !who.length || who.includes(user.role)) add({ kind: "export", value: label ?? say("Download"), id });
      },
      button(value, action, values) {
        const { asks, data, who, removes, adds } = from.actions[action];
        if (user && who.length && !who.includes(user.role)) return;
        const fields = asks.map((name, index) => {
          const field = findData(from, data).fieldByName.get(name);
          let value = values[index] || values[index] === false ? values[index] : "";
          if (files.isFile(field)) value = screen.api ? null : Boolean(values[index]);
          else if (screen.api) value = sendable(field, values[index]);
          else if (field.type === "Decimal") value = formatDecimal(values[index], field.decimals, decimalMark());
          else if (field.type === "Choices") value = values[index] ? JSON.parse(values[index]) : [];
          const asked = { ...describe(field), value };
          // Only the steps that there are from here. The server tests them again.
          const next = field.steps && history.choices(field, value);
          if (next) asked.choices = asked.choices.filter((choice) => next.includes(choice.value));
          return asked;
        });
        add({ kind: fields.length ? "ask" : "button", value: shown(value), action, id, outer, fields, removes, adds });
      },
      history(id, name, stepped, person) {
        const data = findData(from, name);
        if (!maySee(data, id, current, statement, (other) => findData(from, other))) return;
        const { steps, more } = history.read(statement, data, data.fieldByName.get(stepped), id);
        const told = steps.map(({ was, became, person: by, role, day, at }) => {
          const who = person && (by ? rt.person(by) : role && labelOf(role, from));
          const value = was === "" ? say("Imported as {to}", { to: became }) : say("{from} to {to}", { from: was, to: became });
          return { value, at: `${day} ${at}`, who: who || undefined };
        });
        size += 200 * told.length;
        add({ kind: "history", steps: told, more: more || undefined, empty: say("Nothing has happened yet.") });
      },
      // `reason` is only there on a screen for anyone, and tells them why they are asked.
      form(name, label, reason) {
        const fields = visible(findData(from, name)).map(describe);
        const open = reason === undefined ? undefined : { reason, days: from.space?.days };
        add({ kind: "form", data: name, label: label ?? say("Add"), fields, open });
      },
      list(name, query, empty, body, search) {
        const around = { nodes, id, outer };
        const label = called;
        outer = id;
        // One extra tells whether there are more.
        const text = (search && searches?.get(search.id)) || "";
        const seek = text ? seeker(search, text) : null;
        const found = rows(findData(from, name), query, show === null ? null : show + 1, seek);
        const more = show !== null && found.length > show;
        const items = [];
        let cut = false;
        for (const item of more ? found.slice(0, show) : found) {
          // A screen that has grown too large or taken too long shows the first of the rest.
          // What there is to choose from is repeated in an api, so there the size weighs more than the first of the rest.
          const least = screen.api && limit && size > limit.size ? 1 : LEAST;
          cut = Boolean(limit) && items.length >= least && (size > limit.size || Date.now() > late);
          if (cut) break;
          nodes = [];
          id = item._id;
          body(item);
          items.push({ id: item._id, nodes });
        }
        if (cut) cutAny = true;
        ({ nodes, id, outer } = around);
        const full = cut || (more && show >= MAX_SHOW) ? items.length : undefined;
        const next = more && !full ? STEPS.find((step) => step > show) : undefined;
        const looked = search && { id: search.id, by: search.by, text, found: seek?.found, stopped: seek?.stopped };
        const list = { kind: "list", data: name, empty: empty ?? say("Nothing here yet."), items, more: next, full, search: looked };
        if (screen.api) list.name = label;
        nodes.push(list);
      },
    };
    screen.render(ui);
    current.screenListed = null;
    const listed = [...screenListed.values()];
    const made = screen.api
      ? given(nodes, new Map(listed))
      : { name: screen.name, label: screen.label, anyone: screen.anyone || undefined, nodes };
    for (const [id, choices] of listed) current.listed.set(id, [id, choices]);
    if (!shared) return made;
    const json = JSON.stringify(made);
    if (screenKey && !current.personal && !cutAny && shared.screens.size < MAX_DRAWN) {
      shared.screens.set(screenKey, { json, listed });
    }
    return json;
  });
}

// Only known errors are shown. The rest go to the terminal.
function failure(error) {
  const known = error instanceof UserError;
  const message = known ? error.message : "The app could not be drawn.";
  console.error(known ? message : `Internal error: ${error.message}`);
  return { code: "R001", line: 0, col: 0, len: 0, message, hint: "Change the code and save again.", source: "" };
}

const UNSEEN = {
  code: "R002",
  line: 0,
  col: 0,
  len: 0,
  message: "The latest version of the app has an error.",
  hint: "The terminal shows what is wrong.",
  source: "",
};

const labelOf = (role, from = app) => from.roleLabels[from.roles.indexOf(role)] ?? role;

// Where anyone starts a space of their own.
function front() {
  const data = findData(app, app.space.data);
  begin(app);
  return { welcome: app.front, title: app.label ?? app.name, fields: visible(data).map(describe), days: app.space.days };
}

const signedIn = (user) => (user && app.roles.length ? { ...user, id: undefined, ends: undefined, open: undefined, label: labelOf(user.role) } : null);

// The apis that somebody asks for. One that does not exist and one that is not for them get the same answer.
function asking(names, user) {
  if (!app) throw new UserError(503, "The app is starting. Try again soon.");
  const apis = names.map((name) => app.screens.find((screen) => screen.api && screen.name === name));
  if (!apis.length || !apis.every((api) => api && meant(app, api, user))) refused(user);
  if (apis.some((api) => shutFor(api, user))) throw new UserError(403, "It has to be opened first.", {}, "open");
  return apis;
}

function refused(user) {
  if (app.roles.length && !user) throw new UserError(401, app.space ? "Enter your code first." : "Log in first.");
  throw new UserError(403, "You cannot use this.");
}

// What a page of its own gets, as JSON. It is drawn and shared like the screens, but never together with them.
function give(user, show, drawn, names, space) {
  // A stream can outlive a version. One from before the app got spaces has no database that fits, and the reverse.
  if (app && Boolean(app.space) !== Boolean(space)) throw new UserError(404, "The page does not exist.");
  const apis = asking(names, user);
  const key = `api:${space}:${names}:${seat(user)}:${show}:${app.perPerson ? (user?.id ?? "") : ""}`;
  let data = drawn.views.get(key);
  if (!data) {
    try {
      const made = draw(app, apis, show, user, app.space ? DRAW_SPACE : DRAW, null, drawn, space);
      data = `{${made.map((json, index) => `${JSON.stringify(names[index])}:${json}`).join(",")}}`;
    } catch (error) {
      failure(error);
      throw new UserError(500, "Something went wrong.");
    }
    if (drawn.views.size >= MAX_DRAWN) drawn.views.delete(drawn.views.keys().next().value);
    drawn.views.set(key, data);
  }
  const rest = JSON.stringify({ contract: app.contract, user: signedIn(user) });
  return `${rest.slice(0, -1)},"data":${data}}`;
}

// What one person may see, as JSON. Nothing from the database is sent before login.
// `drawn` shares screens during one broadcast between people who see the same thing.
function view(user, show, drawn, space, searches, program) {
  // The terms are for anyone to read, before anything is sent.
  const hidden = { ...state, openid: openid?.options, screens: [], user: null, login: false, terms: app?.terms ?? undefined };
  const closed = app?.roles.length && !user;
  // Errors quote the code, which is not for someone who has not logged in.
  if (state.errors.length && (closed || (!app && (accounts.any() || spaces.count())))) hidden.errors = [UNSEEN];
  if (!app) return JSON.stringify(hidden);
  if (app.space && !space) return JSON.stringify({ ...hidden, front: front() });
  const open = closed && app.screens.some((screen) => screen.anyone && !screen.api);
  // A space has codes instead of users.
  const way = !closed ? {} : app.space ? { enter: true } : door();
  if (closed && !open) return JSON.stringify({ ...hidden, ...way });
  const key = `${space}:${seat(user)}:${show}:${app.perPerson ? (user?.id ?? "") : ""}:${JSON.stringify([...searches])}`;
  let entry = drawn.views.get(key);
  if (!entry) {
    try {
      const screens = app.screens.filter((screen) => !screen.api && allowed(app, screen, user));
      const made = `[${draw(app, screens, show, user, app.space ? DRAW_SPACE : DRAW, searches, drawn, space).join(",")}]`;
      entry = { screens: made, lists: JSON.stringify(Object.fromEntries(current.listed.values())) };
    } catch (error) {
      // Stored values can make a screen impossible to draw. The other pages must keep working.
      entry = { failed: failure(error) };
    }
    if (drawn.views.size >= MAX_DRAWN) drawn.views.delete(drawn.views.keys().next().value);
    drawn.views.set(key, entry);
  }
  const { screens, lists, failed } = entry;
  if (failed) {
    const errors = closed ? [UNSEEN] : [...state.errors, failed];
    return JSON.stringify({ ...hidden, ...way, errors });
  }
  const signed = signedIn(user);
  const owner = user && app.space?.role === user.role;
  const codes = owner ? app.roles.map((role) => ({ role, label: labelOf(role) })) : undefined;
  const receipts = (closed && app.data.some((data) => data.receipt)) || undefined;
  const rest = JSON.stringify({ ...hidden, ...way, user: signed, people: program ? undefined : peopleFor(user), codes, receipts, ...openable(user, false), screens: undefined });
  return `${rest.slice(0, -1)},"lists":${lists},"screens":${screens}}`;
}

// What this person can open, with the reason, and what is open now. `at` is where a closed one stands among the others.
function openable(user, api) {
  if (!user || !app.purposes.length) return {};
  const mine = app.screens.filter((screen) => Boolean(screen.api) === api && meant(app, screen, user));
  const purpose = (screen) => app.purposes.find((p) => p.name === screen.opens);
  const all = mine.map((screen, at) => ({ at, name: screen.name, label: screen.label ?? undefined, ...(screen.opens && { purpose: screen.opens }), screen }));
  const said = ({ screen, ...rest }) => rest;
  return {
    closed: all.filter(({ screen }) => shutFor(screen, user)).map((one) => ({ ...said(one), reason: purpose(one.screen).reason, hours: purpose(one.screen).hours })),
    open: all.filter(({ screen }) => screen.opens && !shutFor(screen, user)).map((one) => ({ name: one.name, purpose: one.purpose, until: new Date(user.open[one.purpose]).toISOString() })),
  };
}

// Somebody opens a purpose for themselves, after having read why. A page of its own says which contract it was made for.
function openUp(input, token, user) {
  // The contract is about the apis alone, so it says nothing about a purpose that only a screen has.
  const own = input.version === undefined;
  if (!own) changeable(input);
  else if (!app?.contract || input.contract !== app.contract) throw new UserError(409, "The app has been updated. Try again.");
  const purpose = app.purposes.find((p) => p.name === input.purpose);
  const may = (who) => app.screens.some((screen) => screen.opens === purpose.name && (screen.api || !own) && meant(app, screen, who));
  // The same answer for one that does not exist.
  if (!purpose) refused(user);
  const opens = transaction(() => accounts.open(token, purpose.name, purpose.hours, may));
  if (!opens) refused(user);
  opens();
  for (const [page, client] of clients) if (client.token === token) queue(page, client);
}

// What the page People shows, to those who have it.
function peopleFor(user) {
  const roles = invitable(app, user);
  if (!roles.length) return undefined;
  const named = (role) => ({ role, label: labelOf(role) });
  const known = reachable(accounts, roles, user);
  return {
    roles: roles.map(named),
    accounts: known.map(({ name, role, ready, used, ends }) => ({ name, ...named(role), ends: ends ? today(new Date(ends)) : undefined, ready: Boolean(ready), used: Boolean(used) })),
  };
}

const isProgram = (token) => Boolean(token?.startsWith("Bearer "));

// From the page People, which is Skimra's own. A program with a token has no use for it.
function manage(input, token, response) {
  if (isProgram(token)) throw new UserError(403, "You cannot use this.");
  if (!accounts.who(token)) throw new UserError(401, "Log in first.");
  changeable(input);
  const code = changePeople(main.db, accounts, app, token, input, () => room("invited", MAX_INVITED));
  // Counted when it is done, so that a name that is taken uses up nothing.
  if (input.do === "add") note("invited");
  // The link is only in this answer, and nothing keeps it.
  if (code) answer(response, { code }, { "cache-control": "no-store" });
  else response.writeHead(204).end();
  broadcast();
  // Streams of a session that has ended are sent the login, or the refusal, and then closed.
  for (const [page, client] of clients) {
    if (!client.token || accounts.who(client.token)) continue;
    client.once = true;
    queue(page, client);
  }
}

// How to create the first user is no business of strangers.
const door = () => ({ login: true, empty: !address && !openid?.options.automatic && !accounts.any() });

// A space has visits of its own, and the front page has none at all.
const visitorOf = (space, token) => (space ? spaces.who(space, token) : app?.space ? null : accounts.who(token));

function shut(id) {
  const store = opened.get(id);
  if (!store) return;
  if (store.db === db) use(main);
  store.db.close();
  opened.delete(id);
}

// Works with one space from here on. It is brought up to date the first time a version of the app uses it.
function enter(id) {
  const store = opened.get(id) ?? lock(openDatabase(spaces.path(id)), id);
  opened.delete(id);
  opened.set(id, store);
  if (opened.size > MAX_OPEN) shut(opened.keys().next().value);
  use(store);
  if (store.version === version) return;
  // The limit is for what is stored, not for bringing a full space up to date.
  db.exec("PRAGMA max_page_count = 1073741823");
  transaction(() => migrate(app));
  forget();
  db.exec(`PRAGMA max_page_count = ${MAX_SPACE_PAGES}`);
  store.version = version;
}

// What pages have not taken yet, kept once for all who wait for the same.
const held = new Map();
let unread = 0;

function release(client) {
  const waiting = client.busy;
  if (!waiting) return;
  client.busy = null;
  if (--waiting.pages) return;
  held.delete(waiting.id);
  unread -= waiting.bytes.length;
}

// The connection goes too. Ending only the answer would keep what waits for it.
function drop(response, client) {
  clients.delete(response);
  release(client);
  client.socket.destroy();
}

// Closes the pages that have waited longest to take what they were sent, until there is room.
function shed(needed) {
  const stuck = [...clients].filter(([, client]) => client.busy && Date.now() - client.wrote > STUCK);
  for (const [response, client] of stuck.sort(([, a], [, b]) => a.wrote - b.wrote)) {
    if (unread + needed <= MAX_UNREAD) return;
    drop(response, client);
  }
}

// What a page searches for is kept with its connection and nowhere else. A new version of the app can have
// other lists, so then the page has to say it again.
const NOTHING = new Map();
const searching = (client) => (client.search?.version === version ? client.search.texts : NOTHING);

// Pages in a space share what is drawn, but not when they search. When the space may search next, so that
// many pages that search in one do not take the server from the others.
const rested = new Map();
function waits(response, client) {
  const wait = (rested.get(client.space) ?? 0) - Date.now();
  if (!client.space || !searching(client).size || wait <= 0) return false;
  client.timer ??= setTimeout(() => {
    client.timer = null;
    queue(response, client);
  }, wait);
  return true;
}

function search({ page, list, text }, space, token) {
  const [response, client] = [...clients].find(([, { id }]) => id !== undefined && id === page) ?? [];
  // The number of a page is a secret, and it still only works for whoever opened the page.
  if (!client || client.space !== space || client.token !== token) {
    throw new UserError(409, "The search did not work. Try again soon.");
  }
  const screen = Number.isInteger(list) && app.screens[app.searches[list]];
  if (!screen || !allowed(app, screen, visitorOf(space, token))) throw new UserError(403, "You cannot search here.");
  if (typeof text !== "string" || text.length > MAX_SEARCH) throw new UserError(400, "The search is too long.");
  if (client.search?.version !== version) client.search = { version, texts: new Map() };
  if (text) client.search.texts.set(list, text);
  else client.search.texts.delete(list);
  queue(response, client);
}

// `drawn` lets pages that are sent at the same time share what is drawn. Only `turn` calls this.
function send(response, client, drawn) {
  if (response.destroyed || response.writableEnded) return;
  // A page that is still taking the last message gets what is newest when it is done.
  if (client.busy) return void (client.behind = true);
  if (waits(response, client)) return;
  client.behind = false;
  const nothing = () => ({ ...state, screens: [], user: null, login: false });
  let prepared = null;
  let text;
  let anonKey = null;
  try {
    client.gone = Boolean(client.space && app && !spaces.exists(client.space));
    if (client.gone && client.api) throw new UserError(404, "The page does not exist.");
    if (client.gone) text = JSON.stringify({ ...nothing(), errors: [], gone: true });
    else {
      if (client.space && app) enter(client.space);
      else use(main);
      const user = visitorOf(client.space, client.token);
      client.role = user?.role;
      client.seat = seat(user);
      const searches = searching(client);
      if (!user && app && !searches.size) {
        anonKey = client.api ? `api:${client.space}:${client.api}:${client.show}:${client.plain}` : `${client.space ?? ""}:${client.show}`;
        prepared = drawn.sent.get(anonKey) ?? null;
      }
      if (!prepared) {
        const started = Date.now();
        text = client.api ? give(user, client.show, drawn, client.api, client.space) : view(user, client.show, drawn, client.space, searches, isProgram(client.token));
        if (client.space && searches.size) rested.set(client.space, started + (Date.now() - started) * SEEK_SHARE);
      }
    }
  } catch (error) {
    if (client.api) return void turnAway(response, client, error);
    anonKey = null;
    text = JSON.stringify({ ...nothing(), errors: [failure(error)] });
  }
  if (!prepared) {
    const bytes = Buffer.from(client.plain ? text : `data: ${text}\n\n`);
    const id = createHash("sha256").update(bytes).digest("base64");
    prepared = { id, bytes };
    if (anonKey && drawn.sent.size < MAX_DRAWN) drawn.sent.set(anonKey, prepared);
  }
  const { id, bytes } = prepared;
  let waiting = held.get(id);
  if (!waiting) {
    if (unread + bytes.length > MAX_UNREAD) shed(bytes.length);
    // No room now, so it is tried again shortly.
    if (unread + bytes.length > MAX_UNREAD) return void (client.behind = true);
    held.set(id, (waiting = { id, bytes, pages: 0 }));
    unread += bytes.length;
  }
  waiting.pages += 1;
  client.busy = waiting;
  client.wrote = Date.now();
  if (client.plain) response.writeHead(200, client.space ? { ...JSON_NOW, ...UNLISTED } : JSON_NOW);
  response.write(waiting.bytes, () => {
    release(client);
    if (client.behind && !client.once) queue(response, client);
  });
}

// A stream ends when it has nothing more to give. Whoever asks again is told why.
function turnAway(response, client, error) {
  clients.delete(response);
  if (client.plain) refuse(response, error);
  else response.end();
}

// Pages that are to be told what is new, for each space. They are drawn a little at a time and the
// spaces take turns, so that one with much to draw does not keep the others waiting.
const due = new Map();
const freshDrawn = () => ({ views: new Map(), screens: new Map(), queries: new Map(), sent: new Map() });
let together = freshDrawn();
let turning = false;

function queue(response, client) {
  const space = client.space ?? "";
  if (!due.has(space)) due.set(space, new Set());
  due.get(space).add(response);
  if (!turning) turning = Boolean(setImmediate(turn));
}

function turn() {
  const started = performance.now();
  turning = false;
  for (const [space, pages] of due) {
    const [response] = pages;
    pages.delete(response);
    // To the back of the line.
    due.delete(space);
    if (pages.size) due.set(space, pages);
    const client = clients.get(response);
    if (client) send(response, client, together);
    // There was no room for the answer.
    if (client?.plain && !response.headersSent) refuse(response, new UserError(429, "Too many attempts. Try again later."));
    if (client?.once && !response.destroyed) response.end();
    if (performance.now() - started > 2) break;
  }
  if (due.size) turning = Boolean(setImmediate(turn));
  else together = freshDrawn();
}

// `space` limits it to the pages of one space.
function broadcast(space) {
  // What was drawn before is old.
  together = freshDrawn();
  filesSeen = new Map();
  for (const [response, client] of clients) {
    if (!client.once && (space === undefined || client.space === space)) queue(response, client);
  }
}

// Its pages are told, and then nothing of it is left.
function close(id) {
  shut(id);
  spaces.remove(id);
  rested.delete(id);
  broadcast(id);
}

// Removes spaces that have not been changed for as long as the app keeps them.
function expire() {
  try {
    use(main);
    if (!app?.space) return;
    for (const id of spaces.older(app.space.days)) close(id);
    spaces.sweep();
  } catch (error) {
    console.error("Internal error:", error.message);
  }
}
if (!importing) setInterval(expire, HOURLY);
if (!importing) setInterval(() => accounts?.forgetOld(), HOURLY);

// A session can expire, and an account can change from the command line.
// What is on a screen can depend on the day, and in some apps on the minute.
const moment = () => (app?.clock ? `${today()} ${now()}` : today());
let drawnAt = moment();
if (!importing) setInterval(() => {
  try {
    if (drawnAt !== moment()) {
      drawnAt = moment();
      broadcast();
    }
    if (accounts?.settle()) broadcast();
    // A space can be removed from the command line.
    for (const id of [...opened.keys()]) {
      if (spaces.exists(id)) continue;
      shut(id);
      spaces.sweep();
    }
    for (const [response, client] of clients) {
      if (client.once) continue;
      // There was no room to send to it last time.
      if (client.behind && !client.busy) queue(response, client);
      if (client.space && !spaces.exists(client.space)) {
        if (!client.gone) queue(response, client);
      } else if (seat(visitorOf(client.space, client.token)) !== client.seat) queue(response, client);
    }
  } catch (error) {
    console.error("Internal error:", error.message);
  }
}, CHECK_SESSIONS);

// A space is brought up to date when it is used. This does the rest, one at a time between other work,
// so that what the new code protects is not left as it was in those that nobody opens.
function bringUpToDate(ids, wanted) {
  const id = ids.pop();
  if (id === undefined || version !== wanted) return;
  try {
    if (spaces.exists(id)) enter(id);
  } catch (error) {
    console.error(`The space ${id} was not brought up to date: ${error.message}`);
  }
  use(main);
  setImmediate(bringUpToDate, ids, wanted);
}

// Whether this version of the app no longer has something that is stored, in the app or in one of its spaces.
function deletes(next) {
  if (removedFromApp(main.db, next).length) return true;
  return spaces.list().some(({ id }) => {
    try {
      const trial = new DatabaseSync(spaces.path(id), { readOnly: true });
      try {
        return removedFromApp(trial, next).length > 0;
      } finally {
        trial.close();
      }
    } catch {
      // It cannot be looked at, and a copy too many does no harm.
      return true;
    }
  });
}

// Every space is tried and left as it was.
function tryOnAll(next) {
  if (spaces.count() && spaces.kind() !== next.space.data) {
    throw new UserError(400, `The app has spaces of ${spaces.kind()}. Keep space ${spaces.kind()}, or remove them first.`);
  }
  // Codes are stored with the name of their role, so a renamed role would leave them without rights.
  const lost = spaces.roles().find((role) => !next.roles.includes(role));
  if (lost) throw new UserError(400, `Codes have the role ${lost}. Keep it, or remove their spaces first.`);
  for (const id of [null, ...spaces.list().map((space) => space.id)]) {
    let trial;
    try {
      trial = lock(openDatabase(id ? spaces.path(id) : ":memory:"), id ?? "");
    } catch (error) {
      if (!id) throw error;
      console.error(`The space ${id} cannot be opened: ${error.message}`);
      continue;
    }
    use(trial);
    try {
      db.exec("BEGIN");
      migrate(next);
      try {
        draw(next, next.screens, null, TRIAL, id ? DRAW_SPACE : undefined);
      } catch (error) {
        if (!id) throw error;
        // Anyone can have stored it, so one space must not keep the app from everybody else.
        console.error(`The space ${id} cannot be drawn: ${error.message}`);
      }
    } catch (error) {
      // 11 and 26 are SQLite's codes for a damaged file.
      if (id && (error.damaged || [11, 26].includes(error.errcode & 0xff))) {
        console.error(`The space ${id} is damaged: ${error.message}`);
        continue;
      }
      if (id) console.error(`The new code does not fit the space ${id}. It can be removed with: skimra spaces <file> remove ${id}`);
      throw error;
    } finally {
      trial.db.close();
      use(main);
    }
  }
  spaces.setKind(next.space.data);
}

function receive(message) {
  if (message.errors) {
    // The previous version stays on the screen until the error is fixed.
    state = { ...state, errors: message.errors };
    broadcast();
    return;
  }
  try {
    const next = new Function("rt", message.code)(rt);
    if (next.space && web.tokens) throw new UserError(400, "--tokens cannot be used with an app with spaces.");
    if (openid) openid.check(next);
    const queue = outbox(main.db, main.vault, next.receivers ?? [], web, address, next.space);
    next.clock = message.code.includes("rt.now()");
    prepare(next);
    // The first version tells whether there are spaces, and is copied before it changes anything.
    if (address && !app) {
      // With the folder there, the copy is of the same kind as later ones also before the first space.
      if (next.space) mkdirSync(folderOf(databasePath), { recursive: true });
      // Nothing is deleted without a copy of it that was made just now.
      if (deletes(next)) {
        const missed = [];
        copy(main.db, databasePath, backups || folderFor(databasePath), "", missed);
        for (const id of missed) {
          uncopied.add(id);
          console.error(`The space ${id} keeps what is no longer in the code until it has been copied.`);
        }
      }
      backup(HOURLY);
    }
    // A version that cannot be drawn leaves no trace in the database. Every record is tried.
    if (next.space) tryOnAll(next);
    else if (spaces.count()) {
      throw new UserError(400, "The app has spaces with data, and removing space would hide them. Remove them first.");
    } else {
      use(main);
      transaction(() => {
        loginPolicy(db, openid);
        migrate(next);
        draw(next, next.screens, null, TRIAL);
      });
      forget();
    }
    outgoing?.stop();
    outgoing = queue;
    outgoing.start();
    app = next;
    version += 1;
    // What was opened was opened for what the last version showed.
    accounts.closeAll();
    state = { version: `${boot}-${version}`, name: next.name, label: next.label, language: next.language, theme: next.theme, errors: [] };
    expire();
    if (app.space) setImmediate(bringUpToDate, spaces.list().map((space) => space.id), version);
    // When the server starts. Later the timer does it, so a saved file in dev does not remove anything at once.
    if (version === 1) removeOver();
  } catch (error) {
    state = { ...state, errors: [failure(error)] };
    if (address) process.exit(1);
  }
  broadcast();
}

function parse(field, raw) {
  const name = nameOf(field);
  const refuse = (message, values) => {
    throw new UserError(400, message, { name, ...values }, field.name);
  };
  if (files.isFile(field)) {
    if (field.optional && (raw === "" || raw === undefined)) return "";
    if (!Buffer.isBuffer(raw)) refuse("Choose a file for {name}.");
    const most = db === main.db ? files.MAX : files.MAX_SPACE;
    try {
      return files.upload(raw, field.type === "Image", most);
    } catch {
      refuse("Invalid file for {name}. Check the format and the limit of {max} MB.", { max: most / 1_000_000 });
    }
  }
  if (field.type === "Bool") {
    if (typeof raw !== "boolean") refuse("{name} must be yes or no.");
    return raw;
  }
  if (field.type === "Choices") {
    if (!Array.isArray(raw)) refuse("{name} is missing.");
    if (raw.some((v) => typeof v !== "string" || !field.choices.includes(v))) {
      refuse("{name} must be one of: {choices}.", { choices: field.choices.join(", ") });
    }
    return JSON.stringify(field.choices.filter((choice) => raw.includes(choice)));
  }
  if (typeof raw !== "string") refuse("{name} is missing.");
  // SQLite ends a text at a zero character in some places but not in others.
  const text = raw.replaceAll("\0", "").normalize("NFC").trim();
  if (!text && field.optional) return EMPTY[field.type];
  if (!text) refuse("Fill in {name}.");
  if (field.type === "Int") {
    if (!/^-?\d+$/.test(text) || !Number.isSafeInteger(Number(text))) {
      refuse("{name} must be a whole number.");
    }
    return Number(text) + 0;
  }
  if (field.type === "Decimal") {
    const allowComma = (current.app ?? app)?.language === "sv";
    const parsed = parseDecimal(text, field.decimals, allowComma);
    if (parsed.bad) {
      const example = `12${allowComma ? "," : "."}${"5".padEnd(field.decimals, "0")}`;
      if (parsed.bad === "scale") refuse("{name} can have at most {decimals} decimals.", { decimals: field.decimals });
      if (parsed.bad === "range") refuse("The number became too large.");
      refuse("{name} must be a number, like {example}.", { example });
    }
    return parsed.value;
  }
  if (field.type === "Record") {
    const { data, query } = field.target;
    const id = Number(text);
    if (!existsById(findData(app, data), query(), id)) {
      refuse("The chosen {name} cannot be chosen now.");
    }
    return id;
  }
  if (field.type === "Person") {
    if (!people(field).some((person) => person.value === text)) refuse("The chosen {name} cannot be chosen now.");
    return Number(text);
  }
  if (field.type === "Date") {
    const real = /^\d{4}-\d{2}-\d{2}$/.test(text) && text > "0001" && Number.isFinite(days(text));
    if (!real || rt.later(text, 0) !== text) refuse("{name} must be a date, like 2026-12-24.");
    return text;
  }
  if (field.type === "Time") {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) refuse("{name} must be a time, like 09:30.");
    return text;
  }
  if (field.choices.length && !field.choices.includes(text)) {
    refuse("{name} must be one of: {choices}.", { choices: field.choices.join(", ") });
  }
  if (text.length > MAX_TEXT) refuse("{name} is too long.");
  return text;
}

// Exactly these fields, read from what the browser sent.
function parseAll(fields, values) {
  if (typeof values !== "object" || values === null) throw new UserError(400, "The form does not exist.");
  if (Object.keys(values).some((key) => !fields.some((f) => f.name === key))) {
    throw new UserError(400, "The form contains an unknown field.");
  }
  return Object.fromEntries(
    fields.map((f) => [f.name, parse(f, Object.hasOwn(values, f.name) ? values[f.name] : undefined)]),
  );
}

const beyond = (value) => typeof value === "string" && /[^\0-\x7f]/.test(value);

// Rules see the record as it is stored, together with all others, also those that the person may not see. They
// only answer with their own message. A broken rule undoes the change.
function follow(data, item, changed) {
  const { whole } = current;
  current.whole = true;
  try {
    obey(data, item, changed);
  } finally {
    current.whole = whole;
  }
}

function obey(data, item, changed) {
  for (const rule of data.rules) {
    const { fields, unique, test, message, sql, optional } = rule;
    if (!fields.some((name) => changed.includes(name))) continue;
    const holds = !test || test(item);
    if (!unique.length) {
      if (!holds) throw new UserError(400, message);
      continue;
    }
    if (!holds) continue;
    // A missing value is not the same as another missing value.
    if (optional.some((name) => !item[name])) continue;
    const values = unique.map((name) => stored(item[name]));
    const textUnique = unique.some((name) => data.fieldByName.get(name).type === "Text" && beyond(stored(item[name])));
    const twins = textUnique
      ? statement(rule.wideSql).all(
          ...unique.flatMap((name, i) =>
            data.fieldByName.get(name).type === "Text" ? [[...values[i]].length, lower(values[i])] : [values[i]],
          ),
          item._id,
        )
      : statement(sql).all(...values, item._id);
    if (twins.some((twin) => !test || test(rowById(data, twin._id)))) throw new UserError(400, message);
  }
}

function remove(data, ids) {
  for (const id of ids) own(data, id);
  discard([[data, ids]]);
}

// Records and everything that belongs to them, for a button and for `keep`. All of them go first, so records
// that only point to each other can go together.
function discard(groups) {
  for (const [data, ids] of groups) {
    for (const id of ids) {
      statement(`DELETE FROM ${data.table} WHERE _id = ?`).run(id);
      files.forgetAll(statement, folded(`${data.name}.`), id);
      receipts.forget(data, id);
      history.forget(statement, data, id);
    }
  }
  for (const [data, ids] of groups) {
    for (const other of app.data) {
      for (const field of other.fields.filter((f) => f.target?.data === data.name)) {
        const find = statement(`SELECT 1 FROM ${other.table} WHERE ${quoted(field.name)} = ? LIMIT 1`);
        if (ids.some((id) => find.get(id))) {
          throw new UserError(400, "It cannot be removed, because it is used in {data}.", { data: other.label ?? other.name });
        }
      }
    }
  }
}

let sweeping = null;
// Removes what is over: when the server starts and every hour. Not a change that keeps a space alive.
function removeOver() {
  sweeping ??= (copying ? copying.then(removeInAll) : removeInAll()).finally(() => (sweeping = null));
  return sweeping;
}

async function removeInAll() {
  const wanted = version;
  if (!app?.data.some((data) => data.keep)) return;
  use(main);
  for (const id of app.space ? spaces.list().map((space) => space.id) : [null]) {
    const at = (work) => {
      if (version !== wanted || (id && !spaces.exists(id))) return null;
      try {
        if (id) enter(id);
        else use(main);
        return work();
      } finally {
        use(main);
      }
    };
    try {
      const before = (days) => rt.later(today(), -days);
      const removed = await sweep({ data: app.data, at, statement, transaction, discard, before });
      if (!removed) continue;
      at(() => db.exec("PRAGMA wal_checkpoint(TRUNCATE)"));
      broadcast(id ?? undefined);
    } catch (error) {
      console.error("What is over could not be removed:", error.message);
    }
  }
}

if (!importing) setInterval(removeOver, HOURLY);

// The second lock for what is changed. The first one is the compiler's.
function own(data, id) {
  if (mayChange(data, id, current, statement, (name) => findData(app, name))) return;
  throw new UserError(403, "You cannot use this button.");
}

function saveFile(field, id, value) {
  return files.save(statement, vault, field, id, value, current.user, new UserError(507, "It cannot hold more."));
}

function insert(data, item, allowStepped = false) {
  // In a space anyone can fill the database, and pages are drawn from all of it.
  if (db !== main.db && statement(`SELECT COUNT(*) AS n FROM ${data.table}`).get().n >= MAX_SPACE_ROWS) {
    throw new UserError(400, "It cannot hold more.");
  }
  if (!allowStepped) {
    for (const field of data.stepped) {
      // Another start would be a way past the steps.
      if (item[field.name] !== fallback(field)) {
        throw new UserError(400, "{name} must be one of: {choices}.", { name: nameOf(field), choices: fallback(field) });
      }
    }
  }
  const columns = data.fields.map((f) => quoted(f.name));
  const values = data.fields.map((f) => kept(f, files.isFile(f) ? item[f.name]?.ref ?? "" : item[f.name]));
  if (data.places) {
    columns.push("_turn");
    values.push(firstTurn(statement, data, item));
  }
  if (data.keep && !data.keep.after) {
    columns.push("_made");
    values.push(today());
  }
  const slots = columns.map(() => "?").join(", ");
  const { lastInsertRowid } = statement(`INSERT INTO ${data.table} (${columns.join(", ")}) VALUES (${slots})`).run(...values);
  for (const field of data.fields.filter(files.isFile)) {
    if (item[field.name]) item[field.name] = saveFile(field, Number(lastInsertRowid), item[field.name]);
  }
  return Number(lastInsertRowid);
}

// Every change of a field with steps passes here, whatever the code around it says.
function step(data, field, id, from, to) {
  if (!history.leads(field, from, to)) {
    throw new UserError(400, "{name} cannot go from {from} to {to}.", { name: nameOf(field), from, to }, field.name);
  }
  if (db !== main.db && statement("SELECT COUNT(*) AS n FROM _steps").get().n >= MAX_SPACE_STEPS) {
    throw new UserError(400, "It cannot hold more.");
  }
  const [was, became] = [from, to].map((value) => kept(field, value));
  history.write(statement, { data, field, id, was, became, user: current.user, day: today(), at: now() });
}

function limit(data, item) {
  const long = data.fields.find((f) => f.type === "Text" && item[f.name].length > MAX_TEXT);
  if (long) throw new UserError(400, "{name} is too long.", { name: nameOf(long) });
}

// Runs a button. Changes are stored as they happen, and the rules are tested when all are done.
function press(action, data, item, around, values) {
  const lines = [];
  const open = [];
  const touched = new Map();
  let removed = false;
  const touch = (target, each, names) => {
    let byId = touched.get(target);
    if (!byId) {
      byId = new Map();
      touched.set(target, byId);
    }
    const prev = byId.get(each._id);
    if (!prev) {
      byId.set(each._id, { item: each, names });
    } else {
      prev.item = each;
      for (const name of names) if (!prev.names.includes(name)) prev.names.push(name);
    }
    if (current.records.size) current.records.clear();
  };
  const dropTouched = (target, ids) => {
    const byId = touched.get(target);
    if (byId) for (const id of ids) byId.delete(id);
  };
  const enter = (target, each) => open.push({ data: target, item: each, before: { ...each } });
  const save = () => {
    let changed = false;
    for (const { data: target, item: each, before } of open) {
      const names = [];
      const vals = [];
      for (const f of target.fields) {
        const v = each[f.name];
        if (v !== before[f.name]) {
          if (f.type === "Text" && v.length > MAX_TEXT) throw new UserError(400, "{name} is too long.", { name: nameOf(f) });
          names.push(f.name);
          if (files.isFile(f)) each[f.name] = saveFile(f, each._id, v);
          vals.push(kept(f, each[f.name]));
        }
      }
      if (!names.length) continue;
      own(target, each._id);
      for (const f of target.stepped) if (names.includes(f.name)) step(target, f, each._id, before[f.name], each[f.name]);
      const turn = target.places ? nextTurn(statement, target, before, each) : null;
      if (turn !== null) vals.push(turn);
      const columns = [...names, ...(turn === null ? [] : ["_turn"])];
      const sql = `UPDATE ${target.table} SET ${columns.map((name) => `${quoted(name)} = ?`).join(", ")} WHERE _id = ?`;
      vals.push(each._id);
      const { changes } = statement(sql).run(...vals);
      for (const name of names) before[name] = each[name];
      if (changes) touch(target, each, names);
      changed = true;
    }
    if (changed && app.data.some((data) => data.places)) for (const { data: target, item: each } of open) place(target, each);
  };
  // Who has a place can change with every change, so it is counted again for the records that are used.
  const place = (target, each) => {
    const now = target.places && rowById(target, each._id);
    if (now) for (const { name } of MADE) each[name] = now[name];
  };
  // The record of the button can be one of those that were changed.
  const reload = () => {
    if (current.records.size) current.records.clear();
    for (const { data: target, item: each, before } of open) {
      const now = rowById(target, each._id);
      if (now) Object.assign(each, now), Object.assign(before, now);
    }
  };
  const ctx = {
    log: (value) => lines.push(shown(value)),
    send(name, pairs) {
      try {
        if (db !== main.db || !action.sends?.includes(name)) throw new Error("Not allowed to send.");
        if (!outgoing.put(name, pairs)) lines.push({ receiver: name });
      } catch {
        throw new UserError(409, "Could not queue the message.");
      }
    },
    remove: () => (removed = true),
    save,
    // Stored at once, so that a step the person chose is a step of its own.
    ask() {
      Object.assign(item, values);
      save();
    },
    change(name, query, body) {
      save();
      const target = findData(app, name);
      for (const each of rows(target, query, null)) {
        // An earlier turn can have changed it, and then what was read before is old.
        const now = touched.get(target)?.has(each._id) && rowById(target, each._id);
        if (now) Object.assign(each, now);
        place(target, each);
        enter(target, each);
        body(each);
        save();
        open.pop();
      }
      reload();
    },
    removeAll(name, query) {
      save();
      const target = findData(app, name);
      const ids = rows(target, query, null).map((each) => each._id);
      remove(target, ids);
      dropTouched(target, ids);
      reload();
    },
    add(name, given) {
      save();
      const target = findData(app, name);
      const all = target.fields.map((f) => [f.name, Object.hasOwn(given, f.name) ? given[f.name] : (f.fill?.() ?? EMPTY[f.type])]);
      const each = Object.fromEntries(all);
      limit(target, each);
      each._id = insert(target, each);
      touch(target, each, target.fields.map((f) => f.name));
    },
  };
  begin(app, current.user, save, current.granted ?? new Set());
  if (data) enter(data, item);
  if (around) enter(findData(app, action.outer), around);
  action.run(item, ctx, around);
  save();
  if (removed) {
    remove(data, [item._id]);
    dropTouched(data, [item._id]);
  }
  begin(app, current.user);
  for (const [target, byId] of touched) {
    if (!target.rules.length) continue;
    for (const { item: each, names } of byId.values()) follow(target, each, names);
  }
  return lines;
}

// Works out a condition just like when the screen was drawn, where a too large number is no error.
function drawn(condition) {
  current.drawing = true;
  try {
    return condition();
  } finally {
    current.drawing = false;
  }
}

function brief(data, item) {
  const long = data.fields.find((f) => f.type === "Text" && item[f.name]?.length > MAX_SENT_TEXT);
  if (long) throw new UserError(400, "{name} is too long.", { name: nameOf(long) });
}

// Those in an api have a path, and are only sent through it.
const formsFor = (name, user) =>
  app.forms.filter((form) => !form.path && form.data === name && allowed(app, app.screens[form.screen], user));

// `also` is done together with it, so that both are stored or neither.
function create({ data: name, values }, user, also = () => {}, forms = formsFor(name, user)) {
  if (!forms.length) throw new UserError(400, "The form does not exist.");
  // The same conditions as when the form was drawn, so nobody can skip them.
  if (!forms.some((form) => drawn(() => form.guard()))) throw new UserError(409, "The form is no longer open.");
  const data = findData(app, name);
  const item = parseAll(visible(data), values);
  for (const field of data.fields) if (field.fill) item[field.name] = field.fill();
  if (!user && app.roles.length) brief(data, item);
  return transaction(() => {
    item._id = insert(data, item);
    begin(app, current.user);
    follow(data, item, data.fields.map((f) => f.name));
    return also(data, item._id);
  });
}

const takenFrom = (screen) => app.screens[screen].anyone;
const openTo = (data) => Boolean(app?.forms.some((form) => !form.path && form.data === data && takenFrom(form.screen)));

// Strangers accept the terms of the app before anything they send is kept.
function accepted(input) {
  if (app.terms && input.accept !== true) throw new UserError(400, "Accept the terms first.");
}

// A form from someone without a login, on a screen for anyone. Returns the code of their receipt, if they get one.
function takeIn(input, space, place, forms = undefined) {
  accepted(input);
  begin(app);
  const data = findData(app, input.data);
  const full = "Too many have been sent. Try again later.";
  // Also those that a rule refuses, so that nobody can ask without end what is already there.
  if (place) allow(`form ${place}`, MAX_FORMS_PLACE, full, places);
  if (place) room(`from ${place}`, MAX_SENT_PLACE, full, places);
  room(`to ${space}`, MAX_SENT, full);
  weigh(input.values, place);
  const stored = (made, id) => {
    // Asked last, so that a form that would be refused anyway does not tell how many there are.
    if (statement(`SELECT COUNT(*) AS n FROM ${data.table}`).get().n > MAX_WAITING) throw new UserError(429, full);
    return made.receipt ? receipts.give(space, made, id) : null;
  };
  const code = create(input, null, stored, forms);
  if (place) note(`from ${place}`, places);
  note(`to ${space}`);
  return code;
}

// How much one place can send in an hour, in millions of bytes, so that it does not fill what all strangers share.
const MAX_WEIGHT_PLACE = 30;
function weigh(values, place) {
  const bytes = Object.values(Object(values)).reduce((sum, value) => sum + (Buffer.isBuffer(value) ? value.length : 0), 0);
  if (!place) return;
  for (let left = Math.ceil(bytes / 1_000_000); left > 0; left--) {
    allow(`bytes ${place}`, MAX_WEIGHT_PLACE, "Too many have been sent. Try again later.", places);
  }
}

// What whoever has a receipt sent. A wrong code, a record that is gone and an app that no longer gives receipts
// get the same answer.
function holding(code, space, place) {
  const full = "Too many attempts. Try again later.";
  // Asked before the code is looked at, or a right guess would show among the refused ones.
  if (place) room(`wrong receipt ${place}`, MAX_WRONG_PLACE, full, places);
  room(`wrong receipt at ${space}`, MAX_WRONG, full);
  begin(app);
  const found = receipts.find(space, code);
  const data = found && app.data.find((d) => d.stem === found.data);
  const fields = data?.receipt ? sent(data) : [];
  // Only these are read, so nothing else in the record can come out.
  const row = fields.length && statement(`SELECT ${columnsOf(fields)} FROM ${data.open} WHERE _id = ?`).get(found.record);
  if (!row) {
    if (place) note(`wrong receipt ${place}`, places);
    note(`wrong receipt at ${space}`);
    throw new UserError(401, "The code is not right, or what you sent is no longer there.", {}, "code");
  }
  current.held = { data, id: row._id };
  return { data, id: row._id, fields, item: record(fields, row) };
}

const withReceipt = {
  "/receipt"({ code }, space, place) {
    const { data, id, fields, item } = holding(code, space, place);
    often(space, data, id);
    const may = mayAlter(data);
    const shownNow = fields.map((field) => {
      const now = item[field.name];
      let [value, text] = [now, shown(now)];
      if (files.isFile(field)) [value, text] = [filePath(space, "receipt", now), ""];
      else if (field.type === "Decimal") [value, text] = [formatDecimal(now, field.decimals, "."), rt.decimal(now, field.decimals)];
      else if (field.type === "Choices") [value, text] = [now ? JSON.parse(now) : [], rt.choices(now)];
      return { ...describe(field), value, shown: text, may: may.includes(field) };
    });
    return { fields: shownNow, cancel: data.receipt.cancel === true };
  },
  // Only what the person has changed is sent, so that it does not undo what a role has corrected meanwhile.
  "/receipt/change"({ code, values }, space, place) {
    const { data, id, item } = holding(code, space, place);
    often(space, data, id);
    weigh(values, place);
    const fields = mayAlter(data).filter((field) => Object.hasOwn(Object(values), field.name));
    const wanted = parseAll(fields, asTexts(data, values));
    brief(data, wanted);
    const names = fields.map((field) => field.name).filter((name) => wanted[name] !== item[name]);
    if (!names.length) return;
    transaction(() => {
      own(data, id);
      current.whole = true;
      const before = rowById(data, id);
      const vals = names.map((name) => {
        const field = data.fieldByName.get(name);
        if (files.isFile(field)) wanted[name] = saveFile(field, id, wanted[name]);
        return kept(field, wanted[name]);
      });
      const turn = data.places ? nextTurn(statement, data, before, { ...before, ...wanted }) : null;
      if (turn !== null) vals.push(turn);
      const set = [...names, ...(turn === null ? [] : ["_turn"])].map((name) => `${quoted(name)} = ?`).join(", ");
      statement(`UPDATE ${data.table} SET ${set} WHERE _id = ?`).run(...vals, id);
      const whole = rowById(data, id);
      current.whole = false;
      follow(data, whole, names);
    });
  },
  "/receipt/cancel"({ code }, space, place) {
    const { data, id } = holding(code, space, place);
    if (data.receipt.cancel !== true) throw new UserError(403, "You cannot use this button.");
    transaction(() => remove(data, [id]));
  },
};

const often = (space, data, id) => allow(`held ${space} ${data.name} ${id}`, MAX_HELD, "Too many attempts. Try again later.");

// From whoever has a receipt. It does not matter who else they are, and like all that strangers send it does
// not keep a space alive.
function fromHolder(url, input, response, space, place) {
  if (!app?.data.some((data) => data.receipt) || Boolean(app.space) !== Boolean(space && spaces.exists(space))) {
    throw new UserError(404, "The page does not exist.");
  }
  // Skimra's page says which version it shows. A page of its own names what it changes, and all of it is tested here.
  if (url !== "/receipt" && input.version !== undefined) changeable(input);
  if (space) enter(space);
  const work = () => withReceipt[url](input, space ?? "", place);
  const made = space ? timed(work) : work();
  if (made) return void answer(response, made, { "cache-control": "no-store" });
  broadcast(space ?? undefined);
  response.writeHead(204).end();
}

// Tells whoever sent a form that it is stored, and the code of their receipt this once.
function taken(response, receipt) {
  if (receipt) answer(response, { receipt }, { "cache-control": "no-store" });
  else response.writeHead(204).end();
}

// When something was done lately. `room` asks and `note` counts. What is counted for a place can be
// forgotten when there are very many places. What is counted for a space or for all of them cannot,
// or someone with many addresses could start those counts over.
const places = new Map();
const totals = new Map();
const lately = (counts, key) => (counts.get(key) ?? []).filter((time) => time > Date.now() - HOURLY);
function room(key, max, message = "Too many have been created. Try again later.", counts = totals) {
  if (lately(counts, key).length >= max) throw new UserError(429, message);
}
function note(key, counts = totals) {
  const times = [...lately(counts, key), Date.now()];
  counts.delete(key);
  counts.set(key, times);
  if (counts === places && counts.size > 10_000) counts.delete(counts.keys().next().value);
}
function allow(key, max, message, counts = totals) {
  room(key, max, message, counts);
  note(key, counts);
}
if (!importing) setInterval(() => {
  for (const key of totals.keys()) if (!lately(totals, key).length) totals.delete(key);
}, HOURLY);

const MAIL = /^[\w.+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}$/u;

// Whoever starts a space can leave an address for the day the code is lost.
function mailOf(value = "") {
  const mail = typeof value === "string" ? value.trim() : null;
  if (mail === "" || (mail !== null && mail.length <= 200 && MAIL.test(mail))) return mail;
  throw new UserError(400, "That is not an e-mail address.", {}, "_mail");
}

// Anyone may start a space. It gets a database of its own, and a code that is shown once.
function start({ values, mail: given }, place) {
  begin(app);
  const data = findData(app, app.space.data);
  const item = parseAll(visible(data), values);
  for (const field of data.fields) if (field.fill) item[field.name] = field.fill();
  const mail = mailOf(given);
  if (spaces.count() >= MAX_SPACES) throw new UserError(429, "Too many have been created. Try again later.");
  if (place) room(place, MAX_NEW_PLACE, undefined, places);
  room("", MAX_NEW);
  // A form that a rule refuses starts nothing, so attempts are counted apart and more generously.
  if (place) allow(`tried ${place}`, MAX_TRIED_PLACE, undefined, places);
  allow("tried", MAX_TRIED);
  const id = spaces.add();
  try {
    enter(id);
    transaction(() => {
      begin(app);
      item._id = insert(data, item);
      follow(data, item, data.fields.map((f) => f.name));
    });
  } catch (error) {
    shut(id);
    spaces.remove(id);
    throw error;
  }
  if (mail) spaces.setMail(id, mail);
  if (place) note(place, places);
  note("");
  return { id, code: spaces.code(id, app.space.role), token: spaces.enter(id, app.space.role) };
}

// A space lives as long as its own record.
const living = () => statement(`SELECT COUNT(*) AS n FROM ${findData(app, app.space.data).table}`).get().n;

function act({ action: index, id, outer, values }, user, api = false) {
  const action = Number.isInteger(index) ? app.actions[index] : null;
  // The same answer for a missing button and a forbidden one, so nothing is revealed.
  // A button in an api is only pressed through it, and one on a screen only from there.
  const may = action && Boolean(app.screens[action.screen].api) === api && allowed(app, app.screens[action.screen], user);
  if (!may || (action.who.length && !action.who.includes(user.role))) {
    throw new UserError(403, "You cannot use this button.");
  }
  const lines = transaction(() => {
    const data = action.data ? findData(app, action.data) : null;
    const item = data && Number.isInteger(id) ? rowById(data, id) : null;
    const around = action.outer && Number.isInteger(outer) ? rowById(findData(app, action.outer), outer) : null;
    // The same conditions as when the button was drawn, so nobody can skip them.
    const missing = (data && !item) || (action.outer && !around);
    if (missing || !drawn(() => action.guard(item, around))) throw new UserError(409, "The record has already changed.");
    // A file that is not sent again stays as it is, also when the button asks for more than the file.
    const stays = (field) => files.isFile(field) && !Object.hasOwn(Object(values), field.name);
    const asked = action.asks.map((name) => data.fields.find((f) => f.name === name)).filter((field) => !stays(field));
    return press(action, data, item, around, asked.length ? parseAll(asked, values) : {});
  });
  // Control characters in stored text must not be able to forge log lines.
  for (const line of lines) {
    if (typeof line !== "string" && line?.receiver) {
      console.log("Would send to " + line.receiver + " (no --connect).");
      continue;
    }
    const safe = action.redact ? redact(line) : line;
    console.log(`log: ${safe.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ")}`);
  }
}

// JSON has numbers and null, where a form has only texts. A number for anything else is a mistake in the page.
const COUNTED = ["Int", "Record", "Person"];
const asTexts = (data, values) =>
  values &&
  Object.fromEntries(
    Object.entries(values).map(([name, value]) => {
      const number = typeof value === "number" && COUNTED.includes(data?.fields.find((f) => f.name === name)?.type);
      return [name, value === null ? "" : number ? String(value) : value];
    }),
  );

// A button or a form in an api. `do` is the names on the way to it, so it means the same in the next version.
// Returns the code of a receipt, if there is one.
function through({ api, do: path, id, outer, values, accept }, user, place, space = "") {
  const [screen] = asking([api], user);
  const here = (made) => app.screens[made.screen] === screen && made.path === path;
  begin(app, user, undefined, new Set());
  const forms = app.forms.filter(here);
  if (forms.length) {
    const input = { data: forms[0].data, values: asTexts(findData(app, forms[0].data), values), accept };
    if (app.roles.length && !user) return takeIn(input, space, place, forms);
    return void create(input, user, undefined, forms);
  }
  const action = app.actions.findIndex(here);
  // The check lets no button onto an api for anyone. This does not trust it.
  if (action < 0 || (app.roles.length && !user)) refused(user);
  const { data, who } = app.actions[action];
  // The same answer as for one that does not exist.
  if (who.length && !who.includes(user.role)) refused(user);
  act({ action, id, outer, values: asTexts(data && findData(app, data), values) }, user, true);
}

// Spreadsheets run a cell that starts like this as a formula, and anyone may have typed it. The same after
// what could separate two cells, because a spreadsheet can split them at another sign than the one used here.
const FORMULA = /(^|[,;\t\r\n])(\s*)([=+\-@\uff1d\uff0b\uff0d\uff20])/g;
const DECIMAL_CELL = /^-?\d+(?:[.,]\d+)?$/;
const cell = (value, isDecimal = false) =>
  typeof value === "number"
    ? shown(value)
    : isDecimal && typeof value === "string" && DECIMAL_CELL.test(value)
      ? value
      : `"${shown(value).replace(FORMULA, "$1$2'$3").replaceAll('"', '""')}"`;

// Every record that the filter allows, as a file for a spreadsheet. It only reads.
function download({ export: index }, user) {
  const made = Number.isInteger(index) ? app.exports[index] : null;
  const screen = made && app.screens[made.screen];
  // The same answer for a missing one and a forbidden one, so nothing is revealed.
  const may = made && !screen.anyone && allowed(app, screen, user) && (!made.who.length || made.who.includes(user.role));
  if (!may) throw new UserError(403, "You cannot download this.");
  const lines = drawn(() => {
    // The same conditions as when the button was drawn, so nobody can skip them.
    if (!made.guard()) throw new UserError(409, "The download is no longer there.");
    const found = rows(findData(app, made.data), made.query(), MAX_DOWNLOAD + 1);
    if (found.length > MAX_DOWNLOAD) throw new UserError(400, "It is too much to download at once.");
    return [made.titles, ...found.map(made.values)];
  });
  // Spreadsheets split at the sign that is used where the language is spoken, and need the mark for å, ä and ö.
  const between = app.language === "sv" ? ";" : ",";
  const text = `\ufeff${lines
    .map((line, row) => `${line.map((v, col) => cell(v, row > 0 && made.decimals?.[col])).join(between)}\r\n`)
    .join("")}`;
  return { name: `${app.label ?? app.name}, ${screen.label ?? screen.name} ${today()}.csv`, text };
}

// Whoever is signed in has turns of their own, so strangers cannot take them all.
const uploading = files.turns(8, 3);
const strangers = files.turns(6, 2);
async function body(request, url, user = null) {
  const binary = request.headers["content-type"] === "application/x-skimra-files";
  if (!binary) return receiveBody(request, false);
  if (!["/api", "/create", "/act", "/receipt/change", "/new"].includes(url)) throw new UserError(400, "The data cannot be read.");
  const done = user ? uploading(`${user.role} ${user.id ?? placeOf(request)}`) : strangers(placeOf(request));
  if (!done) throw new UserError(429, "Too many attempts. Try again later.");
  try {
    return await receiveBody(request, true);
  } finally {
    done();
  }
}

async function receiveBody(request, binary) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY + (binary ? 3 * files.MAX : 0)) throw new UserError(413, "Too much data.");
    chunks.push(chunk);
  }
  try {
    if (binary) return files.unpack(Buffer.concat(chunks), MAX_BODY);
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof value === "object" && value !== null) return value;
  } catch {}
  throw new UserError(400, "The data cannot be read.");
}

const asset = (name, type) => ({ type, content: readFileSync(new URL(name, import.meta.url)) });
const assets = {
  "/words.js": asset("words.js", "text/javascript"),
  "/aquilora.css": asset("aquilora.css", "text/css"),
  "/aquilora.svg": asset("aquilora.svg", "image/svg+xml"),
  "/geist-400.ttf": asset("geist-400.ttf", "font/ttf"),
  "/geist-500.ttf": asset("geist-500.ttf", "font/ttf"),
  "/geist-600.ttf": asset("geist-600.ttf", "font/ttf"),
  "/client.js": asset("client.js", "text/javascript"),
  "/style.css": asset("style.css", "text/css"),
};
const template = readFileSync(new URL("page.html", import.meta.url), "utf8");
const plainPage = site ? template.replaceAll('="/', '="/skimra/') : template;
// Says the language and the design at once, so the page never changes its look while it opens.
const startPage = () =>
  plainPage.replace(
    'lang="en" data-design="plain"',
    `lang="${app?.language ?? "en"}" data-design="${app?.theme.design ?? "plain"}"`,
  );
const commands = { "/create": create, "/act": act };
const signIns = { "/login": (...a) => accounts.login(...a), "/setup": (...a) => accounts.setup(...a) };

// The port is part of the name, because browsers share cookies between ports.
// A visit to a space is only sent to that space, so its cookie cannot have the __Host- prefix.
const cookieName = () => (!address ? `skimra_${server.address().port}` : app?.space ? "__Secure-skimra" : "__Host-skimra");

function sessionOf(request) {
  const header = request.headers.authorization;
  if (header !== undefined) {
    const found = /^Bearer +([\w-]{43})$/i.exec(header);
    if (!web.tokens || !found || request.headersDistinct.authorization.length !== 1) throw new UserError(401, "Log in first.");
    // This prefix is part of the hash, and cannot occur in a cookie.
    const token = "Bearer " + found[1];
    if (!accounts.who(token)) throw new UserError(401, "Log in first.");
    return token;
  }
  const found = (request.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim().split("="))
    .find(([name]) => name === cookieName());
  return /^[\w-]{43}$/.test(found?.[1]) ? found[1] : null;
}

const cookie = (token, seconds, path = "/") =>
  `${cookieName()}=${token}; HttpOnly; SameSite=Strict; Path=${path}${address ? "; Secure" : ""}${seconds === undefined ? "" : `; Max-Age=${seconds}`}`;

// Whether a new page can stay and be told what is new. One that cannot is sent what there is now and
// asks again later, so nobody sees nothing and nobody is thrown out and in without end.
function roomFor(token, place, space) {
  const user = visitorOf(space, token);
  const count = (among) => [...clients.values()].filter((c) => !c.once && among(c)).length;
  if (user) {
    if (count((c) => c.token === token) >= MAX_PAGES_EACH) return false;
    // Each role has its own share, so those with one code cannot keep out those with another.
    return !space || count((c) => c.space === space && c.role === user.role) < MAX_SPACE_SIGNED;
  }
  if (place && count((c) => !c.role && c.place === place) >= MAX_PAGES_PLACE) return false;
  // Each space has its own share, so a crowd at one does not close the pages of another.
  const newcomer = place || space;
  if (space && !giveWay((c) => !c.role && c.space === space, MAX_SPACE_VISITORS, newcomer)) return false;
  const all = app?.screens.some((screen) => screen.anyone) ? MAX_VISITORS : MAX_PAGES;
  return giveWay((c) => !c.role, all, newcomer);
}

// When there are too many, someone who holds clearly more pages than the newcomer loses the oldest.
function giveWay(among, max, newcomer) {
  const open = [...clients].filter(([, client]) => !client.once && among(client));
  if (open.length < max) return true;
  const owner = (client) => client.place || client.space;
  const counts = new Map();
  for (const [, client] of open) counts.set(owner(client), (counts.get(owner(client)) ?? 0) + 1);
  const most = Math.max(...counts.values());
  if (most <= (counts.get(newcomer) ?? 0) + 1) return false;
  const [response, client] = open.find(([, held]) => counts.get(owner(held)) === most);
  if (client.busy) drop(response, client);
  else {
    clients.delete(response);
    response.end();
  }
  return true;
}

// Who is asking: as told by Cloudflare, or seen directly when Skimra does the encryption itself.
// A home has a whole IPv6 network, so only its first half counts.
function placeOf(request) {
  const seen = cloudflare ? String(request.headers["cf-connecting-ip"] ?? "") : cert ? (request.socket.seen ?? "") : "";
  const ip = seen.trim().replace(/%.*$/, "");
  if (isIP(ip) !== 6) return isIP(ip) ? ip : "";
  // The same address can be written in several ways, and this gives one of them: small letters, no zeros in front.
  const [head, tail] = new URL(`http://[${ip}]`).hostname.slice(1, -1).split("::").map((part) => (part ? part.split(":") : []));
  const zeros = tail ? Array(8 - head.length - tail.length).fill("0") : [];
  const all = [...head, ...zeros, ...(tail ?? [])];
  // An IPv4 address can be written as an IPv6 one, where the first half is the same for all of them.
  if (all.slice(0, 6).join(":") === "0:0:0:0:0:ffff") {
    return all.slice(6).flatMap((part) => [parseInt(part, 16) >> 8, parseInt(part, 16) & 255]).join(".");
  }
  return all.slice(0, 4).join(":");
}

const PROTECT = address
  ? { "strict-transport-security": "max-age=31536000", "referrer-policy": "no-referrer" }
  : { "referrer-policy": "no-referrer" };

function page(response, url, space) {
  const { type, content } = assets[url] ?? { type: "text/html", content: startPage() };
  response.writeHead(200, {
    "content-type": type === "font/ttf" ? type : `${type}; charset=utf-8`,
    "cache-control": type === "font/ttf" ? "max-age=86400" : "no-store",
    ...PROTECT,
    ...(space ? UNLISTED : {}),
    "x-content-type-options": "nosniff",
    "content-security-policy":
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  response.end(content);
}

const answer = (response, content, headers = {}) =>
  response.writeHead(200, { "content-type": "application/json", ...headers }).end(JSON.stringify(content));
const sessionCookie = (response, value, content) => {
  const headers = { "set-cookie": value };
  if (content) answer(response, content, headers);
  else response.writeHead(204, headers).end();
};

// The address of a space is only for those who have it.
const UNLISTED = { "x-robots-tag": "noindex" };
const JSON_NOW = { "content-type": "application/json", "cache-control": "no-store" };

function changeable(input) {
  if (!app || input.version !== state.version) throw new UserError(409, "The app has been updated. Try again.");
}

// What can be sent to an app with accounts, or without login.
async function toApp(url, input, token, response, place) {
  if (Object.hasOwn(signIns, url)) {
    if (openid && !openid.options.passwords) throw new UserError(403, "Password login is disabled.");
    const bearer = url === "/login" && input.token === true;
    if (bearer && (!web.tokens || !app?.roles.length)) throw new UserError(403, "Wrong sender.");
    const made = await signIns[url](input, place, bearer);
    if (bearer) answer(response, { token: made }, { "cache-control": "no-store" });
    else sessionCookie(response, cookie(made));
    together = freshDrawn();
    return;
  }
  if (url === "/logout") {
    accounts.logout(token);
    if (token?.startsWith("Bearer ")) response.writeHead(204).end();
    else sessionCookie(response, cookie("", 0));
    for (const [page, client] of clients) if (token && client.token === token) queue(page, client);
    return;
  }
  if (url === "/people") return manage(input, token, response);
  if (url === "/api") {
    const receipt = through(input, accounts.who(token), place);
    broadcast();
    taken(response, receipt);
    return;
  }
  if (!Object.hasOwn(commands, url) && !["/export", "/open"].includes(url)) throw new UserError(404, "The page does not exist.");
  const user = accounts.who(token);
  if (app?.roles.length && !user) {
    if (url !== "/create" || !openTo(input.data)) throw new UserError(401, "Log in first.");
    changeable(input);
    const receipt = takeIn(input, "", place);
    broadcast();
    taken(response, receipt);
    return;
  }
  if (url === "/open") {
    openUp(input, token, user);
    response.writeHead(204).end();
    return;
  }
  changeable(input);
  if (url === "/export") {
    begin(app, user);
    return void answer(response, download(input, user), { "cache-control": "no-store" });
  }
  begin(app, user, undefined, new Set());
  commands[url](input, user);
  broadcast();
  response.writeHead(204).end();
}

// Lets someone in with a code. On the start page there is no space yet, and the code says which one it is.
function comeIn(space, code, response, place) {
  const full = "Too many attempts. Try again later.";
  // Asked before the code is looked at, or a right guess would show among the refused ones.
  if (place) room(`wrong ${place}`, MAX_WRONG_PLACE, full, places);
  room(`wrong ${space}`, space ? MAX_WRONG : MAX_WRONG_ANY, full);
  const role = space && spaces.roleOf(space, code);
  const found = space ? role && { id: space, role } : spaces.find(code);
  if (!found) {
    if (place) note(`wrong ${place}`, places);
    note(`wrong ${space}`);
    throw new UserError(401, "The code is not right.", {}, "code");
  }
  const { id } = found;
  if (place) allow(`in ${place} ${id} ${found.role}`, MAX_IN_PLACE, full, places);
  // Each role is counted for itself, and the one that owns the space is not counted.
  if (found.role !== app.space.role) allow(`in ${id} ${found.role}`, MAX_IN, full);
  sessionCookie(response, cookie(spaces.enter(id, found.role), VISIT / 1000, `/s/${id}`), space ? undefined : { id });
}

// What can be sent to an app whose spaces anyone can start.
function toSpaces(space, url, input, token, response, place) {
  if (!space && url === "/new") {
    // Skimra's page says which version it shows. A page of its own does not, and all of it is tested here.
    // It sends numbers and null, as to an api.
    const own = input.version === undefined;
    if (!own) changeable(input);
    accepted(input);
    const values = own ? asTexts(findData(app, app.space.data), input.values) : input.values;
    const { id, code, token } = start({ ...input, values }, place);
    sessionCookie(response, cookie(token, VISIT / 1000, `/s/${id}`), { id, code });
    return;
  }
  if (!space && url === "/enter") {
    comeIn("", input.code, response, place);
    return;
  }
  if (!space || !spaces.exists(space)) throw new UserError(404, "The page does not exist.");
  const path = `/s/${space}`;
  if (url === "/enter") {
    comeIn(space, input.code, response, place);
    return;
  }
  if (url === "/logout") {
    spaces.leave(token);
    sessionCookie(response, cookie("", 0, path));
    for (const [page, client] of clients) if (token && client.token === token) queue(page, client);
    return;
  }
  const user = spaces.who(space, token);
  if (url === "/api") {
    enter(space);
    const before = user && living();
    const receipt = timed(() => through(input, user, place, space));
    // As below, what a stranger sends in does not count as a change.
    if (user) spaces.changed(space);
    if (before && !living()) close(space);
    else broadcast(space);
    return void taken(response, receipt);
  }
  // What a stranger sends in does not count as a change, so it cannot keep a space alive.
  if (!user && url === "/create" && openTo(input.data)) {
    changeable(input);
    enter(space);
    const receipt = timed(() => takeIn(input, space, place));
    broadcast(space);
    taken(response, receipt);
    return;
  }
  if (!user) throw new UserError(401, "Enter your code first.");
  changeable(input);
  if (url === "/code") {
    if (user.role !== app.space.role || !app.roles.includes(input.role)) {
      throw new UserError(403, "You cannot use this button.");
    }
    answer(response, { code: spaces.code(space, input.role, token) });
    return;
  }
  if (url === "/export") {
    enter(space);
    begin(app, user);
    return void answer(response, timed(() => download(input, user)), { "cache-control": "no-store" });
  }
  if (!Object.hasOwn(commands, url)) throw new UserError(404, "The page does not exist.");
  enter(space);
  const before = living();
  begin(app, user, undefined, new Set());
  timed(() => commands[url](input, user));
  spaces.changed(space);
  if (before && !living()) close(space);
  else broadcast(space);
  response.writeHead(204).end();
}

const API = /^\/api(\/events|\/me)?(?:\?|$)/;

// What a page of its own reads: `/api?of=Trips&show=100`, the same as a stream, and who is signed in.
function read(request, response, url, token, place, space) {
  use(main);
  const [, kind] = url.match(API);
  // Without a space there is only the question of who is there, which whoever is about to start one asks.
  if (app && (space ? !spaces.exists(space) : app.space && kind !== "/me")) {
    throw new UserError(404, "The page does not exist.");
  }
  const user = visitorOf(space, token);
  if (kind === "/me") {
    if (!app) asking([], user);
    if (!app.contract) throw new UserError(404, "The page does not exist.");
    return void answer(response, { contract: app.contract, user: signedIn(user), terms: app.terms, ...openable(user, true) }, JSON_NOW);
  }
  const asked = new URL(url, "http://localhost").searchParams;
  const api = [...new Set((asked.get("of") ?? "").split(",").filter(Boolean))];
  asking(api, user);
  stream(request, response, { token, place, space, show: asked.get("show"), api, plain: !kind });
}

// Sends what somebody may see, and all of it again when something has changed. `plain` is one answer and no stream.
function stream(request, response, { token, place, space, show: least, api, plain = false }) {
  // A page asks for one of these. More on one connection would only wait in memory.
  const { socket } = request;
  if (socket.streaming) return void socket.destroy();
  use(main);
  const stays = !plain && roomFor(token, place, space);
  socket.streaming = true;
  // The page says which one it is with the id, when it searches.
  const id = stays ? randomUUID() : undefined;
  if (!plain) {
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store, no-transform",
      ...(space ? UNLISTED : {}),
    });
    // "later" tells the page that the end is meant.
    response.write(stays ? `retry: 500\nid: ${id}\n` : `retry: ${LATER}\nevent: later\ndata: 1\n\n`);
  }
  const wanted = Number(least ?? PAGE);
  const show = STEPS.find((step) => step >= wanted) ?? MAX_SHOW;
  const visitor = visitorOf(space, token);
  const client = { id, token, place, space, socket, show, role: visitor?.role, seat: seat(visitor), api, plain, once: !stays };
  const gone = () => {
    clients.delete(response);
    release(client);
    socket.streaming = false;
  };
  // The answer may still be waiting its turn on the connection, and then only the socket tells.
  socket.once("close", gone);
  response.once("close", () => {
    socket.off("close", gone);
    gone();
  });
  clients.set(response, client);
  queue(response, client);
}

// Which files somebody sees on a screen. A page with many pictures asks for all of them at once, and to draw it
// again for each would let anybody keep the server busy. It is old as soon as anything is stored, when the
// clock that conditions look at moves on, and after a second.
const FRESH = 1000;
const MAX_SEEN = 50;
let filesSeen = new Map();
function filesOn(screen, user, space) {
  const key = JSON.stringify([space, app.screens.indexOf(screen), user, moment()]);
  const known = filesSeen.get(key);
  if (known && known.until > performance.now()) return known.files;
  const files = new Map();
  draw(app, [screen], MAX_SHOW, user, space ? DRAW_SPACE : DRAW, null, null, space, (field, id, ref, image) => files.set(ref, [field, id, ref, image]));
  filesSeen.delete(key);
  filesSeen.set(key, { files, until: performance.now() + FRESH });
  if (filesSeen.size > MAX_SEEN) filesSeen.delete(filesSeen.keys().next().value);
  return files;
}

// Run the same drawing with today's session, owners, filters, and conditions.
// A reference alone never grants access. Receipt codes stay in POST bodies.
function serveFile(response, match, token, space, place, input) {
  use(main);
  const missing = () => response.writeHead(404, { "cache-control": "private, no-store" }).end();
  if (!app || Boolean(app.space) !== Boolean(space) || (space && !spaces.exists(space))) return missing();
  const [, page, ref] = match;
  const user = visitorOf(space, token);
  if (space) enter(space);
  let found;
  if (page === "receipt" && input) {
    try {
      const { fields, item, data, id } = holding(input.code, space ?? "", place);
      often(space, data, id);
      const field = fields.find((f) => files.isFile(f) && item[f.name] === ref);
      if (field) found = [field, id, ref, false];
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
    }
  } else if (!input) {
    const screen = app.screens[Number(page)];
    // An address that leads to no file costs no drawing.
    if (screen && allowed(app, screen, user) && statement("SELECT 1 FROM _files WHERE ref = ?").get(ref)) {
      found = filesOn(screen, user, space).get(ref);
    }
  }
  if (!found || !files.serve(statement, vault, response, ...found, place)) missing();
}

async function handle(request, response) {
  const port = server.address().port;
  const hosts = address ? [new URL(address).host] : [`localhost:${port}`, `127.0.0.1:${port}`];
  const place = placeOf(request);
  // Every limit for one place rests on knowing it.
  if ((cert || cloudflare) && !place && request.method === "POST") throw new UserError(403, "Wrong address.");
  // Stops other websites from reaching the app through the browser.
  if (!hosts.includes(request.headers.host)) throw new UserError(403, "Wrong address.");
  if (address && !cert && request.headers["x-forwarded-proto"] !== "https") {
    if (request.method !== "GET") throw new UserError(403, "Wrong address.");
    response.writeHead(308, { location: address }).end();
    return;
  }
  const bearer = request.headers.authorization !== undefined;
  const origin = request.headers.origin;
  const own = (host) => origin === (address ? "https://" : "http://") + host;
  const login = web.tokens && request.url === "/login" && request.method === "POST";
  if (bearer || login) {
    if (origin !== undefined && !own(request.headers.host)) throw new UserError(403, "Wrong sender.");
  } else if (request.method === "POST" && !hosts.some(own)) throw new UserError(403, "Wrong sender.");
  if (openid && /^\/openid(?:[/?]|$)/.test(request.url)) {
    if (bearer || !app) throw new UserError(403, "Wrong sender.");
    const origin = address ?? "http://" + request.headers.host;
    const input = request.method === "POST" ? await body(request) : null;
    if (place && input) allow("openid " + place, 300, "Too many are logging in. Try again soon.", places);
    return openid.handle(request, response, input, { origin, cookieName: cookieName(), cookie, protect: PROTECT }, (login) => {
      use(main);
      const made = transaction(() => openid.admit(db, accounts, app.roles, login));
      broadcast();
      return made;
    });
  }
  const found = request.url.match(SPACE);
  const space = found?.[1] ?? null;
  const url = found ? request.url.slice(found[0].length) || "/" : request.url;
  if (space && app && !app.space) throw new UserError(404, "The page does not exist.");
  const path = url.split("?", 1)[0];
  // With a site, Skimra's own pages are under /skimra, also those of a space.
  const ownPage = site && !space ? path.match(/^\/skimra(\/.*)?$/) : null;
  const theirs = ownPage?.[1]?.match(SPACE);
  const pageSpace = theirs?.[1] ?? space;
  if (theirs && app && !app.space) throw new UserError(404, "The page does not exist.");
  const screen = !site ? url : ownPage ? (theirs ? ownPage[1].slice(theirs[0].length) : ownPage[1]) || "/" : null;
  const token = sessionOf(request);
  const file = /^\/files\/(receipt|\d{1,6})\/([a-f0-9]{48})$/.exec(url);
  if (file && (request.method === "GET" || request.method === "POST")) {
    const input = request.method === "POST" ? await body(request) : null;
    return serveFile(response, file, token, space, place, input);
  }
  if (request.method === "GET" && (screen === "/" || (!pageSpace && Object.hasOwn(assets, screen)))) {
    page(response, screen, pageSpace);
  } else if (request.method === "GET" && EVENTS.test(url)) {
    const show = url.match(EVENTS)[1];
    stream(request, response, { token, place, space, show });
  } else if (request.method === "GET" && API.test(url)) {
    read(request, response, url, token, place, space);
  } else if (request.method === "POST") {
    use(main);
    const input = await body(request, url, app && !(space && !spaces.exists(space)) ? visitorOf(space, token) : null);
    if (login && input.token !== true && !origin) throw new UserError(403, "Wrong sender.");
    if (bearer && Object.hasOwn(signIns, url)) throw new UserError(403, "Wrong sender.");
    // Nothing below may wait before it is done with the database it works with.
    use(main);
    if (url === "/search") {
      changeable(input);
      search(input, space, token);
      response.writeHead(204).end();
    } else if (!app) throw new UserError(503, "The app is starting. Try again soon.");
    else if (Object.hasOwn(withReceipt, url)) fromHolder(url, input, response, space, place);
    else if (app?.space) toSpaces(space, url, input, token, response, place);
    else await toApp(url, input, token, response, place);
  } else {
    // A mistyped api must not get the page of the site, which would look like an answer.
    // A bad connection file may itself be inside the site. Serve nothing there until it passes.
    const ready = !web.connect || (app && !state.errors.length);
    if (site && ready && request.method === "GET" && screen === null && !url.startsWith("/api/")) {
      // At the address of a space there is the page itself, and its files are asked for from the top.
      const found = !space ? url : extname(path) ? null : "/";
      if (found && await site(found, response, address, space ? { ...PROTECT, ...UNLISTED } : PROTECT)) return;
    }
    throw new UserError(404, "The page does not exist.");
  }
}

function refuse(response, error) {
  // SQLite's code for a full database, which a space is when it has reached its limit.
  const full = error.errcode === 13;
  const known = full || error instanceof UserError || error instanceof AccountError;
  if (!known) console.error("Internal error:", error.message);
  if (response.headersSent) return response.end();
  const message = full ? "It cannot hold more." : known ? error.message : "Something went wrong.";
  response.writeHead(full ? 507 : known ? error.status : 500, { "content-type": "application/json" });
  response.end(JSON.stringify({ message: say(message), field: error.field }));
}

// A copy is made unless one is younger than `than`, so that restarting often does not fill the disk.
function backup(than) {
  const folder = backups || folderFor(databasePath);
  try {
    if (age(databasePath, folder) >= than) copy(main.db, databasePath, folder);
  } catch (error) {
    console.error(`No backup was made: ${error.message}`);
  }
  tidy();
}

// The daily copy. What is over is not removed meanwhile, or it could stay in the log that the copy is read from.
let copying = null;
function backupAside() {
  const folder = backups || folderFor(databasePath);
  if (copying) return;
  if (age(databasePath, folder) < DAILY) return tidy();
  copying = Promise.resolve(sweeping)
    .then(() => copyAside(databasePath, folder))
    .catch((error) => console.error(`No backup was made: ${error.message}`))
    .finally(() => {
      copying = null;
      tidy();
    });
}

function tidy() {
  try {
    prune(databasePath, backups || folderFor(databasePath));
  } catch (error) {
    console.error(`Old backups were not removed: ${error.message}`);
  }
}

const certificate = () => ({ cert: readFileSync(cert), key: readFileSync(key) });
const listen = (answer) => (cert ? createSecureServer(certificate(), answer) : createServer(answer));
let server = null;
if (!importing) {
server = listen((request, response) => {
  handle(request, response).catch((error) => refuse(response, error));
});

server.requestTimeout = 30_000;
// Longer than Cloudflare Tunnel keeps an idle connection, which is 90 seconds. Otherwise the server can
// close one just as something is sent on it, and what a person saved is lost.
server.keepAliveTimeout = 95_000;
// Read when the connection opens. It is gone if the sender hangs up before the answer is made.
server.on(cert ? "secureConnection" : "connection", (socket) => {
  socket.seen = socket.remoteAddress;
});

// What stands between the app and the visitor can close a page that has been silent for long.
setInterval(() => {
  for (const [response, client] of clients) {
    // Nothing taken for a whole beat: the page is gone, or is only there to fill the server.
    if (client.busy) {
      if (Date.now() - client.wrote >= HEARTBEAT) drop(response, client);
    } else if (!client.once) response.write(":\n\n");
  }
}, HEARTBEAT);

if (address) {
  tidy();
  setInterval(backupAside, HOURLY);
}
if (cert) {
  // A renewed certificate is used without a restart.
  setInterval(() => {
    try {
      server.setSecureContext(certificate());
    } catch (error) {
      console.error(`The certificate cannot be read: ${error.message}`);
    }
  }, HOURLY);
}

server.on("error", (error) => {
  console.error(
    error.code === "EADDRINUSE"
      ? `Port ${portArgument} is already in use. Choose another with --port.`
      : `The server could not start: ${error.message}`,
  );
  process.exit(1);
});

server.listen(Number(portArgument), cert ? undefined : "127.0.0.1", () => {
  const url = address ?? `http://localhost:${server.address().port}`;
  if (site) accounts.setAddress(url + "/skimra");
  if (address && !cert) console.log(`Send its traffic to http://localhost:${server.address().port}`);
  console.log(`The app is running at ${url}`);
  if (openMode !== "open") return;
  const [command, ...args] = {
    win32: ["cmd", "/c", "start", "", url],
    darwin: ["open", url],
  }[process.platform] ?? ["xdg-open", url];
  spawn(command, args, { stdio: "ignore" }).on("error", () => {});
});

const input = createInterface({ input: process.stdin });
input.on("line", (line) => receive(JSON.parse(line)));
// If the compiler stops, the server must not be left behind.
input.on("close", () => {
  for (const id of [...opened.keys()]) shut(id);
  main.db.close();
  process.exit(0);
});
} else {
  const { runImport } = await import("./import.mjs");
  await runImport(
    {
      initStore,
      openDatabase,
      lock,
      use,
      main: () => main,
      db: () => db,
      accounts: () => accounts,
      spaces: () => spaces,
      setApp(next) {
        app = next;
        version += 1;
      },
      prepare,
      migrate,
      forget,
      begin,
      current: () => current,
      rt,
      rows,
      rowById,
      recordLabel,
      existsById,
      findData,
      people,
      parse,
      follow,
      obey,
      insert,
      kept,
      fallback,
      nameOf,
      stored,
      lower,
      beyond,
      quoted,
      statement,
      transaction,
      UserError,
      EMPTY,
      MAX_SPACE_ROWS,
      MAX_SPACE_STEPS,
      MAX_SPACE_PAGES,
      today,
      now,
      history,
    },
    databasePath,
    JSON.parse(settings),
  );
}
