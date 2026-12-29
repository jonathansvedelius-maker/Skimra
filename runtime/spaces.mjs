// Spaces: a database for each, and the codes that let people in. The app's own database keeps the list.
// Codes and visits are never stored, only their hashes.
import { createHash, randomBytes, randomInt } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AccountError, openAccounts } from "./accounts.mjs";
import { alone, restoreSpace, spacesIn } from "./backup.mjs";
import { openSecret } from "./secret.mjs";

export const VISIT = 30 * 24 * 60 * 60 * 1000;
// How many can be signed in with one code. The ones that have been in longest give way.
export const MAX_VISITS = 300;
export const ID = /^[a-z0-9]{8}$/;
const FILE = /^([a-z0-9]{8})\.db(\.old|\.new)?(-wal|-shm|-journal)?$/;
const DAY = 24 * 60 * 60 * 1000;
const CONTACT = "_contacts.mail";
// Without those that look like each other. Eight of them can be written in 850,000 million ways.
const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";
export const makeCode = (length) => Array.from({ length }, () => LETTERS[randomInt(LETTERS.length)]).join("");
const eight = () => makeCode(8);
// People write a code with or without the line, and in small letters.
export const plain = (code) => (typeof code === "string" ? code : "").slice(0, 100).toLowerCase().replace(/[^a-z0-9]/g, "");
export const written = (code) => code.match(/.{4}/g).join("-").toUpperCase();

export const folderOf = (database) => join(dirname(database), `${basename(database, ".db")}.spaces`);
const digest = (secret) => createHash("sha256").update(String(secret)).digest();
const token = () => randomBytes(32).toString("base64url");

export function openSpaces(main, database, secret) {
  main.exec(`
    CREATE TABLE IF NOT EXISTS _spaces (id TEXT PRIMARY KEY, created INTEGER NOT NULL, changed INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS _keys (key BLOB PRIMARY KEY, space TEXT NOT NULL, role TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS _visits (token BLOB PRIMARY KEY, space TEXT NOT NULL, role TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS _contacts (space TEXT PRIMARY KEY, mail BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS _visits_of ON _visits (space, role, expires);
    CREATE INDEX IF NOT EXISTS _visits_ending ON _visits (expires);
  `);
  const folder = folderOf(database);
  const path = (id) => join(folder, `${id}.db`);
  const exists = (id) => ID.test(id) && Boolean(main.prepare("SELECT 1 FROM _spaces WHERE id = ?").get(id));

  // A file that is still open cannot be removed on Windows. `sweep` takes it later.
  function unlink(name) {
    try {
      rmSync(join(folder, name), { force: true });
    } catch {}
  }

  return {
    path,
    exists,
    count: () => main.prepare("SELECT COUNT(*) AS n FROM _spaces").get().n,
    // The data whose records the spaces are of. The accounts have made the table for settings.
    kind: () => main.prepare("SELECT value FROM _settings WHERE name = 'space'").get()?.value ?? null,
    // The folder is there from the start, so that a copy made before the first space is of the same kind.
    setKind(data) {
      mkdirSync(folder, { recursive: true });
      main.prepare("INSERT OR REPLACE INTO _settings VALUES ('space', ?)").run(data);
    },
    roles: () => main.prepare("SELECT DISTINCT role FROM _keys").all().map((row) => row.role),
    list: () => main.prepare("SELECT id, created, changed FROM _spaces ORDER BY changed DESC").all(),

    add() {
      mkdirSync(folder, { recursive: true });
      const id = eight();
      main.prepare("INSERT INTO _spaces VALUES (?, ?, ?)").run(id, Date.now(), Date.now());
      return id;
    },

    // Where a new code can be sent when one is lost. Only the command line asks for it.
    setMail(id, mail) {
      main.prepare("INSERT OR REPLACE INTO _contacts VALUES (?, ?)").run(id, secret.vault(id).seal(mail, CONTACT));
    },
    mail(id) {
      const found = main.prepare("SELECT mail FROM _contacts WHERE space = ?").get(id);
      // It is always sealed. Something else has been put there by someone else.
      return found?.mail instanceof Uint8Array ? quiet(secret.vault(id).open(found.mail, CONTACT)) : null;
    },

    changed: (id) => void main.prepare("UPDATE _spaces SET changed = ? WHERE id = ?").run(Date.now(), id),

    // The list comes first, so a space that is being removed cannot be opened again.
    remove(id) {
      for (const table of ["_visits", "_keys", "_contacts"]) main.prepare(`DELETE FROM ${table} WHERE space = ?`).run(id);
      main.prepare("DELETE FROM _spaces WHERE id = ?").run(id);
      for (const end of ["", "-wal", "-shm"]) unlink(`${id}.db${end}`);
    },

    older: (days) =>
      main.prepare("SELECT id FROM _spaces WHERE changed < ?").all(Date.now() - days * DAY).map((row) => row.id),

    sweep() {
      if (!existsSync(folder)) return;
      for (const name of readdirSync(folder)) {
        const found = name.match(FILE);
        if (found && !exists(found[1])) unlink(name);
      }
    },

    // A new code for a role. The old one stops working, and those who came in with it are out, except `stays`.
    code(id, role, stays = "") {
      const code = eight();
      main.prepare("DELETE FROM _keys WHERE space = ? AND role = ?").run(id, role);
      main.prepare("DELETE FROM _visits WHERE space = ? AND role = ? AND token != ?").run(id, role, digest(stays));
      main.prepare("INSERT INTO _keys VALUES (?, ?, ?)").run(secret.mark(id, code), id, role);
      return written(code);
    },

    // Which role a code is for, if it is for any.
    roleOf: (id, code) =>
      main.prepare("SELECT role FROM _keys WHERE key = ? AND space = ?").get(secret.mark(id, plain(code)), id)?.role,

    // The space that a code is for, when only the code is known. Each space has marks of its own, so every
    // one is tried. There is a limit to how many they are.
    find(code) {
      const word = plain(code);
      if (word.length !== 8) return null;
      const key = main.prepare("SELECT role FROM _keys WHERE key = ? AND space = ?");
      for (const { id } of main.prepare("SELECT id FROM _spaces").all()) {
        const role = key.get(secret.mark(id, word), id)?.role;
        if (role) return { id, role };
      }
      return null;
    },

    enter(id, role) {
      const made = token();
      main.prepare("DELETE FROM _visits WHERE expires <= ?").run(Date.now());
      main.prepare("INSERT INTO _visits VALUES (?, ?, ?, ?)").run(digest(made), id, role, Date.now() + VISIT);
      main
        .prepare(
          `DELETE FROM _visits WHERE space = ? AND role = ? AND rowid NOT IN
           (SELECT rowid FROM _visits WHERE space = ? AND role = ? ORDER BY expires DESC, rowid DESC LIMIT ${MAX_VISITS})`,
        )
        .run(id, role, id, role);
      return made;
    },

    // A visit to one space says nothing about another.
    who(id, token) {
      if (!token) return null;
      const found = main
        .prepare("SELECT role FROM _visits WHERE token = ? AND space = ? AND expires > ?")
        .get(digest(token), id, Date.now());
      return found ? { name: "", role: found.role } : null;
    },

    leave: (token) => void main.prepare("DELETE FROM _visits WHERE token = ?").run(digest(token)),
  };
}

