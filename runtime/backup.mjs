// Copies of the database. Used by the server, and by: skimra backup <file>, skimra restore <file> <copy>
// An app with space has one database for each, so its copy is a folder.
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker, workerData } from "node:worker_threads";
import { fits, keyFileOf } from "./secret.mjs";
import { folderOf, ID } from "./spaces.mjs";

const KEEP = 14;
const DAY = 24 * 60 * 60 * 1000;
const MAIN = "app.db";

const nameOf = (database) => basename(database, ".db");
const stamp = () => new Date().toISOString().slice(0, 19).replaceAll(":", "");
export const folderFor = (database) => join(dirname(database), "backups");
const spaceOf = (file) => (file.endsWith(".db") && ID.test(file.slice(0, -3)) ? file.slice(0, -3) : null);
const gone = (path) => rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

const setting = (db, name) => (has(db, "_settings") ? db.prepare("SELECT value FROM _settings WHERE name = ?").get(name)?.value : undefined);
const LOGS = ["-wal", "-shm"];

// A name that nothing has, also when two are made within a second.
function free(start, end) {
  let path = `${start}${end}`;
  for (let n = 2; existsSync(path); n++) path = `${start}-${n}${end}`;
  return path;
}

// Only works when nobody else has the database open.
export function alone(db) {
  try {
    db.exec("PRAGMA journal_mode = DELETE");
  } catch {
    throw new Error("The app is running. Stop it first.");
  }
}

const has = (db, table) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(table));

function sound(path, main = true) {
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const [{ integrity_check: answer }] = db.prepare("PRAGMA integrity_check").all();
    return answer === "ok" && (!main || has(db, "_users"));
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

// Works while the app is running. Nobody can use a copy to stay logged in.
function save(db, path, main) {
  db.prepare("VACUUM INTO ?").run(path);
  const made = new DatabaseSync(path);
  made.exec("PRAGMA secure_delete = ON");
  for (const table of ["_sessions", "_codes", "_visits"]) {
    if (has(made, table)) made.exec(`DELETE FROM ${table}`);
  }
  if (has(made, "_outbox")) made.exec("UPDATE _outbox SET state = 'held'");
  made.close();
  if (!sound(path, main)) throw new Error("The copy could not be read back.");
}

// How long ago the latest copy made without a mark was made.
export function age(database, folder) {
  const start = `${nameOf(database)}-`;
  let latest = 0;
  try {
    for (const name of readdirSync(folder)) {
      if (!name.startsWith(start) || !/^\d{4}-\d\d-\d\dT\d{6}(\.db)?$/.test(name.slice(start.length))) continue;
      latest = Math.max(latest, statSync(join(folder, name)).mtimeMs);
    }
  } catch {
    // No folder yet, or one that cannot be read. Then a copy is due.
  }
  return Date.now() - latest;
}

// `missed` gets the spaces that could not be copied.
export function copy(db, database, folder, mark = "", missed = []) {
  mkdirSync(folder, { recursive: true });
  const spaces = folderOf(database);
  const whole = existsSync(spaces);
  const [start, end] = [join(folder, `${nameOf(database)}-${stamp()}${mark}`), whole ? "" : ".db"];
  // One with a mark is what was there before something was replaced, so it is never written over.
  const path = mark ? free(start, end) : `${start}${end}`;
  const half = `${path}.half`;
  gone(half);
  try {
    if (!whole) save(db, half, true);
    else {
      mkdirSync(half);
      save(db, join(half, MAIN), true);
      const listed = new Set(db.prepare("SELECT id FROM _spaces").all().map((row) => row.id));
      for (const file of readdirSync(spaces)) {
        const id = spaceOf(file);
        // Opening one that was removed just now would make it again, with nothing in it.
        if (!listed.has(id) || !existsSync(join(spaces, file))) continue;
        try {
          saveSpace(join(spaces, file), join(half, file));
        } catch (error) {
          // One damaged space must not leave all the others without a copy.
          console.error(`The space ${id} is not in the copy: ${error.message}`);
          gone(join(half, file));
          missed.push(id);
        }
      }
      gone(path);
    }
    renameSync(half, path);
  } finally {
    gone(half);
  }
  return path;
}

// The same in a thread of its own, so that the app answers meanwhile. It opens the database for itself.
export const copyAside = (database, folder) =>
  new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { copies: { database, folder } } });
    worker.once("error", reject);
    worker.once("exit", (code) => (code ? reject(new Error("It was stopped.")) : resolve()));
  });

if (workerData?.copies) {
  const { database, folder } = workerData.copies;
  const db = new DatabaseSync(database, { timeout: 5000 });
  try {
    copy(db, database, folder);
  } finally {
    db.close();
  }
}

function saveSpace(from, to) {
  const space = new DatabaseSync(from, { timeout: 5000 });
  try {
    save(space, to, false);
  } finally {
    space.close();
  }
}

