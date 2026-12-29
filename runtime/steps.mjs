// The steps that a Choice may take, and the history of those it has taken. The history is written where records
// are stored, so no button can forget it, and nothing in an app can change it.

const quoted = (name) => `"${name}"`;
// The latest are the ones people ask about, and a page has to stay small.
const LATEST = 50;

// Every database has it, so that a record can always be removed together with its history.
export const TABLES = `
  CREATE TABLE IF NOT EXISTS _steps (
    _id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL, record INTEGER NOT NULL, field TEXT NOT NULL,
    was, became, person INTEGER NOT NULL, role TEXT NOT NULL, day TEXT NOT NULL, at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS _steps_record ON _steps (data, record);`;

// Whether the value may change like this. A value from before there were steps leads nowhere.
export const leads = (field, from, to) => from === to || Boolean(field.steps.get(from)?.includes(to));
// What a person can choose: to leave it as it is, or a step.
export const choices = (field, from) => [from, ...(field.steps.get(from) ?? [])];

// Protected in the history when the field itself is. Returns how many were sealed or opened.
export function reseal(db, field) {
  const [call, those] = field.sealed ? ["seal_value", "!="] : ["open_value", "="];
  const change = (name) =>
    db
      .prepare(`UPDATE _steps SET ${name} = ${call}(${name}, ?) WHERE field = ? AND typeof(${name}) ${those} 'blob'`)
      .run(field.at, field.at).changes;
  return change("was") + change("became");
}

// How many records have a value that no step leads from or to, for example from an older version of the app.
export function stray(db, data, field) {
  const known = new Set([...field.steps].flatMap(([from, to]) => [from, ...to]));
  const slots = [...known].map(() => "?").join(", ");
  return db.prepare(`SELECT COUNT(*) AS n FROM ${data.open} WHERE ${quoted(field.name)} NOT IN (${slots})`).get(...known).n;
}

// Someone with a code has no account, and then only the role is known.
export function write(statement, { data, field, id, was, became, user, day, at }) {
  statement("INSERT INTO _steps (data, record, field, was, became, person, role, day, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    data.stem, id, field.at, was, became, user?.id ?? 0, user?.id ? "" : (user?.role ?? ""), day, at,
  );
}

// The oldest first, and whether there are more than those.
export function read(statement, data, field, id) {
  const found = statement(
    `SELECT open_value(was, field) AS was, open_value(became, field) AS became, person, role, day, at
     FROM _steps WHERE data = ? AND record = ? AND field = ? ORDER BY _id DESC LIMIT ${LATEST + 1}`,
  ).all(data.stem, id, field.at);
  return { steps: found.slice(0, LATEST).reverse(), more: found.length > LATEST };
}

export const forget = (statement, data, id) => statement("DELETE FROM _steps WHERE data = ? AND record = ?").run(data.stem, id);
