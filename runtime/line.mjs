// A limited number of places, and a line for the rest. Only the turn of a record is stored, in the column `_turn`,
// where 0 is not in the line. Who has a place and who waits is counted each time it is read, so nobody has to be
// moved up, and two who come at the same time cannot get the same place.
import { leadsTo, maySeeAlong } from "./owners.mjs";

const quoted = (name) => `"${name}"`;

// What the records can be read with, besides their own fields.
export const MADE = [
  { name: "placed", type: "Bool" },
  { name: "waiting", type: "Int" },
];

// Every record with how many stand before it, worked out for all of them at once. Read instead of the table when a
// line is long: counting for each record takes 5,000 times 5,000 looks. The name has a space, so no field can have it.
const BEFORE = quoted("stand before");
export function ranked(data) {
  const each = data.places.each.map(quoted).join(", ");
  const over = `(${each && `PARTITION BY ${each} `}ORDER BY _turn)`;
  return `(SELECT *, SUM(_turn > 0) OVER ${over} - (_turn > 0) AS ${BEFORE} FROM main.${data.table})`;
}

// How long the longest line is. Below this, counting for each record is as fast or faster.
export const LONG = 200;
export function longest(statement, data) {
  // The last turn is never less than how many there are, and costs nothing to look at.
  if (statement(last(data)).get().turn <= LONG) return 0;
  const each = data.places.each.map(quoted).join(", ");
  return statement(`SELECT COALESCE(MAX(n), 0) AS n FROM (SELECT COUNT(*) AS n FROM ${data.table} WHERE _turn > 0${each && ` GROUP BY ${each}`})`).get().n;
}

// SQL for both, about the record `r`. `all` is when `r` is from `ranked`.
export function counted(data, find, all = false) {
  const { limit, each, open } = data.places;
  const same = each.map((name) => ` AND o.${quoted(name)} = r.${quoted(name)}`).join("");
  const before = all ? `r.${BEFORE}` : `(SELECT COUNT(*) FROM main.${data.table} AS o WHERE o._turn > 0 AND o._turn < r._turn${same})`;
  const room = Array.isArray(limit) ? `COALESCE(${leadsTo(data, limit, "r", find)}, 0)` : limit;
  const known = Array.isArray(limit) ? maySeeAlong(data, limit, find) : "";
  return [
    { ...MADE[0], open, known, sql: `(r._turn > 0 AND ${before} < ${room})` },
    { ...MADE[1], open, known, sql: `(CASE WHEN r._turn > 0 THEN MAX(0, ${before} - MAX(0, ${room}) + 1) ELSE 0 END)` },
  ];
}

const inLine = (data, item) => !data.places.test || Boolean(data.places.test(item));
const last = (data) => `SELECT COALESCE(MAX(_turn), 0) + 1 AS turn FROM ${data.table}`;

// The turn of a new record.
export const firstTurn = (statement, data, item) => (inLine(data, item) ? statement(last(data)).get().turn : 0);

// The new turn when a record has changed, or null when it keeps the one it has. Whoever leaves and comes back, or
// moves to another line, is last there.
export function nextTurn(statement, data, before, after) {
  if (!inLine(data, after)) return inLine(data, before) ? 0 : null;
  const stays = inLine(data, before) && data.places.each.every((name) => before[name] === after[name]);
  return stays ? null : statement(last(data)).get().turn;
}

// Records from before there was a line stand in it in the order they were made.
export function lineUp(db, data, record) {
  db.exec(`CREATE INDEX IF NOT EXISTS ${quoted(`turn_${data.name}`)} ON ${data.table} (_turn)`);
  const { each } = data.places;
  const line = quoted(`line_${data.name}.${each.join(".")}`);
  if (each.length) db.exec(`CREATE INDEX IF NOT EXISTS ${line} ON ${data.table} (${each.map(quoted).join(", ")}, _turn)`);
  const fields = data.fields.filter((field) => data.places.fields.includes(field.name));
  const wanted = fields.map((field) => `, ${quoted(field.name)} AS ${quoted(field.name)}`).join("");
  const turn = db.prepare(`UPDATE ${data.table} SET _turn = ? WHERE _id = ?`);
  let next = db.prepare(last(data)).get().turn;
  for (const row of db.prepare(`SELECT _id, _turn AS _turn${wanted} FROM ${data.open} ORDER BY _id`).all()) {
    const stands = inLine(data, record(fields, row));
    if (stands && !row._turn) turn.run(next++, row._id);
    if (!stands && row._turn) turn.run(0, row._id);
  }
}