// Only removes what `copy` made without a mark, and what is left of one that was stopped halfway.
export function prune(database, folder) {
  if (!existsSync(folder)) return;
  const start = `${nameOf(database)}-`;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.name.startsWith(start)) continue;
    const half = entry.name.slice(start.length).match(/^(\d{4}-\d\d-\d\d)T\d{6}\S*\.half(-journal)?$/);
    if (half && Date.now() - Date.parse(half[1]) > 2 * DAY) gone(join(folder, entry.name));
    const found = entry.name.slice(start.length).match(/^(\d{4}-\d\d-\d\d)T\d{6}(\.db)?$/);
    if (!found || Date.now() - Date.parse(found[1]) <= KEEP * DAY) continue;
    const path = join(folder, entry.name);
    if (found[2] && entry.isFile()) rmSync(path);
    else if (!found[2] && entry.isDirectory() && readdirSync(path).every((file) => file.endsWith(".db"))) gone(path);
  }
}

// Every app says which key it has from its first start. A copy that does not was not made by Skimra.
const opensHere = (db, database) => setting(db, "key") !== undefined && fits(db, database);

function restore(database, from) {
  if (!existsSync(from)) throw new Error(`There is no file ${from}.`);
  if (resolve(from) === resolve(database)) throw new Error("That is the database itself. Choose a copy.");
  const whole = statSync(from).isDirectory();
  const spaces = folderOf(database);
  if (existsSync(database) && whole !== existsSync(spaces)) {
    throw new Error("That copy is of another kind of app. Nothing was changed.");
  }
  const inside = whole ? readdirSync(from).filter(spaceOf) : [];
  const main = whole ? join(from, MAIN) : from;
  if (!existsSync(main) || !sound(main) || !inside.every((file) => sound(join(from, file), false))) {
    throw new Error("The copy is damaged, or does not come from Skimra. Nothing was changed.");
  }
  const sealed = new DatabaseSync(main, { readOnly: true });
  const opens = opensHere(sealed, database);
  sealed.close();
  if (!opens) {
    throw new Error(`The copy needs another key than the one in ${keyFileOf(database)}. Put that key there first. Nothing was changed.`);
  }
  let saved = null;
  const missed = [];
  if (existsSync(database)) {
    const db = new DatabaseSync(database, { timeout: 500 });
    try {
      alone(db);
      saved = copy(db, database, folderFor(database), "-before-restore", missed);
    } finally {
      db.close();
    }
  }
  // Everything is copied before anything is replaced, and what was replaced comes back if the rest fails.
  const next = `${database}.new`;
  copyFileSync(main, next);
  // A message in an old copy may already have arrived. Never replay it automatically.
  const restored = new DatabaseSync(next);
  try {
    if (has(restored, "_outbox")) {
      restored.exec("UPDATE _outbox SET state = 'held'");
      console.log("Restored messages are held. Check skimra sent before retrying any of them.");
    }
  } finally {
    restored.close();
  }
  if (!whole) {
    renameSync(next, database);
    return saved;
  }
  const nextSpaces = `${spaces}.new`;
  gone(nextSpaces);
  mkdirSync(nextSpaces);
  for (const file of inside) copyFileSync(join(from, file), join(nextSpaces, file));
  const before = `${spaces}-${stamp()}`;
  const had = existsSync(spaces);
  if (had) renameSync(spaces, before);
  try {
    renameSync(nextSpaces, spaces);
    renameSync(next, database);
  } catch (error) {
    if (existsSync(spaces)) renameSync(spaces, nextSpaces);
    if (had) renameSync(before, spaces);
    throw error;
  }
  // What was there was copied above. What could not be copied is kept where it is.
  if (had && !missed.length) gone(before);
  return saved;
}

