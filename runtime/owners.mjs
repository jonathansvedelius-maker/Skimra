// Whose record it is. The compiler has already stopped code that shows or changes somebody else's record, and
// this is the second lock, which does not trust that. There are two ways through it:
// - What is read comes from a view made by `ownView`, where what the person may not see is empty.
// - What is changed or removed passes `mayChange` first, and the history of a record passes `maySee`.
// `current` is what the server is working with: the person, and `whole` for a rule or a trial that looks at everything.

const quoted = (name) => `"${name}"`;

// SQL for what a path like ["team", "leader"] leads to from the record `at`.
export function leadsTo(data, [name, ...rest], at, find) {
  const column = `${at}.${quoted(name)}`;
  const field = data.fieldByName.get(name);
  if (!rest.length) return field.sealed ? `open_value(${column}, '${field.at}')` : column;
  const next = find(field.target.data);
  const inner = `${at}_`;
  return `(SELECT ${leadsTo(next, rest, inner, find)} FROM main.${next.table} AS ${inner} WHERE ${inner}._id = ${column})`;
}

const people = (data, audience, find) => audience.people.map((path) => leadsTo(data, path, "r", find));

// Whether the person may see everything that a path like ["course", "seats"] reads in other records, as SQL.
export function maySeeAlong(data, path, find) {
  const tests = [];
  let at = data;
  for (const [index, name] of path.entries()) {
    const field = at.fieldByName.get(name);
    if (index && at.seen && !field.open) {
      const way = path.slice(0, index);
      const to = (more) => leadsTo(data, [...way, ...more], "r", find);
      tests.push(`sees(${[`'${at.name}'`, to([]), ...at.seen.people.map(to)].join(", ")})`);
    }
    if (field.target) at = find(field.target.data);
  }
  return tests.join(" AND ");
}

// `values` is the SQL that opens each field. A field that is public is there for everybody. When nothing is, the
// record is not there at all. `made` is what is worked out for each record, with SQL of its own. `from` is what the
// records are read from, when it is not the table itself.
export function ownView(data, values, made, find, from = `main.${data.table}`) {
  const all = !data.seen;
  const sees = all ? "1" : `sees(${[`'${data.name}'`, "r._id", ...people(data, data.seen, find)].join(", ")})`;
  const some = all || data.fields.some((field) => field.open);
  const columns = data.fields.map((field, index) => {
    const nothing = field.type === "Choices" ? "'[]'" : ["Text", "Date", "Time", "Image", "File"].includes(field.type) ? "''" : "0";
    const shown = all || field.open || !some ? values[index] : `CASE WHEN ${sees} THEN ${values[index]} ELSE ${nothing} END`;
    return `${shown} AS ${quoted(field.name)}`;
  });
  for (const { name, open, sql, known } of made) {
    const tests = [open || !some || all ? "" : sees, known].filter(Boolean).join(" AND ");
    columns.push(`${tests ? `CASE WHEN ${tests} THEN ${sql} ELSE 0 END` : sql} AS ${quoted(name)}`);
  }
  return `SELECT r._id AS _id, ${columns.join(", ")} FROM ${from} AS r${some ? "" : ` WHERE ${sees}`}`;
}

const named = (audience, { user }) => Boolean(user) && audience.roles.includes(user.role);
// A record that belongs to nobody has 0, which is no one's number.
const among = (ids, { user }) => user?.id > 0 && ids.includes(user.id);

// Whether everything is open to this person, so that the view is not needed.
export const seesAll = (data, current) => !data.seen || current.whole || named(data.seen, current);

// Called by SQLite for each record in the view. What a button was allowed at first it may keep, or a button that
// gives a record away would find it empty before it is done.
export function sees(data, id, ids, current) {
  if (current.granted) {
    const key = `see ${data.name} ${id}`;
    if (current.granted.has(key)) return true;
    if (!named(data.seen, current) && !among(ids, current)) return false;
    current.granted.add(key);
    return true;
  }
  if (named(data.seen, current)) return true;
  current.personal = true;
  current.sawPersonal = true;
  return among(ids, current);
}

const may = (what, audience) => (data, id, current, statement, find) => {
  // Whoever has a receipt is nobody else at the same time, and has one record.
  if (current.held) return current.held.data === data && current.held.id === id;
  const who = data[audience];
  if (!who || current.whole || named(who, current)) return true;
  current.personal = true;
  const key = `${what} ${data.name} ${id}`;
  if (current.granted?.has(key)) return true;
  if (!who.people.length) return false;
  const columns = people(data, who, find).map((sql, index) => `${sql} AS p${index}`);
  const row = statement(`SELECT ${columns.join(", ")} FROM main.${data.table} AS r WHERE r._id = ?`).get(id);
  if (!row || !among(Object.values(row), current)) return false;
  current.granted?.add(key);
  return true;
};
export const maySee = may("see", "seen");
export const mayChange = may("change", "changed");
