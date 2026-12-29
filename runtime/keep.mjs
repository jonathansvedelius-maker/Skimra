// What is kept no longer than the app says, and what the app no longer has. `keep` in the data removes records
// when their time is over, also while nobody uses the app. The removal itself is the one that a button's `remove`
// does, so that all that goes with a record goes here too.

const quoted = (name) => `"${name}"`;
// How many records are looked at, and how many are removed, before others get their turn.
const SCAN = 500;
const BATCH = 200;
const pause = () => new Promise((done) => setImmediate(done));

// The data and fields that point to records of this data.
const linksTo = (all, data) =>
  all.flatMap((other) => other.fields.filter((f) => f.target?.data === data.name).map((field) => [other, field]));

// Whether a chain of links between records that are removed in time can lead back to where it began.
function circular(kept) {
  return kept.some((start) => {
    const seen = new Set();
    const reaches = (from) =>
      from.fields.some((field) => {
        const next = kept.find((data) => data.name === field.target?.data);
        if (!next || seen.has(next)) return next === start;
        return next === start || (seen.add(next), reaches(next));
      });
    return reaches(start);
  });
}

// `at` runs work on the database it is about, and returns null when the app has changed meanwhile. `before`
// gives the date that many days ago. Returns how many records were removed, or null when it was interrupted.
export async function sweep({ data: all, at, statement, transaction, discard, before }) {
  const kept = all.filter((data) => data.keep);
  // The date that the time is counted from, and where it is read.
  const from = (data) =>
    data.keep.after ? [data.open, quoted(data.keep.after)] : [data.table, "_made"];
  const over = (data, day) => day !== "" && day < before(data.keep.days);
  const due = (data, id) => {
    const [view, column] = from(data);
    const row = statement(`SELECT ${column} AS day FROM ${view} WHERE _id = ?`).get(id);
    return Boolean(row) && over(data, row.day);
  };
  // A record that others link to waits until they are gone. `rest` are those that go at the same time.
  const linked = (data, id, rest) =>
    linksTo(all, data).some(([other, field]) =>
      statement(`SELECT _id FROM ${other.table} WHERE ${quoted(field.name)} = ?`)
        .all(id)
        .some((row) => !rest?.get(other)?.has(row._id)),
    );

  const pending = new Map();
  for (const data of kept) {
    const found = new Set();
    for (let last = 0; last !== null; ) {
      const rows = at(() => {
        const [view, column] = from(data);
        return statement(`SELECT _id, ${column} AS day FROM ${view} WHERE _id > ? ORDER BY _id LIMIT ${SCAN}`).all(last);
      });
      if (rows === null) return null;
      for (const row of rows) if (over(data, row.day)) found.add(row._id);
      last = rows.length === SCAN ? rows.at(-1)._id : null;
      await pause();
    }
    if (found.size) pending.set(data, found);
  }

  let removed = 0;
  // Those that nothing points to go first, and then what only they pointed to.
  for (let more = true; more; ) {
    more = false;
    for (const [data, ids] of pending) {
      const all = [...ids];
      for (let start = 0; start < all.length; start += BATCH) {
        const gone = at(() =>
          transaction(() => {
            // Looked at again here, because a button can have changed it since.
            const free = all.slice(start, start + BATCH).filter((id) => due(data, id) && !linked(data, id));
            discard([[data, free]]);
            return free;
          }),
        );
        if (gone === null) return null;
        for (const id of gone) ids.delete(id);
        removed += gone.length;
        more ||= gone.length > 0;
        await pause();
      }
    }
  }

  // Records that only point to each other can go together, as with a button.
  if (circular(kept)) {
    const together = at(() =>
      transaction(() => {
        const rest = new Map(
          [...pending].map(([data, ids]) => [data, new Set([...ids].filter((id) => due(data, id)))]),
        );
        for (let changed = true; changed; ) {
          changed = false;
          for (const [data, ids] of rest) {
            for (const id of ids) if (linked(data, id, rest)) changed = ids.delete(id);
          }
        }
        discard([...rest].map(([data, ids]) => [data, [...ids]]));
        return [...rest.values()].reduce((sum, ids) => sum + ids.size, 0);
      }),
    );
    if (together === null) return null;
    removed += together;
  }
  return removed;
}

// SQLite ignores case only for the letters a to z.
const folded = (name) => name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

// Tables of data, and columns of fields, that the app no longer has. Columns that begin with `_` are Skimra's
// own, and `_was_` holds what a field was before, so it goes with the field.
export function removedFromApp(db, next) {
  const wanted = new Map(next.data.map((data) => [folded(`data_${data.name}`), data]));
  const tables = db.prepare("SELECT name FROM main.sqlite_master WHERE type = 'table'").all();
  return tables.flatMap(({ name: table }) => {
    if (!folded(table).startsWith("data_")) return [];
    const stem = folded(table.slice(5));
    const data = wanted.get(folded(table));
    if (!data) return [{ table, stem, columns: null }];
    const fields = new Set(data.fields.map((field) => folded(field.name)));
    const columns = db
      .prepare(`PRAGMA main.table_info(${quoted(table)})`)
      .all()
      .map((column) => column.name)
      .filter((column) => {
        const name = folded(column).replace(/^_was_/, "");
        return !name.startsWith("_") && !fields.has(name);
      });
    return columns.length ? [{ table, stem, columns }] : [];
  });
}

// Deletes them, with their history, files and receipts. Returns what was deleted, for whoever runs the app.
export function deleteRemoved(db, next) {
  const found = removedFromApp(db, next);
  if (!found.length) return [];
  // A view can read a column that goes. They are made again afterwards.
  const views = db.prepare("SELECT name FROM temp.sqlite_master WHERE type = 'view'").all();
  for (const view of views) db.exec(`DROP VIEW temp.${quoted(view.name)}`);
  return found.flatMap(({ table, stem, columns }) => {
    if (!columns) {
      db.exec(`DROP TABLE main.${quoted(table)}`);
      db.prepare("DELETE FROM _steps WHERE data = ?").run(stem);
      db.prepare("DELETE FROM _receipts WHERE data = ?").run(stem);
      db.prepare("DELETE FROM _files WHERE substr(field, 1, length(?)) = ?").run(`${stem}.`, `${stem}.`);
      return [table.slice(5)];
    }
    // A column in an index cannot be dropped. The indexes that are still wanted are made again.
    for (const index of db.prepare(`PRAGMA main.index_list(${quoted(table)})`).all()) {
      db.exec(`DROP INDEX main.${quoted(index.name)}`);
    }
    return columns.map((column) => {
      db.exec(`ALTER TABLE main.${quoted(table)} DROP COLUMN ${quoted(column)}`);
      db.prepare("DELETE FROM _steps WHERE data = ? AND field = ?").run(stem, `${stem}.${folded(column)}`);
      db.prepare("DELETE FROM _files WHERE field = ?").run(`${stem}.${folded(column)}`);
      return `${table.slice(5)}.${column}`;
    });
  });
}
