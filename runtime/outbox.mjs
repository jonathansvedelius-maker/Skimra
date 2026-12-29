// A button only writes. A separate turn takes one committed message at a time.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { validateHeaderName, validateHeaderValue } from "node:http";
import { request } from "node:https";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const MAX = 64 * 1024;
const MAX_WAITING = 500;
// With those that failed, which are kept for a while.
const MAX_KEPT = 10 * MAX_WAITING;
const TIMEOUT = 3000;
const DAY = 86_400_000;
// The last one is used until a day has passed.
const DELAYS = [1000, 4000, 16_000, 60_000, 300_000, 900_000];
const LEFT = 30 * DAY;
const object = (v) => v && typeof v === "object" && !Array.isArray(v);

function requireThat(ok) {
  if (!ok) throw new Error("Invalid outgoing message or connection.");
}

function read(file, site) {
  if (site) {
    const path = relative(realpathSync.native(site), realpathSync.native(file));
    requireThat(isAbsolute(path) || /^\.\.[\\/]/.test(path));
  }
  const stat = statSync(file);
  requireThat(stat.isFile() && stat.size <= MAX && stat.nlink === 1);
  const value = JSON.parse(readFileSync(file, "utf8"));
  requireThat(object(value));
  return value;
}

// Substitute only in values, before JSON encoding. A whole placeholder keeps the field's type.
function fill(template, values, depth = 0, budget = { left: MAX }) {
  requireThat(depth < 24);
  const part = (v) => fill(v, values, depth + 1, budget);
  if (Array.isArray(template)) return template.map(part);
  if (object(template)) return Object.fromEntries(Object.entries(template).map(([k, v]) => [k, part(v)]));
  if (typeof template !== "string") return template;
  const get = (key) => {
    requireThat(Object.hasOwn(values, key));
    const value = values[key];
    budget.left -= String(value).length;
    requireThat(budget.left >= 0);
    return value;
  };
  const only = template.match(/^\{([^{}]+)\}$/);
  if (only) return get(only[1]);
  return template.replace(/\{([^{}]+)\}/g, (_, key) => get(key));
}

function connections(receivers, { connect, site }) {
  const config = read(connect, site);
  requireThat(Object.keys(config).length === receivers.length);
  const routes = new Map();
  for (const receiver of receivers) {
    const { name, fields } = receiver;
    requireThat(Object.hasOwn(config, name));
    const entry = config[name];
    requireThat(object(entry) && Object.keys(entry).every((k) => ["url", "headersFile", "body"].includes(k)));
    requireThat(typeof entry.url === "string");
    const url = new URL(entry.url);
    requireThat(url.protocol === "https:" && !url.username && !url.password && !url.hash);
    const headers = entry.headersFile === undefined ? {} : read(resolve(dirname(connect), entry.headersFile), site);
    for (const [k, v] of Object.entries(headers)) {
      requireThat(typeof v === "string" && !/^(host|connection|content-.*|transfer-encoding|idempotency-key|upgrade|expect|trailer|te)$/i.test(k));
      validateHeaderName(k);
      validateHeaderValue(k, v);
    }
    if (entry.body !== undefined) {
      requireThat(object(entry.body) || Array.isArray(entry.body));
      fill(entry.body, Object.fromEntries(fields.map(([k]) => [k, ""])));
    }
    // Bind ciphertext to this destination and schema. Header credentials can rotate.
    const identity = createHash("sha256").update(JSON.stringify([url.href, receiver])).digest("hex");
    routes.set(name, { url, headers, template: entry.body, at: (id) => "outbox:" + identity + ":" + id });
  }
  return routes;
}

// No redirect handling and no body reader. Even errors from the other end are private.
function post({ url, headers }, id, body) {
  return new Promise((done) => {
    const req = request(url, {
      method: "POST", agent: false, rejectUnauthorized: true, maxHeaderSize: 8192,
      headers: { ...headers, "Content-Type": "application/json", "Idempotency-Key": id },
      signal: AbortSignal.timeout(TIMEOUT),
    }, (reply) => {
      done(reply.statusCode >= 200 && reply.statusCode < 300);
      reply.destroy();
    });
    req.on("error", () => done(false));
    req.on("close", () => done(false));
    req.end(body);
  });
}

