// Everything that is stored about somebody with an account, written to a file: skimra person <file> <name>.
// It holds protected values in clear, so it is only written to that file, never to the screen or a log.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AccountError, cleanName, openAccounts } from "./accounts.mjs";
import { openSecret } from "./secret.mjs";

const quoted = (name) => `"${name}"`;
// SQLite ignores case only for the letters a to z.
const folded = (name) => name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
const two = (number) => String(number).padStart(2, "0");
const readable = (name) => name.charAt(0).toUpperCase() + name.slice(1).replaceAll("_", " ");

// Stored as a whole number of the smallest part. Text, so that no reader rounds it.
function decimal(value, scale) {
  const digits = String(Math.abs(value)).padStart(scale + 1, "0");
  return `${value < 0 ? "-" : ""}${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

function write(database, raw, schema) {
  if (!existsSync(database)) throw new AccountError(404, "The app has no database yet.");
  const db = new DatabaseSync(database, { timeout: 5000 });
  openAccounts(db);
  const vault = openSecret(db, database).vault("");
  const name = cleanName(raw);
  // One moment in time, also while the app runs.
  db.exec("BEGIN");
  const user = db.prepare("SELECT name, role_now(role, ends, after) AS role, still(ends, ends) AS ends, still(ends, after) AS after, hash IS NOT NULL AS password, used FROM _users WHERE name = ?").get(name);
  if (!user) throw new AccountError(404, "There is no such user.");
  const { id } = db.prepare("SELECT id FROM _people WHERE name = ?").get(name);
  const people = db.prepare("SELECT name FROM _people WHERE id = ?");
  const nameOf = (person) => (person === 0 ? null : (people.get(person)?.name ?? "Removed user"));
  const open = (value, at) => (value instanceof Uint8Array ? vault.open(value, at) : value);

  // The type and the contents, which are stored apart from the record.
  const file = (at, record, ref) => {
    const found = ref && db.prepare("SELECT content FROM _files WHERE ref = ? AND field = ? AND record = ?").get(ref, at, record);
    if (!found) return null;
    const bytes = vault.openBytes(found.content, `file:${at}:${record}:${ref}`);
    const split = bytes.indexOf(10);
    return { type: bytes.toString("latin1", 0, split), base64: bytes.toString("base64", split + 1) };
  };

  const everybody = new Set(db.prepare("SELECT name FROM _people").all().map((row) => row.name));
  const known = new Map(schema.map((data) => [folded(data.name), data]));
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  // Whether a path like ["client", "owner"], which says who may see the record, leads to them.
  const leads = (data, row, [first, ...rest]) => {
    const field = data.fields.find((f) => f.name === first);
    const value = open(row[Object.keys(row).find((name) => folded(name) === folded(first))], `${folded(data.name)}.${folded(first)}`);
    if (!rest.length) return typeof value === "number" ? value === id : value === user.name;
    const next = known.get(folded(field?.target ?? ""));
    const table = next && tables.find(({ name }) => folded(name) === `data_${folded(next.name)}`);
    const found = table && value && db.prepare(`SELECT * FROM ${quoted(table.name)} WHERE _id = ?`).get(value);
    return Boolean(found) && leads(next, found, rest);
  };
  const records = [];
  // Which records are theirs, by their data and number.
  const theirs = new Map();
  for (const { name: table } of tables) {
    if (!folded(table).startsWith("data_")) continue;
    const stem = folded(table.slice(5));
    const data = known.get(stem) ?? { name: table.slice(5), fields: [] };
    const columns = db.prepare(`PRAGMA table_info(${quoted(table)})`).all();
    const persons = columns.filter((column) => column.type === "PERSON");
    // Kept from a field as it was before people had accounts.
    const place = (column) => `${stem}.${folded(column.name).replace(/^_was_/, "")}`;
    // A text that is exactly the name, which is how a record says whose it is without a Person.
    const texts = columns.filter((column) => column.type === "TEXT" && !["_id", "_turn", "_made"].includes(column.name));
    const named = (row) => texts.filter((column) => open(row[column.name], place(column)) === user.name);
    // Theirs because something it points to is.
    const ways = data.seen?.people ?? [];
    const through = (row) => ways.filter((path) => leads(data, row, path)).map((path) => path.join("."));
    const found = [];
    for (const row of db.prepare(`SELECT * FROM ${quoted(table)} ORDER BY _id`).iterate()) {
      if (persons.some((column) => row[column.name] === id) || named(row).length || through(row).length) found.push(row);
    }
    if (!found.length) continue;
    theirs.set(stem, new Set(found.map((row) => row._id)));
    for (const row of found) {
      const values = {};
      const others = [];
      for (const column of columns) {
        if (column.name === "_id") continue;
        if (column.name === "_turn") continue;
        const field = data.fields.find((f) => folded(f.name) === folded(column.name));
        const label = column.name === "_made" ? "Made on" : (field?.label ?? readable(column.name));
        const at = place(column);
        let value = open(row[column.name], at);
        if (column.type === "PERSON") {
          if (value !== 0 && value !== id) others.push(label);
          value = nameOf(value);
        } else if (column.type === "IMAGE" || column.type === "FILE") value = file(at, row._id, value);
        else if (column.type === "BOOLEAN") value = value === 1;
        else if (column.type.startsWith("INT_DECIMAL")) value = decimal(value, Number(column.type.slice(11)));
        else if (column.type === "TEXT_CHOICES") value = value ? JSON.parse(value) : [];
        // Only which record it is. Its fields can be about somebody else.
        else if (column.type === "RECORD") value = value === 0 ? null : { data: field?.target ?? null, record: value };
        else if (texts.includes(column) && value !== user.name && everybody.has(value)) others.push(label);
        // Two fields can have the same label, and none of them may be lost.
        values[Object.hasOwn(values, label) ? `${label} (${column.name})` : label] = value;
      }
      const own = persons.some((column) => row[column.name] === id);
      const ledTo = through(row);
      const byName = own || ledTo.length ? [] : named(row).map((column) => column.name);
      // What is in it is kept from them in the app, so somebody else may have written it in confidence.
      const kept = data.seen && !ledTo.length && !data.seen.roles.includes(user.role);
      records.push({
        data: data.name,
        record: row._id,
        values,
        ...(others.length ? { namesOthers: others } : {}),
        ...(byName.length ? { foundByName: byName } : {}),
        ...(!own && ledTo.length ? { foundThrough: ledTo } : {}),
        ...(kept ? { notSeenInTheApp: true } : {}),
      });
    }
  }

  // What others have written about a record of theirs can be about them, or about somebody else who uses the same
  // course or room. So it is told that it is there, and not what it says.
  const linksToTheirs = [];
  for (const { name: table } of tables) {
    const stem = folded(table.slice(5));
    const data = folded(table).startsWith("data_") && known.get(stem);
    if (!data) continue;
    for (const { name: column, type } of db.prepare(`PRAGMA table_info(${quoted(table)})`).all()) {
      const link = type === "RECORD" && data.fields.find((f) => folded(f.name) === folded(column));
      const to = link && theirs.get(folded(link.target ?? ""));
      if (!to) continue;
      for (const row of db.prepare(`SELECT _id, ${quoted(column)} AS at FROM ${quoted(table)} ORDER BY _id`).iterate()) {
        if (!to.has(row.at) || theirs.get(stem)?.has(row._id)) continue;
        linksToTheirs.push({ data: data.name, record: row._id, field: link.label ?? readable(link.name), to: { data: link.target, record: row.at } });
      }
    }
  }

  const step = db.prepare(
    "SELECT data, record, field, was, became, person, role, day, at FROM _steps WHERE data = ? AND record = ? ORDER BY _id",
  );
  const hasSteps = tables.some((table) => table.name === "_steps");
  const field = (stem, at) => {
    const found = known.get(stem)?.fields.find((f) => `${stem}.${folded(f.name)}` === at);
    return found?.label ?? readable(at.slice(at.indexOf(".") + 1));
  };
  for (const record of records) {
    if (!hasSteps) break;
    const stem = folded(record.data);
    const history = step.all(stem, record.record).map((row) => {
      if (row.person !== 0 && row.person !== id) {
        record.namesOthers = [...new Set([...(record.namesOthers ?? []), "History"])];
      }
      return {
        field: field(stem, row.field),
        was: open(row.was, row.field),
        became: open(row.became, row.field),
        by: nameOf(row.person) ?? row.role,
        day: row.day,
        at: row.at,
      };
    });
    if (history.length) record.history = history;
  }
  // Steps they took on records of others: that they did it, and when, but nothing of what is in them.
  const stepsTaken = hasSteps
    ? db
        .prepare("SELECT data, record, field, day, at FROM _steps WHERE person = ? ORDER BY _id")
        .all(id)
        .filter((row) => !theirs.get(row.data)?.has(row.record))
        .map((row) => ({
          data: known.get(row.data)?.name ?? row.data,
          record: row.record,
          field: field(row.data, row.field),
          day: row.day,
          at: row.at,
        }))
    : [];
  const waiting = (table) =>
    db.prepare(`SELECT expires FROM ${table} WHERE name = ? AND expires > ?`).all(name, Date.now())
      .map((row) => new Date(row.expires).toISOString());
  const account = {
    name: user.name,
    role: user.role,
    roleEnds: user.ends ? new Date(user.ends).toISOString() : null,
    roleAfter: user.after,
    hasPassword: Boolean(user.password),
    signsInElsewhere: Boolean(db.prepare("SELECT 1 FROM _openid WHERE person = ?").get(id)),
    hasBeenIn: Boolean(user.used),
    signedInUntil: waiting("_sessions"),
    setupLinksUntil: waiting("_codes"),
  };
  const permissions = db.prepare("SELECT at, name, what, role, was, by, ends, purpose FROM _given WHERE person = ? OR giver = ? ORDER BY at, rowid").all(id, id)
    .map((row) => ({ ...row, at: new Date(row.at).toISOString(), ends: row.ends && new Date(row.ends).toISOString(), by: row.by ?? "whoever runs the app" }));
  const queued = tables.some((table) => table.name === "_outbox") ? db.prepare("SELECT COUNT(*) AS n FROM _outbox").get().n : 0;
  db.exec("COMMIT");
  db.close();

  const now = new Date();
  const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  // Named by the number of the account, so that the name of the file says nothing about whose it is.
  const path = join(dirname(database), `${basename(database, ".db")}.person-${id}-${stamp}.json`);
  const count = (mark) => records.filter((record) => record[mark]).length;
  const report = {
    note: "Everything stored about this account, as of now. Records listed with namesOthers also name other people, and texts can mention them. Read it before you give it to anybody. Records with foundByName have a text that is exactly the name of the account, and can be about somebody else with that name. Records with foundThrough are there because the person may see them through what they point to, and can be about somebody else, as when a leader sees what others wrote. linksToTheirs lists records that point to one of these without being in the file: look at them in the app, because they can be about the person too. What is in a record with notSeenInTheApp is kept from them in the app, so somebody else may have written it in confidence: decide what of it they may have. Texts that others wrote can say things about others too, without a mark. signsInElsewhere means that the account is tied to one at another service, by a mark that cannot be read back. permissions is what they were given, gave to others and opened, in the last 90 days, and names others too. Messages that wait to be sent to other systems are not looked in. Copies of the database are not looked in.",
    written: now.toISOString(),
    account,
    permissions,
    records,
    linksToTheirs,
    stepsTaken,
  };
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  console.log(`Written to ${path}`);
  console.log("It holds protected values in clear. Delete it when it is handed over.");
  if (count("namesOthers")) console.log(`${count("namesOthers")} of the records name others. Read it before you hand it over.`);
  if (count("foundByName")) console.log(`${count("foundByName")} of the records only have the name in a text, and can be about somebody else.`);
  if (count("foundThrough")) console.log(`${count("foundThrough")} of the records are there because they may see them, and can be about somebody else.`);
  if (linksToTheirs.length) console.log(`${linksToTheirs.length} records point to these, and are only listed. They can be about the person too.`);
  if (count("notSeenInTheApp")) console.log(`${count("notSeenInTheApp")} of the records are kept from them in the app. Decide what of these they may have.`);
  if (queued) console.log(`${queued} messages wait to be sent to other systems, and were not looked in.`);
}

const [, , database, person] = process.argv;
try {
  write(database, person, JSON.parse(readFileSync(0, "utf8")));
} catch (error) {
  console.error(error instanceof AccountError ? error.message : `The database cannot be used: ${error.message}`);
  process.exitCode = 1;
}
