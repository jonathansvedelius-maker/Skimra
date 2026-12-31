// Accounts and sessions. Passwords and tokens are never stored, only their hashes.
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const HASH = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const HOUR = 60 * 60 * 1000;
const SESSION = 12 * HOUR;
const CODE = 24 * HOUR;
const MIN_PASSWORD = 12;
const MAX_PASSWORD = 200;
const MAX_FAILURES = 5;
// From one place, whatever names they try.
const MAX_FAILURES_EACH = 30;
const PAUSE = 60 * 1000;
// How long it is kept who was given what.
const GIVEN = 90 * 24 * HOUR;
// The longest that a role with an end can last. Ten years, as for `keep`.
const MAX_DAYS = 3650;
const MAX_WAITING = 8;
const ENDED = "Your access has ended. Ask whoever let you in if you need it again.";

export class AccountError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const digest = (secret) => createHash("sha256").update(String(secret)).digest();
const secret = () => randomBytes(32).toString("base64url");

export function cleanName(raw) {
  const name = String(raw ?? "").normalize("NFC").trim().toLowerCase();
  if (!/^[\p{L}\p{N}._@-]{1,64}$/u.test(name)) {
    throw new AccountError(400, "A name can only hold letters, digits and . _ @ - (at most 64).");
  }
  return name;
}

let queue = Promise.resolve();
let waiting = 0;

// One at a time: each hash takes 128 MB, so many at once could exhaust the memory.
function hash(password, salt) {
  if (waiting >= MAX_WAITING) throw new AccountError(429, "Too many are logging in. Try again soon.");
  waiting += 1;
  const result = queue.then(
    () =>
      new Promise((resolve, reject) =>
        scrypt(password.normalize("NFC"), salt, 32, HASH, (error, key) => (error ? reject(error) : resolve(key))),
      ),
  );
  queue = result.catch(() => {}).finally(() => (waiting -= 1));
  return result;
}