// Opens the list of spaces in a copy, when the copy is sound and its key is here.
function openCopy(database, from) {
  const main = join(from, MAIN);
  if (!existsSync(main) || !sound(main)) throw new Error("That is not a copy of an app with spaces.");
  const db = new DatabaseSync(main, { readOnly: true });
  try {
    if (!has(db, "_spaces")) throw new Error("That is not a copy of an app with spaces.");
    if (!opensHere(db, database)) {
      throw new Error(`The copy needs another key than the one in ${keyFileOf(database)}.`);
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

// Someone else can have changed the copy, so what it says is looked at before it is used.
const TIME = 8.64e15;
const listedRight = (space) => ID.test(space.id) && [space.created, space.changed].every((time) => Number.isInteger(time) && Math.abs(time) <= TIME);

export function spacesIn(database, from) {
  const db = openCopy(database, from);
  try {
    const found = db.prepare("SELECT id, created, changed FROM _spaces ORDER BY changed DESC").all();
    return found.filter(listedRight).map((space) => ({ ...space, path: join(from, `${space.id}.db`) }));
  } finally {
    db.close();
  }
}

// Brings one space back from a copy and leaves the others alone. The app has to be stopped. Returns where
// what was there before is kept, and whether the space had been removed.
export function restoreSpace(database, from, id, roles) {
  const file = join(from, `${id}.db`);
  if (!ID.test(id) || !existsSync(file)) throw new Error(`There is no ${id} in that copy.`);
  if (!sound(file, false)) throw new Error("That space is damaged in the copy. Try another copy.");
  const old = openCopy(database, from);
  const db = new DatabaseSync(database, { timeout: 500 });
  const path = join(folderOf(database), `${id}.db`);
  const next = `${path}.new`;
  const before = `${path}.old`;
  // The file and what SQLite has beside it belong together.
  const move = (from, to) => {
    for (const end of ["", ...LOGS]) if (existsSync(`${from}${end}`)) renameSync(`${from}${end}`, `${to}${end}`);
  };
  const clear = (file) => ["", ...LOGS].forEach((end) => gone(`${file}${end}`));
  try {
    const listed = old.prepare("SELECT id, created, changed FROM _spaces WHERE id = ?").get(id);
    if (!listed || !listedRight(listed)) throw new Error(`There is no ${id} in that copy.`);
    const kind = setting(db, "space");
    if (kind !== undefined && kind !== setting(old, "space")) throw new Error("That copy is of another app.");
    alone(db);
    // Something stopped an earlier try halfway, before the new file was there.
    if (existsSync(before) && !existsSync(path)) move(before, path);
    clear(before);
    let saved = null;
    if (existsSync(path)) {
      saved = free(join(folderFor(database), `${nameOf(database)}-${stamp()}-before-restore-${id}`), ".db");
      mkdirSync(folderFor(database), { recursive: true });
      try {
        saveSpace(path, saved);
      } catch {
        // It is damaged, which can be why it is restored. Then the file is kept as it is.
        clear(saved);
        for (const end of ["", ...LOGS]) if (existsSync(`${path}${end}`)) copyFileSync(`${path}${end}`, `${saved}${end}`);
      }
    }
    mkdirSync(folderOf(database), { recursive: true });
    copyFileSync(file, next);
    db.exec("BEGIN IMMEDIATE");
    const removed = !db.prepare("SELECT 1 FROM _spaces WHERE id = ?").get(id);
    // Counted as changed now, or one that is old could be removed again at once.
    db.prepare("INSERT OR REPLACE INTO _spaces VALUES (?, ?, ?)").run(id, listed.created, Date.now());
    // A space that is still there keeps its codes, because those in the copy can have been replaced.
    if (removed) {
      const keys = old.prepare("SELECT key, role FROM _keys WHERE space = ?").all(id);
      for (const { key, role } of keys) {
        if (!roles.includes(role)) continue;
        // A code is made together with its space, so no other space can have the same.
        const other = db.prepare("SELECT 1 FROM _keys WHERE key = ? AND space != ?").get(key, id);
        if (other || !(key instanceof Uint8Array)) throw new Error("The codes in that copy are not right. Nothing was changed.");
        db.prepare("INSERT OR REPLACE INTO _keys VALUES (?, ?, ?)").run(key, id, role);
      }
      const mail = has(old, "_contacts") && old.prepare("SELECT mail FROM _contacts WHERE space = ?").get(id);
      if (mail?.mail instanceof Uint8Array) db.prepare("INSERT OR REPLACE INTO _contacts VALUES (?, ?)").run(id, mail.mail);
    }
    // What was there is kept beside until the list is written, and comes back if that fails.
    try {
      move(path, before);
      renameSync(next, path);
      db.exec("COMMIT");
    } catch (error) {
      // Each file takes its place back, and one that was never moved is left alone.
      if (existsSync(before)) move(before, path);
      throw new Error(`It could not be put in place, so nothing was changed: ${error.message}`);
    }
    clear(before);
    return { saved, removed };
  } finally {
    // Closing without a commit leaves the list as it was.
    gone(next);
    db.close();
    old.close();
  }
}

export function command([kind, database, argument]) {
  try {
    if (kind === "restore") {
      const saved = restore(database, argument);
      console.log("The copy is restored. Everyone has to log in again.");
      if (existsSync(folderOf(database))) {
        console.log("Codes that were replaced after the copy was made work again. Replace them with: skimra spaces <file> code <id>");
      }
      if (saved) console.log(`What was there before is kept in ${saved}`);
      return;
    }
    if (!existsSync(database)) throw new Error("The app has no database yet.");
    const db = new DatabaseSync(database, { timeout: 5000 });
    console.log(`Saved ${copy(db, database, argument || folderFor(database))}`);
    console.log(`It can only be used with the key in ${keyFileOf(database)}, which is not in the copy. Keep one of that too, somewhere else.`);
    db.close();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (["backup", "restore"].includes(process.argv[2])) command(process.argv.slice(2));
