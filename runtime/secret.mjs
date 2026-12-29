// Protected values are stored encrypted, with AES-256-GCM. The key has a file of its own beside the
// database, so a database or a copy of one says nothing about them without it.
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, readFileSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const CIPHER = "aes-256-gcm";
// What is stored: the version of this form, a number used once, a seal, and the value.
const FORM = 1;
const NONCE = 12;
const START = 1 + NONCE + 16;
// Opening a value takes a while, so those that have been opened are remembered. Anyone can fill a space,
// so there is one limit in bytes for all of them together, and the oldest are forgotten first.
export const MAX_OPENED = 32 * 1024 * 1024;
const opened = new Map();
let size = 0;
export const openedSize = () => size;
// A letter takes at most two bytes, and each entry some more.
const weigh = (name, value) => 100 + 2 * (name.length + String(value).length);

function remember(name, value) {
  opened.set(name, value);
  size += weigh(name, value);
  for (const [oldest, kept] of opened) {
    if (size <= MAX_OPENED) return;
    opened.delete(oldest);
    size -= weigh(oldest, kept);
  }
}

export const keyFileOf = (database) =>
  process.env.SKIMRA_KEY || join(dirname(database), `${basename(database, ".db")}.key`);

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function read(file) {
  let text = "";
  try {
    // Another command can have made the file and not written to it yet.
    for (let i = 0; i < 50 && !text; i++) {
      if (i) pause(20);
      text = readFileSync(file, "utf8");
    }
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const key = Buffer.from(text.trim(), "base64");
  if (key.length !== 32) throw new Error(`${file} does not hold a key.`);
  return key;
}

// On the disk before anything is stored with it, or a power cut could leave values that nothing opens.
function make(file) {
  const made = openSync(file, "wx", 0o600);
  try {
    writeSync(made, `${randomBytes(32).toString("base64")}\n`);
    fsyncSync(made);
  } finally {
    closeSync(made);
  }
}

const derive = (key, use) => Buffer.from(hkdfSync("sha256", key, "", `skimra ${use}`, 32));
// Tells whether a key is the right one, without telling anything about it.
const proof = (key) => derive(key, "proof").toString("base64");

function proofIn(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = '_settings'").get()) return null;
  return db.prepare("SELECT value FROM _settings WHERE name = 'key'").get()?.value ?? null;
}

// Whether what is stored in `db` can be opened with the key that belongs to `database`.
export function fits(db, database) {
  const wanted = proofIn(db);
  if (!wanted) return true;
  const key = read(keyFileOf(database));
  return key !== null && proof(key) === wanted;
}

// `main` is the app's own database. A key is only made when nothing has been stored with one.
export function openSecret(main, database) {
  const file = keyFileOf(database);
  // Asked for first, because another command can make the key in between.
  const wanted = proofIn(main);
  let key = read(file);
  if (!key && wanted) {
    throw new Error(`The key ${file} is missing, and what is stored cannot be read without it. Put it back.`);
  }
  if (!key) {
    try {
      make(file);
      console.log(
        `Protected values are encrypted with the key in ${file}. Keep a copy of it somewhere safe. Nothing can open them without it.`,
      );
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    key = read(file);
  }
  if (!wanted) main.prepare("INSERT OR IGNORE INTO _settings VALUES ('key', ?)").run(proof(key));
  if (proof(key) !== proofIn(main)) {
    throw new Error(`The key ${file} is not the one that this app was started with. Put the right one back.`);
  }
  const codes = derive(key, "codes");
  return {
    // Each space has a key of its own, so what is stored in one cannot be moved to another.
    vault: (space) => vault(derive(key, `data ${space}`), space),
    // A code is short enough to be found by trying them all, but only for someone who has the key.
    mark: (space, code) => createHmac("sha256", codes).update(`${space}:${code}`).digest(),
  };
}

// Used for dry-run checks when no database or key exists on disk yet.
export function ephemeralSecret() {
  const key = randomBytes(32);
  const codes = derive(key, "codes");
  return {
    vault: (space) => vault(derive(key, `data ${space}`), space),
    mark: (space, code) => createHmac("sha256", codes).update(`${space}:${code}`).digest(),
  };
}

function decrypt(key, bytes, at, binary = false) {
  try {
    if (bytes[0] !== FORM) throw new Error("unknown form");
    const cipher = createDecipheriv(CIPHER, key, bytes.subarray(1, 1 + NONCE), { authTagLength: 16 });
    cipher.setAAD(Buffer.from(at)).setAuthTag(bytes.subarray(1 + NONCE, START));
    if (binary) return Buffer.concat([cipher.update(bytes.subarray(START)), cipher.final()]);
    return JSON.parse(cipher.update(bytes.subarray(START), undefined, "utf8") + cipher.final("utf8"));
  } catch {
    throw Object.assign(new Error("A stored value is damaged."), { damaged: true });
  }
}

// `at` is the field. A value that has been moved to another field cannot be opened.
const vault = (key, space) => ({
  openBytes(bytes, at) {
    return decrypt(key, bytes, at, true);
  },
  seal(value, at) {
    const nonce = randomBytes(NONCE);
    const cipher = createCipheriv(CIPHER, key, nonce).setAAD(Buffer.from(at));
    const body = Buffer.concat([cipher.update(Buffer.isBuffer(value) ? value : JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([Buffer.of(FORM), nonce, cipher.getAuthTag(), body]);
  },
  // A value from before there was encryption is as it is.
  open(value, at) {
    if (!(value instanceof Uint8Array)) return value;
    const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    const name = `${space}:${at}:${bytes.toString("latin1", 1, START)}`;
    const known = opened.get(name);
    if (known !== undefined) return known;
    const found = decrypt(key, bytes, at);
    remember(name, found);
    return found;
  },
});