export function openAccounts(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _users (name TEXT PRIMARY KEY, role TEXT NOT NULL, salt BLOB, hash BLOB);
    CREATE TABLE IF NOT EXISTS _openid (person INTEGER PRIMARY KEY, identity BLOB NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS _sessions (token BLOB PRIMARY KEY, name TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS _codes (code BLOB PRIMARY KEY, name TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS _settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS _people (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS _given (at INTEGER NOT NULL, person INTEGER NOT NULL, name TEXT NOT NULL, what TEXT NOT NULL, role TEXT, was TEXT, giver INTEGER, by TEXT);
    DELETE FROM _people WHERE name NOT IN (SELECT name FROM _users);
    INSERT OR IGNORE INTO _people (name) SELECT name FROM _users ORDER BY name;
  `);
  // Whether somebody has been in to the account, also after its password was reset. That was not kept before,
  // so every account from then counts as used.
  if (!db.prepare("PRAGMA table_info(_users)").all().some((column) => column.name === "used")) {
    db.exec("ALTER TABLE _users ADD COLUMN used INTEGER NOT NULL DEFAULT 0; UPDATE _users SET used = 1");
  }
  // A role can have an end, and what it is `after` that: the role from before, or nothing.
  for (const [table, column, type] of [["_users", "ends", "INTEGER"], ["_users", "after", "TEXT"], ["_given", "ends", "INTEGER"], ["_given", "purpose", "TEXT"], ["_users", "turn", "INTEGER NOT NULL DEFAULT 0"]]) {
    if (db.prepare(`PRAGMA table_info(${table})`).all().some((known) => known.name === column)) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
  // Every question about a role goes through this, so it is over at once, whoever is logged in and whether or not
  // `settle` has been here. Without a role an account is still there, since records belong to it, but not let in.
  db.function("role_now", (role, ends, after) => (ends !== null && ends <= Date.now() ? (after ?? "") : role));
  // What is said about the end, which is nothing any more when it has passed.
  db.function("still", (ends, value) => (ends !== null && ends <= Date.now() ? null : value));
  const ROLE = "role_now(role, ends, after) AS role, still(ends, ends) AS ends, still(ends, after) AS after";
  // Records belong to these numbers. AUTOINCREMENT never gives one out again, so a new account with the name of
  // someone who was removed gets nothing of theirs.
  const nameById = db.prepare("SELECT name FROM _people WHERE id = ?");
  const anyUser = db.prepare("SELECT 1 FROM _users LIMIT 1");
  const whoStmt = db.prepare(
    `SELECT p.id, u.name, turn, ${ROLE} FROM _sessions s JOIN _users u ON u.name = s.name JOIN _people p ON p.name = u.name WHERE s.token = ? AND s.expires > ?`,
  );
  // What each session has opened, and until when: a token to purposes. Only in memory, so that a restart, a new
  // version and an old copy of the database all start with everything closed.
  const openings = new Map();
  // What is open for this session now. It was opened in a role, and is not carried over to another, nor there when
  // somebody gets the role back. `turn` counts the changes, also those that another process has made.
  function openNow(key, { turn, role }) {
    const all = openings.get(key);
    for (const [purpose, one] of all ?? []) if (one.until <= Date.now() || one.turn !== turn || one.role !== role) all.delete(purpose);
    if (all && !all.size) openings.delete(key);
    return all ?? new Map();
  }
  const turnStmt = db.prepare("SELECT turn FROM _users WHERE name = ?");
  const failures = new Map();
  const decoy = randomBytes(16);
  const find = (name) => db.prepare(`SELECT name, ${ROLE}, salt, hash FROM _users WHERE name = ?`).get(name);

  function existing(raw) {
    const user = find(cleanName(raw));
    if (!user) throw new AccountError(404, "There is no such user.");
    return user;
  }

  const idOf = (name) => db.prepare("SELECT id FROM _people WHERE name = ?").get(name)?.id ?? null;
  const forgetOld = () => void db.prepare("DELETE FROM _given WHERE at <= ?").run(Date.now() - GIVEN);

  // Remembers who was given what, for whoever runs the app. `by` is an account, or a name with a space in it that no
  // account can have, or nothing for the command line. It holds no codes and nothing from the app's own data.
  function given(what, name, { role = null, was = null, by = null, ends = null, purpose = null, at = Date.now() }) {
    db.prepare("INSERT INTO _given (at, person, name, what, role, was, giver, by, ends, purpose) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(at, idOf(name), name, what, role, was, by && idOf(by), by, ends, purpose);
    forgetOld();
  }

  // Writes down the roles that are over, and says so in the log. Returns how many they were.
  function settle() {
    const over = db.prepare("SELECT name, role, ends, after FROM _users WHERE ends <= ?").all(Date.now());
    for (const { name, role, ends, after } of over) {
      db.exec("SAVEPOINT settled");
      try {
        // Another process can have done it first, or given the account a new role.
        const done = db.prepare("UPDATE _users SET turn = turn + 1, role = coalesce(after, ''), ends = NULL, after = NULL WHERE name = ? AND ends = ?").run(name, ends);
        if (done.changes) given("ended", name, { role: after, was: role, by: "the time that was set", at: ends });
        // Nobody comes in with an old session or link when the account gets a role again.
        if (done.changes && after === null) forget(name);
      } catch (error) {
        db.exec("ROLLBACK TO settled");
        throw error;
      } finally {
        db.exec("RELEASE settled");
      }
    }
    return over.length;
  }
  settle();
  forgetOld();

  function until(days) {
    if (days === undefined) return null;
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) throw new AccountError(400, `Say from 1 to ${MAX_DAYS} days.`);
    return Date.now() + days * 24 * HOUR;
  }

  function forget(name) {
    db.prepare("DELETE FROM _sessions WHERE name = ?").run(name);
    db.prepare("DELETE FROM _codes WHERE name = ?").run(name);
  }

  function code(name) {
    const value = secret();
    db.prepare("INSERT INTO _codes VALUES (?, ?, ?)").run(digest(value), name, Date.now() + CODE);
    return value;
  }

  function session(name, bearer = false) {
    const token = secret();
    db.prepare("DELETE FROM _sessions WHERE expires <= ?").run(Date.now());
    db.prepare("INSERT INTO _sessions VALUES (?, ?, ?)").run(digest(bearer ? "Bearer " + token : token), name, Date.now() + SESSION);
    return token;
  }

  // Counted before the check, so parallel attempts cannot slip past the limit.
  // For a place, one is forgotten each minute, so that many people behind one address are not held back for ever.
  function count(key, limit, forgets = false) {
    const now = Date.now();
    const failed = failures.get(key) ?? { count: 0, until: 0, at: now };
    if (failed.until > now) throw new AccountError(429, "Too many attempts. Wait a minute and try again.");
    if (forgets) {
      const minutes = Math.floor((now - failed.at) / PAUSE);
      failed.count = Math.max(0, failed.count - minutes);
      failed.at += minutes * PAUSE;
    }
    failed.count += 1;
    if (failed.count >= limit) failed.until = now + PAUSE;
    failures.delete(key);
    failures.set(key, failed);
    if (failures.size > 10_000) failures.delete(failures.keys().next().value);
  }

  // A login that was right, or never tested, is not counted. The wrong ones before it are, or anybody with an account of their own
  // could log in now and then and go on guessing the passwords of others.
  function right(key, limit) {
    const failed = failures.get(key);
    if (!failed?.count) return;
    failed.count -= 1;
    if (failed.count < limit) failed.until = 0;
    if (!failed.count) failures.delete(key);
  }

  return {
    session, forget, forgetOld, settle,
    given: () => db.prepare("SELECT at, name, what, role, was, by, ends, purpose FROM _given ORDER BY at, rowid").all(),
    invited: (value) => db.prepare("SELECT name FROM _codes WHERE code = ? AND expires > ?").get(digest(value), Date.now())?.name,
    // Where people reach the app, for the links that `skimra user` prints.
    address: () => db.prepare("SELECT value FROM _settings WHERE name = 'address'").get()?.value ?? null,
    setAddress(address) {
      db.prepare("DELETE FROM _settings WHERE name = 'address'").run();
      if (address) db.prepare("INSERT INTO _settings VALUES ('address', ?)").run(address);
    },

    any: () => Boolean(anyUser.get()),

    list: () =>
      db.prepare(`SELECT name, ${ROLE}, hash IS NOT NULL OR identity IS NOT NULL AS ready, used FROM _users JOIN _people USING(name) LEFT JOIN _openid ON person = id ORDER BY name`).all(),

    add(raw, role, by, days) {
      const name = cleanName(raw);
      const ends = until(days);
      if (find(name)) throw new AccountError(409, "The user already exists.");
      db.prepare("INSERT INTO _users (name, role, ends) VALUES (?, ?, ?)").run(name, role, ends);
      db.prepare("INSERT INTO _people (name) VALUES (?)").run(name);
      given("added", name, { role, by, ends });
      return code(name);
    },

    nameOf: (id) => nameById.get(id)?.name ?? null,
    people: () => db.prepare(`SELECT p.id, p.name, role_now(role, ends, after) AS role FROM _people p JOIN _users u ON u.name = p.name ORDER BY p.name`).all(),

    // With `days` the account goes back to the role it has now. When that has an end too, it goes back to what comes
    // after it, so that nothing lasts longer because of this.
    // `keep` leaves the end as it is.
    setRole(raw, role, by, days, keep = false) {
      settle();
      const { name, role: was, ends: before, after } = existing(raw);
      const ends = keep ? before : until(days);
      const back = ends === null ? null : keep ? after : before === null ? was || null : after;
      db.prepare("UPDATE _users SET turn = turn + (role <> ?), role = ?, ends = ?, after = ? WHERE name = ?").run(role, role, ends, back, name);
      if (role !== was || ends !== before) given("role", name, { role, was, by, ends });
      return back;
    },

    // Ends every session, and every link that has not been used.
    signOut: (raw) => forget(existing(raw).name),

    // The old password and all sessions stop working at once.
    reset(raw, by) {
      const { name, role } = existing(raw);
      forget(name);
      db.prepare("DELETE FROM _openid WHERE person = (SELECT id FROM _people WHERE name = ?)").run(name);
      db.prepare("UPDATE _users SET salt = NULL, hash = NULL WHERE name = ?").run(name);
      given("link", name, { role, by });
      return code(name);
    },

    remove(raw, by) {
      settle();
      const { name, role: was } = existing(raw);
      given("removed", name, { was, by });
      forget(name);
      db.prepare("DELETE FROM _openid WHERE person = (SELECT id FROM _people WHERE name = ?)").run(name);
      db.prepare("DELETE FROM _people WHERE name = ?").run(name);
      db.prepare("DELETE FROM _users WHERE name = ?").run(name);
    },

    who(token) {
      if (!token) return null;
      const key = digest(token);
      const user = whoStmt.get(key, Date.now());
      if (!user?.role) return null;
      const open = openings.size ? Object.fromEntries([...openNow(key.toString("hex"), user)].map(([purpose, { until }]) => [purpose, until])) : {};
      return { id: user.id, name: user.name, role: user.role, ends: user.ends, open };
    },

    // Writes down that somebody opens a purpose for this session, and gives what opens it. Call that when it is
    // stored, or something could be open that the log does not say. `may` is asked about the role as it is now.
    // One that is open already stays as it is, so that nothing is open for longer than what the log says.
    open(token, purpose, hours, may) {
      const user = this.who(token);
      if (!user || !may(user)) return null;
      if (Object.hasOwn(user.open, purpose)) return () => {};
      const until = Date.now() + hours * HOUR;
      given("opened", user.name, { role: user.role, by: user.name, ends: until, purpose });
      const { turn } = turnStmt.get(user.name);
      return () => {
        for (const [key, all] of openings) if (![...all.values()].some(({ until }) => until > Date.now())) openings.delete(key);
        const key = digest(token).toString("hex");
        openings.set(key, (openings.get(key) ?? new Map()).set(purpose, { until, turn, role: user.role }));
      };
    },
    closeAll: () => openings.clear(),

    logout(token) {
      const key = digest(token);
      openings.delete(key.toString("hex"));
      db.prepare("DELETE FROM _sessions WHERE token = ?").run(key);
    },

    // `place` is where the visitor comes from, so a stranger cannot lock somebody else out.
    async login({ name: raw, password }, place = "", bearer = false) {
      const wrong = new AccountError(401, "Wrong name or password.");
      if (typeof raw !== "string" || typeof password !== "string") throw wrong;
      if (password.length > MAX_PASSWORD) throw wrong;
      let name;
      try {
        name = cleanName(raw);
      } catch {
        throw wrong;
      }
      const attempt = `${place} ${name}`;
      if (place) count(place, MAX_FAILURES_EACH, true);
      count(attempt, MAX_FAILURES);

      const user = find(name);
      // Unknown names take as long as known ones, so the time does not reveal who has an account.
      let tested;
      try {
        tested = hash(password, user?.salt ?? decoy);
      } catch (error) {
        // Too many are waiting, so nobody has learned whether it was right.
        right(attempt, MAX_FAILURES);
        if (place) right(place, MAX_FAILURES_EACH);
        throw error;
      }
      const key = await tested;
      if (!user?.hash || !timingSafeEqual(key, user.hash)) throw wrong;
      const current = find(name);
      if (!current?.hash || !timingSafeEqual(current.hash, user.hash)) throw wrong;
      failures.delete(attempt);
      if (place) right(place, MAX_FAILURES_EACH);
      // Only told to somebody who knows the password.
      if (!current.role) throw new AccountError(403, ENDED);
      return session(name, bearer);
    },

    async setup({ code: value, password }) {
      if (typeof password !== "string" || password.length < MIN_PASSWORD) {
        throw new AccountError(400, `Use at least ${MIN_PASSWORD} characters.`);
      }
      if (password.length > MAX_PASSWORD) throw new AccountError(400, "The password is too long.");
      const used = new AccountError(400, "The link has expired or is already used. Ask for a new one.");
      const valid = () =>
        db.prepare("SELECT name FROM _codes WHERE code = ? AND expires > ?").get(digest(value), Date.now());
      if (!valid()) throw used;
      const salt = randomBytes(16);
      const key = await hash(password, salt);
      // Checked again, because the link may have been used while the hash was computed.
      const owner = valid();
      if (!owner) throw used;
      if (!find(owner.name).role) throw new AccountError(403, ENDED);
      forget(owner.name);
      db.prepare("UPDATE _users SET salt = ?, hash = ?, used = 1 WHERE name = ?").run(salt, key, owner.name);
      for (const key of failures.keys()) if (key.endsWith(` ${owner.name}`)) failures.delete(key);
      return session(owner.name);
    },
  };
}