export function outbox(db, vault, receivers, web, live, space) {
  const declared = new Map(receivers.map((r) => [r.name, r]));
  let routes;
  try {
    requireThat(!space || !receivers.length);
    if (web.connect != null) routes = connections(receivers, web);
    else requireThat(!live || !receivers.length);
  } catch {
    throw new Error("Check --connect. Each receiver needs an HTTPS address and files outside the site.");
  }
  if (routes) db.exec("CREATE TABLE IF NOT EXISTS _outbox (id TEXT PRIMARY KEY, receiver TEXT, payload BLOB, state TEXT, tries INTEGER, due INTEGER, expires INTEGER)");

  function put(name, pairs) {
    const fields = declared.get(name)?.fields;
    const values = Object.fromEntries(pairs);
    requireThat(db.isTransaction && fields && fields.length === pairs.length);
    for (const [key, type] of fields) {
      const v = values[key];
      requireThat(Object.hasOwn(values, key) && (type === "Int" ? Number.isSafeInteger(v)
        : type.startsWith("Decimal(") ? /^-?\d+\.\d+$/.test(v)
        : type === "Bool" ? typeof v === "boolean" : ["Date", "Time", "Text"].includes(type) && typeof v === "string"));
    }
    requireThat(Buffer.byteLength(JSON.stringify(values)) <= MAX);
    if (!routes) return false;
    const { every, waiting } = db.prepare("SELECT count(*) AS every, count(*) FILTER (WHERE state IN ('waiting','sending')) AS waiting FROM _outbox").get();
    requireThat(waiting < MAX_WAITING && every < MAX_KEPT);
    const { at, template } = routes.get(name);
    const body = JSON.stringify(template === undefined ? values : fill(template, values));
    requireThat(Buffer.byteLength(body) <= MAX);
    const id = randomUUID();
    const payload = vault.seal(body, at(id));
    db.prepare("INSERT INTO _outbox VALUES (?, ?, ?, 'waiting', 0, ?, ?)").run(id, name, payload, Date.now(), Date.now() + DAY);
    return true;
  }

  let stopped = false;
  let timer;
  async function deliver() {
    let delay = 500;
    try {
      const now = Date.now();
      // Reserve before doing I/O. If the process dies the reservation expires, but the try still counts.
      db.prepare("UPDATE _outbox SET state='failed' WHERE state IN ('waiting','sending') AND due<=? AND expires<=?")
        .run(now, now);
      // The operator has had time to look, and what is in it is somebody's data.
      db.prepare("DELETE FROM _outbox WHERE state IN ('failed','held') AND expires<=?").run(now - LEFT);
      const row = db.prepare("UPDATE _outbox SET state='sending', tries=tries+1, due=? WHERE id=(SELECT id FROM _outbox WHERE state IN ('waiting','sending') AND due<=? ORDER BY due LIMIT 1) RETURNING *")
        .get(now + 2 * TIMEOUT, now);
      if (!row) return;
      delay = 10;
      const { id, receiver, payload, tries } = row;
      let ok = false;
      let state = "held";
      try {
        requireThat(payload instanceof Uint8Array);
        const route = routes.get(receiver);
        requireThat(route);
        const body = vault.open(payload, route.at(id));
        requireThat(typeof body === "string" && Buffer.byteLength(body) <= MAX);
        state = "waiting";
        ok = await post(route, id, body);
      } catch {
        // A changed destination or damaged message must never go elsewhere.
        state = "held";
      }
      if (ok) db.prepare("DELETE FROM _outbox WHERE id=? AND tries=? AND state='sending'").run(id, tries);
      else db.prepare("UPDATE _outbox SET state=?, due=? WHERE id=? AND tries=? AND state='sending'")
        .run(state, Date.now() + (DELAYS[tries - 1] ?? DELAYS.at(-1)), id, tries);
    } catch {
      console.error("Could not update the outgoing queue.");
      delay = 5000;
    } finally {
      if (!stopped) timer = setTimeout(deliver, delay).unref();
    }
  }
  return {
    put,
    start() { if (routes) timer = setTimeout(deliver, 0).unref(); },
    stop() { stopped = true; clearTimeout(timer); },
  };
}

function sent([file, command, id, ...extra]) {
  requireThat(existsSync(file) && !extra.length);
  const db = new DatabaseSync(file, { timeout: 1000 });
  try {
    if (!command) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='_outbox'").get()) return;
      for (const row of db.prepare("SELECT id,receiver,state,tries FROM _outbox ORDER BY due").all()) {
        console.log(row.id, row.receiver, row.state, row.tries);
      }
      return;
    }
    requireThat(id && ["retry", "remove"].includes(command));
    db.exec("PRAGMA secure_delete=ON");
    if (command === "retry" && id === "all") {
      const { changes } = db.prepare("UPDATE _outbox SET state='waiting', tries=0, due=?, expires=? WHERE state='failed'")
        .run(Date.now(), Date.now() + DAY);
      console.log(`${changes} will be sent again.`);
      return;
    }
    const result = command === "remove"
      ? db.prepare("DELETE FROM _outbox WHERE id=? AND state!='sending'").run(id)
      : db.prepare("UPDATE _outbox SET state='waiting', tries=0, due=?, expires=? WHERE id=? AND state IN ('held','failed')")
        .run(Date.now(), Date.now() + DAY, id);
    requireThat(result.changes === 1);
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    sent(process.argv.slice(2));
  } catch {
    console.error("Use skimra sent <file>, retry <failed or held id>, retry all, or remove <idle id>.");
    process.exitCode = 1;
  }
}