// What goes wrong with a copy is for the person at the command line to read.
function told(work) {
  try {
    return work();
  } catch (error) {
    throw new AccountError(400, error.message);
  }
}

// The command line: skimra spaces <file> ...
function manage([database, port, data, field, owner, roleList, command = "list", id, role, ...rest]) {
  const roles = roleList.split(",");
  try {
    const wanted = { list: [0, 1], code: [1, 2], remove: [1, 1], restore: [2, 2] }[command];
    const given = [id, role, ...rest].filter((word) => word !== undefined).length;
    if (!wanted || given < wanted[0] || given > wanted[1]) {
      throw new AccountError(400, "Use list [<copy>], code <id> [<role>], remove <id> or restore <id> <copy>.");
    }
    if (!existsSync(database)) throw new AccountError(404, "The app has no database yet.");
    const show = (found) => {
      const day = (time) => new Date(time).toISOString().slice(0, 10);
      for (const space of found) {
        console.log(`${space.id}  started ${day(space.created)}  changed ${day(space.changed)}  ${nameOf(space.path, data, field)}`);
      }
    };
    if (command === "list" && id !== undefined) {
      const found = told(() => spacesIn(database, id));
      if (!found.length) console.log("The copy has no spaces.");
      return show(found);
    }
    if (command === "restore") {
      // The table for contacts can be newer than the database.
      const db = new DatabaseSync(database, { timeout: 500 });
      try {
        told(() => alone(db));
        openAccounts(db);
        openSpaces(db, database);
      } finally {
        db.close();
      }
      const { saved, removed } = told(() => restoreSpace(database, role, id, roles));
      console.log(`${id} is back as it was in the copy. The others are not touched.`);
      console.log(removed ? "The codes from the copy work again." : "It keeps the codes it had now.");
      console.log("What someone has asked you to delete since the copy was made can be back too. Delete it again.");
      if (saved) console.log(`What was there before is kept in ${saved}`);
      return;
    }
    const main = new DatabaseSync(database, { timeout: 5000 });
    // With --site the address of the accounts is Skimra's own page, but a space is shared at the app's.
    const address = openAccounts(main).address()?.replace(/\/skimra$/, "") ?? `http://localhost:${port}`;
    const spaces = openSpaces(main, database, openSecret(main, database));
    if (id !== undefined && !spaces.exists(id)) throw new AccountError(404, "There is no such space.");

    if (command === "list") {
      const found = spaces.list();
      if (!found.length) console.log("Nothing has been started yet.");
      show(found.map((space) => ({ ...space, path: spaces.path(space.id) })));
    } else if (command === "code") {
      const chosen = role ?? owner;
      if (!roles.includes(chosen)) throw new AccountError(400, `The role must be one of: ${roles.join(", ")}.`);
      console.log(`A new code for ${chosen}. The old one no longer works.`);
      console.log(`${address}/s/${id}`);
      console.log(`Code: ${spaces.code(id, chosen)}`);
      const mail = spaces.mail(id);
      if (mail) console.log(`Send it to: ${mail}. Whoever started it gave that address for a lost code.`);
      else console.log("No address was given for a lost code, so make sure who is asking before you give it away.");
    } else {
      spaces.remove(id);
      console.log("It is removed.");
    }
  } catch (error) {
    console.error(error instanceof AccountError ? error.message : `The database cannot be used: ${error.message}`);
    process.exitCode = 1;
  }
}

// Anyone can have written it, so it must not steer the terminal.
const quiet = (text) => String(text ?? "").replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ");

// What the space calls itself.
function nameOf(path, data, field) {
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const row = db.prepare(`SELECT "${field}" AS name FROM "data_${data}" LIMIT 1`).get();
      if (row?.name instanceof Uint8Array) return "(protected)";
      return quiet(row?.name).slice(0, 80);
    } finally {
      db.close();
    }
  } catch {
    return "(cannot be read)";
  }
}

if (process.argv[2] === "manage") manage(process.argv.slice(3));
