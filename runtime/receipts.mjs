// Receipts: a code for whoever sent a form without an account, so that they can see, change and cancel it later.
// `receipt may ...` in the data says what the code is good for. Which record it is comes from the code alone,
// never from what else is sent. The code is not stored, only a mark that it is recognised by.
import { makeCode, plain, written } from "./spaces.mjs";

// Longer than the code for a space. There can be hundreds of these in one place, and each is one to guess.
const LENGTH = 12;

// Kept beside the records, so that both are stored or neither, and both are in the same copy.
export const TABLES = `
  CREATE TABLE IF NOT EXISTS _receipts (mark BLOB PRIMARY KEY, data TEXT NOT NULL, record INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS _receipts_of ON _receipts (data, record);
`;

// This does not trust that the compiler has checked the list of fields. What the form did not ask for, and what
// leads to other records or people, is never shown or changed with a receipt.
export const sent = (data) =>
  data.fields.filter((field) => field.default === undefined && field.type !== "Record" && field.type !== "Person");
export const changeable = (data) => sent(data).filter((field) => data.receipt.changes.includes(field.name));

// `mark` makes what is stored from a code, and `statement` asks the database where the records are.
export function openReceipts(mark, statement) {
  return {
    give(space, data, record) {
      const code = makeCode(LENGTH);
      statement("INSERT INTO _receipts VALUES (?, ?, ?)").run(mark(space, code), data.stem, record);
      return written(code);
    },
    find: (space, code) =>
      statement("SELECT data, record FROM _receipts WHERE mark = ?").get(mark(space, plain(code))) ?? null,
    // The record is gone, so nothing is left to open.
    forget: (data, record) => void statement("DELETE FROM _receipts WHERE data = ? AND record = ?").run(data.stem, record),
  };
}
