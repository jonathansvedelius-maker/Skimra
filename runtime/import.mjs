// Importing CSV tables into Skimra: skimra import <app.skim> <Data> <table.csv> [--try] [--map names.json] [--space <id>]
// Runs inside server.mjs (without opening a port) so validation, rules, encryption, owners, places and steps
// use the exact same code as the server.
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { alone, copy, folderFor } from "./backup.mjs";
import { isFile } from "./files.mjs";
import { keyFileOf } from "./secret.mjs";
import { folderOf, ID } from "./spaces.mjs";

export const MAX_BYTES = 100 * 1024 * 1024;
export const MAX_ROWS = 200_000;
export const MAX_COLUMNS = 200;
const MAX_MAP_BYTES = 1024 * 1024;
const MAX_ERRORS = 20;

export class ImportError extends Error {}

// Headers are schema names, never row data, and are still cleaned so they cannot steer the terminal.
const safeHeader = (text) => String(text ?? "").replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ").slice(0, 80);

// Decodes UTF-8 (with or without BOM) and refuses other encodings clearly without showing any bytes from the file.
export function decodeUtf8(bytes) {
  if (bytes.length >= 4) {
    const [b0, b1, b2, b3] = bytes;
    if ((b0 === 0xff && b1 === 0xfe && b2 === 0x00 && b3 === 0x00) || (b0 === 0x00 && b1 === 0x00 && b2 === 0xfe && b3 === 0xff)) {
      throw new ImportError("The file is UTF-32, not UTF-8. Save it as CSV UTF-8 and try again.");
    }
  }
  if (bytes.length >= 2) {
    const [b0, b1] = bytes;
    if ((b0 === 0xff && b1 === 0xfe) || (b0 === 0xfe && b1 === 0xff)) {
      throw new ImportError("The file is UTF-16, not UTF-8. Save it as CSV UTF-8 and try again.");
    }
  }
  const view = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  let nulls = 0;
  for (let i = 0; i < view.length; i++) if (view[i] === 0) nulls += 1;
  if (nulls > 0) {
    if (nulls >= 2 && (view.length < 4 || nulls * 10 >= view.length)) {
      throw new ImportError("The file looks like UTF-16, not UTF-8. Save it as CSV UTF-8 and try again.");
    }
    throw new ImportError("The file is not plain UTF-8 text.");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(view);
  } catch {
    throw new ImportError("The file is not UTF-8 (it may be Windows-1252 or Latin-1). Save it as CSV UTF-8 and try again.");
  }
}

// Detects comma or semicolon on the header row, ignoring delimiters inside quotes.
export function detectDelimiter(text) {
  let commas = 0;
  let semicolons = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (quoted) {
      if (ch === 34) {
        if (text.charCodeAt(i + 1) === 34) i += 1;
        else quoted = false;
      }
      continue;
    }
    if (ch === 34) quoted = true;
    else if (ch === 44) commas += 1;
    else if (ch === 59) semicolons += 1;
    else if (ch === 10 || ch === 13) break;
  }
  return semicolons > commas ? ";" : ",";
}

// Single-pass RFC 4180 CSV parser supporting comma or semicolon, quotes, escaped quotes, and embedded line breaks.
export function parseCsv(text, { maxRows = MAX_ROWS, maxColumns = MAX_COLUMNS } = {}) {
  if (!text.length) throw new ImportError("The CSV file is empty.");
  const delimiter = detectDelimiter(text);
  const sep = delimiter.charCodeAt(0);
  const len = text.length;
  let pos = 0;

  function readRow(rowNum) {
    const cells = [];
    while (true) {
      if (cells.length >= maxColumns) throw new ImportError(`Too many columns (at most ${maxColumns}).`);
      const col = cells.length + 1;
      let value = "";
      if (pos < len && text.charCodeAt(pos) === 34) {
        pos += 1;
        let closed = false;
        let start = pos;
        while (pos < len) {
          const ch = text.charCodeAt(pos);
          if (ch === 34) {
            value += text.slice(start, pos);
            if (text.charCodeAt(pos + 1) === 34) {
              value += '"';
              pos += 2;
              start = pos;
            } else {
              pos += 1;
              closed = true;
              break;
            }
          } else if (ch === 13) {
            value += text.slice(start, pos) + "\n";
            pos += text.charCodeAt(pos + 1) === 10 ? 2 : 1;
            start = pos;
          } else {
            pos += 1;
          }
        }
        if (!closed) throw new ImportError(`Row ${rowNum}: unclosed quote in CSV.`);
        if (pos < len) {
          const next = text.charCodeAt(pos);
          if (next !== sep && next !== 10 && next !== 13) {
            throw new ImportError(`Row ${rowNum}, column ${col}: unexpected text after closing quote.`);
          }
        }
      } else {
        const start = pos;
        while (pos < len) {
          const ch = text.charCodeAt(pos);
          if (ch === sep || ch === 10 || ch === 13) break;
          if (ch === 34) throw new ImportError(`Row ${rowNum}, column ${col}: unexpected quote in unquoted cell.`);
          pos += 1;
        }
        value = text.slice(start, pos);
      }
      cells.push(value);
      if (pos >= len) break;
      const ch = text.charCodeAt(pos);
      if (ch === sep) {
        pos += 1;
        continue;
      }
      if (ch === 13) {
        pos += text.charCodeAt(pos + 1) === 10 ? 2 : 1;
      } else if (ch === 10) {
        pos += 1;
      }
      break;
    }
    return cells;
  }

  const headers = readRow(1);
  if (!headers.length || (headers.length === 1 && headers[0].trim() === "")) {
    throw new ImportError("The CSV file has no columns.");
  }
  const rows = [];
  let rowNum = 2;
  while (pos < len) {
    const row = readRow(rowNum);
    // Ignore a trailing empty line at the very end of the file.
    if (pos >= len && row.length === 1 && row[0] === "" && headers.length > 1) break;
    if (row.length !== headers.length) {
      throw new ImportError(`Row ${rowNum}: expected ${headers.length} columns, found ${row.length}.`);
    }
    if (rows.length >= maxRows) {
      throw new ImportError(`Too many rows (at most ${maxRows.toLocaleString("en-US")}).`);
    }
    rows.push(row);
    rowNum += 1;
  }
  return { delimiter, headers, rows };
}

export function parseBool(raw) {
  const text = String(raw ?? "").replaceAll("\0", "").normalize("NFC").trim().toLowerCase();
  if (text === "true" || text === "yes" || text === "ja") return true;
  if (text === "false" || text === "no" || text === "nej") return false;
  return undefined;
}

// Choices as an export writes them, "Mon, Tue", or with semicolons. A choice can hold a comma itself, so the
// longest that fits is read first. Returns undefined when the text is something else.
export function parseChoices(raw, choices) {
  const text = String(raw ?? "").replaceAll("\0", "").normalize("NFC").trim();
  if (!text) return [];
  const known = choices.map((choice) => [choice.normalize("NFC"), choice]).sort(([a], [b]) => b.length - a.length);
  const failed = new Set();
  const from = (start) => {
    if (failed.has(start)) return undefined;
    for (const [name, choice] of known) {
      if (!text.startsWith(name, start)) continue;
      const end = start + name.length;
      if (end === text.length) return [choice];
      const [gap] = /^\s*[,;]\s*/.exec(text.slice(end)) ?? [];
      const rest = gap && from(end + gap.length);
      if (rest) return [choice, ...rest];
    }
    failed.add(start);
    return undefined;
  };
  return from(0);
}

function loadMap(mapPath) {
  let info;
  try {
    info = statSync(mapPath);
  } catch (error) {
    throw new ImportError(`Cannot read map file ${mapPath}: ${error.message}`);
  }
  if (!info.isFile()) throw new ImportError(`Map path is not a file: ${mapPath}`);
  if (info.size > MAX_MAP_BYTES) throw new ImportError("The map file is too large.");
  const raw = decodeUtf8(readFileSync(mapPath));
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ImportError(`The map file ${mapPath} is not valid JSON.`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ImportError("The map file must be a JSON object mapping CSV columns to field names.");
  }
  const map = new Map();
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== "string" || !value.trim()) {
      throw new ImportError(`In map file: "${safeHeader(key)}" must map to a field name.`);
    }
    map.set(key.normalize("NFC").trim().toLowerCase(), value.normalize("NFC").trim());
  }
  return map;
}

const needsMe = (field) => Boolean(field.fill && /\brt\.(me|self)\(\)/.test(field.fill.toString()));

export function matchColumns(headers, data, nameMap = null) {
  const byKey = new Map();
  const addKey = (key, field) => {
    const list = byKey.get(key) ?? [];
    if (!list.includes(field)) list.push(field);
    byKey.set(key, list);
  };
  for (const field of data.fields) {
    addKey(field.name.normalize("NFC").trim().toLowerCase(), field);
    addKey(field.name.replaceAll("_", " ").normalize("NFC").trim().toLowerCase(), field);
    if (field.label) addKey(field.label.normalize("NFC").trim().toLowerCase(), field);
  }

  if (nameMap) {
    for (const target of nameMap.values()) {
      const hits = byKey.get(target.toLowerCase());
      if (!hits || !hits.length) throw new ImportError(`In map file: unknown field "${safeHeader(target)}".`);
      if (hits.length > 1) throw new ImportError(`In map file: "${safeHeader(target)}" matches more than one field.`);
    }
  }

  const matched = [];
  const seen = new Set();
  for (let colIndex = 0; colIndex < headers.length; colIndex++) {
    const header = headers[colIndex].normalize("NFC").trim();
    if (!header) throw new ImportError(`Column ${colIndex + 1} has no header.`);
    const key = header.toLowerCase();
    const mapped = nameMap?.get(key);
    const hits = mapped !== undefined ? byKey.get(mapped.toLowerCase()) : byKey.get(key);
    if (!hits || !hits.length) {
      // Without a header row this is somebody's data, so it is not repeated.
      const names = data.fields.filter((field) => !isFile(field)).map((field) => field.name);
      throw new ImportError(`Column ${colIndex + 1} has a name that is no field. The first row must name the fields: ${names.join(", ")}. Use --map for other names.`);
    }
    if (hits.length > 1) {
      throw new ImportError(`Column "${safeHeader(header)}" (column ${colIndex + 1}) matches more than one field. Use --map to choose.`);
    }
    const [field] = hits;
    if (isFile(field)) {
      throw new ImportError(`Column "${safeHeader(header)}" (column ${colIndex + 1}) is a file, which a table cannot hold.`);
    }
    if (seen.has(field.name)) {
      throw new ImportError(`Column "${safeHeader(header)}" (column ${colIndex + 1}) maps to "${field.name}", which is already given.`);
    }
    seen.add(field.name);
    matched.push({ colIndex, header: safeHeader(header), field });
  }

  const missing = [];
  for (const field of data.fields) {
    if (seen.has(field.name)) continue;
    if (needsMe(field) && !field.optional) {
      throw new ImportError(`Missing column for "${field.name}" (it defaults to me, which is not set during import).`);
    }
    if (field.default === undefined && !field.optional) {
      throw new ImportError(`Missing required column for "${field.name}".`);
    }
    missing.push(field);
  }
  return { matched, missing };
}

function readCsvFile(csvPath, limits) {
  let info;
  try {
    info = statSync(csvPath);
  } catch (error) {
    throw new ImportError(`Cannot read ${csvPath}: ${error.message}`);
  }
  if (!info.isFile()) throw new ImportError(`Not a file: ${csvPath}`);
  if (info.size > limits.maxBytes) {
    throw new ImportError(`The CSV file is too large (at most ${Math.round(limits.maxBytes / (1024 * 1024))} MB).`);
  }
  const text = decodeUtf8(readFileSync(csvPath));
  return parseCsv(text, limits);
}

function readStdinLine() {
  return new Promise((resolve, reject) => {
    const rl = createInterface({ input: process.stdin });
    let got = false;
    rl.on("line", (line) => {
      if (got) return;
      got = true;
      rl.close();
      resolve(line);
    });
    rl.on("close", () => {
      if (!got) reject(new ImportError("No compiled app was given."));
    });
    rl.on("error", reject);
  });
}

const formatDuration = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`);

function checkDatabase(databasePath, spaceId, { dry, rowCount, dataName }) {
  const exists = existsSync(databasePath);
  if (!exists) {
    if (spaceId) throw new ImportError("The app has no database yet, so there is no space to import into.");
    if (!dry) {
      console.log(`Importing ${rowCount} ${rowCount === 1 ? "row" : "rows"} into ${dataName} (${basename(databasePath)}).`);
    }
    return { existed: false, backupPath: null };
  }
  const checkDb = new DatabaseSync(databasePath, { timeout: 500 });
  let backupPath = null;
  try {
    try {
      alone(checkDb);
    } catch (error) {
      throw new ImportError(error.message);
    }
    if (spaceId) {
      if (!ID.test(spaceId)) throw new ImportError("There is no such space.");
      const hasSpaces = Boolean(checkDb.prepare("SELECT 1 FROM sqlite_master WHERE name = '_spaces'").get());
      const listed = hasSpaces && Boolean(checkDb.prepare("SELECT 1 FROM _spaces WHERE id = ?").get(spaceId));
      const spacePath = join(folderOf(databasePath), `${spaceId}.db`);
      if (!listed || !existsSync(spacePath)) throw new ImportError("There is no such space.");
      const spaceCheck = new DatabaseSync(spacePath, { timeout: 500 });
      try {
        alone(spaceCheck);
      } catch (error) {
        throw new ImportError(error.message);
      } finally {
        spaceCheck.close();
      }
    }
    if (!dry) {
      const target = spaceId ? `space ${spaceId} in ${basename(databasePath)}` : basename(databasePath);
      console.log(`Importing ${rowCount} ${rowCount === 1 ? "row" : "rows"} into ${dataName} (${target}).`);
      try {
        const missed = [];
        backupPath = copy(checkDb, databasePath, folderFor(databasePath), "-before-import", missed);
        if (missed.includes(spaceId)) throw new Error(`the space ${spaceId} is not in the copy`);
      } catch (error) {
        throw new ImportError(`Could not back up database: ${error.message}`);
      }
      console.log(`Backup saved to ${backupPath}`);
    }
  } finally {
    checkDb.close();
  }
  return { existed: true, backupPath };
}

function removeFreshFiles(databasePath, hadKey) {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      rmSync(`${databasePath}${suffix}`, { force: true });
    } catch {}
  }
  if (!hadKey) {
    try {
      rmSync(keyFileOf(databasePath), { force: true });
    } catch {}
  }
}

export async function runImport(engine, databasePath, options) {
  const started = performance.now();
  const { data: dataName, csv: csvPath, dry = false, map: mapPath = null, space: spaceId = null } = options;
  const maxBytes = Number.isInteger(options.maxBytes) ? options.maxBytes : MAX_BYTES;
  const maxRows = Number.isInteger(options.maxRows) ? options.maxRows : MAX_ROWS;

  let spaceStore = null;
  let mainTxOpen = false;
  let spaceTxOpen = false;
  let existedBefore = existsSync(databasePath);
  const hadKeyBefore = existsSync(keyFileOf(databasePath));
  let committed = false;

  try {
    const line = await readStdinLine();
    const { code } = JSON.parse(line);
    const app = new Function("rt", code)(engine.rt);
    engine.prepare(app);
    engine.setApp(app);

    const data = engine.findData(app, dataName);
    if (!data) throw new ImportError(`There is no data called ${dataName}.`);
    if (app.space && !spaceId) throw new ImportError("The app has spaces. Name one with --space <id>.");
    if (!app.space && spaceId) throw new ImportError("The app has no space, so --space cannot be used.");
    if (app.space && app.space.data === data.name) {
      throw new ImportError(`Cannot import into ${data.name}, because each space has only one record of it.`);
    }

    const nameMap = mapPath ? loadMap(mapPath) : null;
    const { headers, rows: csvRows } = readCsvFile(csvPath, { maxBytes, maxRows, maxColumns: MAX_COLUMNS });
    const { matched, missing } = matchColumns(headers, data, nameMap);

    if (csvRows.length === 0) {
      console.log(dry ? `Checked 0 rows for ${data.name}. Nothing was written (--try).` : "No rows to import.");
      return;
    }

    const { existed } = checkDatabase(databasePath, spaceId, { dry, rowCount: csvRows.length, dataName: data.name });
    existedBefore = existed;

    if (dry && !existed) {
      engine.initStore(":memory:", { wal: false, ephemeral: true });
    } else if (dry) {
      engine.initStore(databasePath, { wal: false, beginTx: true, dry: true });
      mainTxOpen = true;
    } else {
      engine.initStore(databasePath, { wal: true });
    }

    if (spaceId) {
      const spaces = engine.spaces();
      if (!spaces.exists(spaceId)) throw new ImportError("There is no such space.");
      spaceStore = engine.lock(engine.openDatabase(spaces.path(spaceId), !dry), spaceId);
      engine.use(spaceStore);
      if (!dry) engine.db().exec(`PRAGMA max_page_count = ${engine.MAX_SPACE_PAGES}`);
      engine.db().exec("BEGIN IMMEDIATE");
      spaceTxOpen = true;
    } else if (!mainTxOpen) {
      engine.db().exec("BEGIN IMMEDIATE");
      mainTxOpen = true;
    }

    engine.migrate(app);
    engine.begin(app);
    engine.current().whole = true;

    // Build O(1) lookup tables for links and Person accounts inside the transaction.
    const linkMaps = new Map();
    const personMaps = new Map();
    const selfLinks = [];

    const recordLabel = (targetData, item) => {
      return engine.recordLabel(targetData, item).normalize("NFC").trim();
    };

    for (const { field } of matched) {
      if (field.type === "Record") {
        const targetData = engine.findData(app, field.target.data);
        const query = field.target.query();
        const existing = engine.rows(targetData, query, null);
        const map = new Map();
        for (const row of existing) {
          const label = recordLabel(targetData, row);
          const list = map.get(label) ?? [];
          list.push(row._id);
          map.set(label, list);
        }
        linkMaps.set(field.name, { targetData, query, map });
        if (targetData === data) selfLinks.push({ field, query, map });
      } else if (field.type === "Person") {
        const map = new Map();
        for (const person of engine.people(field)) {
          map.set(person.label.normalize("NFC").trim().toLowerCase(), Number(person.value));
        }
        personMaps.set(field.name, map);
      }
    }

    // Map field name -> CSV header (or field name when defaulted) for rule error messages.
    const headerByField = new Map(matched.map(({ header, field }) => [field.name, header]));
    const ruleColumns = (rule) => {
      const cols = rule.fields.map((name) => headerByField.get(name) ?? name);
      return cols.length === 1 ? `column "${cols[0]}"` : `columns ${cols.map((c) => `"${c}"`).join(", ")}`;
    };

    // Preload unique sets for O(1) duplicate checks without O(N^2) table scans on encrypted or non-ASCII columns.
    const usesFold = (rule) => Boolean(rule.test && rule.test.toString().includes("rt.fold"));
    const uniqueKey = (rule, item) =>
      JSON.stringify(
        rule.unique.map((name) => {
          const value = engine.stored(item[name]);
          return typeof value === "string" ? [[...value].length, engine.lower(value)] : value;
        }),
      );
    const fastUnique = [];
    const pureChecks = [];
    const postRules = [];
    for (const rule of data.rules) {
      if (rule.unique.length) {
        if (usesFold(rule)) postRules.push(rule);
        else fastUnique.push({ rule, seen: new Set() });
      } else if (usesFold(rule)) {
        postRules.push(rule);
      } else {
        pureChecks.push(rule);
      }
    }
    if (fastUnique.length) {
      const existing = engine.rows(data, { where: "", params: [], test: null, columns: null, order: [] }, null);
      for (const row of existing) {
        for (const entry of fastUnique) {
          const { rule, seen } = entry;
          if (rule.test && !rule.test(row)) continue;
          if (rule.optional.some((name) => !row[name])) continue;
          seen.add(uniqueKey(rule, row));
        }
      }
    }

    const day = engine.today();
    const at = engine.now();
    const errors = [];
    let moreErrors = false;
    const addError = (message) => {
      if (errors.length < MAX_ERRORS) errors.push(message);
      else moreErrors = true;
    };

    for (let i = 0; i < csvRows.length; i++) {
      const rowNum = i + 2;
      const csvRow = csvRows[i];
      const item = { _id: 0 };
      let rowOk = true;

      for (const { colIndex, header, field } of matched) {
        const raw = csvRow[colIndex];
        try {
          if (field.type === "Bool") {
            const value = parseBool(raw);
            item[field.name] = engine.parse(field, value);
          } else if (field.type === "Choices") {
            const value = parseChoices(raw, field.choices);
            if (!value) throw new engine.UserError(400, "{name} must be one of: {choices}.", { name: engine.nameOf(field), choices: field.choices.join(", ") }, field.name);
            item[field.name] = engine.parse(field, value);
          } else if (field.type === "Record") {
            const text = raw.replaceAll("\0", "").normalize("NFC").trim();
            if (!text) {
              if (field.optional) item[field.name] = 0;
              else throw new engine.UserError(400, "Fill in {name}.", { name: engine.nameOf(field) }, field.name);
            } else {
              const { targetData, map } = linkMaps.get(field.name);
              const hits = map.get(text);
              if (!hits || hits.length === 0) {
                throw new engine.UserError(400, "No {target} matches {name}.", { target: targetData.name, name: engine.nameOf(field) }, field.name);
              }
              if (hits.length > 1) {
                throw new engine.UserError(400, "More than one {target} matches {name}.", { target: targetData.name, name: engine.nameOf(field) }, field.name);
              }
              item[field.name] = hits[0];
            }
          } else if (field.type === "Person") {
            const text = raw.replaceAll("\0", "").normalize("NFC").trim();
            if (!text) {
              if (field.optional) item[field.name] = 0;
              else throw new engine.UserError(400, "Fill in {name}.", { name: engine.nameOf(field) }, field.name);
            } else {
              const id = personMaps.get(field.name).get(text.toLowerCase());
              if (id === undefined) {
                throw new engine.UserError(400, "There is no user for {name}.", { name: engine.nameOf(field) }, field.name);
              }
              item[field.name] = id;
            }
          } else {
            item[field.name] = engine.parse(field, raw);
          }
        } catch (error) {
          const reason = error instanceof engine.UserError ? error.message : "Invalid value.";
          addError(`Row ${rowNum}, column "${header}": ${reason}`);
          rowOk = false;
        }
      }

      if (!rowOk) {
        if (moreErrors) break;
        continue;
      }

      for (const field of missing) {
        item[field.name] = field.fill ? field.fill() : engine.EMPTY[field.type];
      }

      // Check pure `check` rules before inserting.
      for (const rule of pureChecks) {
        try {
          if (!rule.test(item)) {
            addError(`Row ${rowNum}, ${ruleColumns(rule)}: ${rule.message}`);
            rowOk = false;
          }
        } catch (error) {
          const reason = error instanceof engine.UserError ? error.message : rule.message;
          addError(`Row ${rowNum}, ${ruleColumns(rule)}: ${reason}`);
          rowOk = false;
        }
      }

      // Check fast `unique` rules before inserting.
      const pendingKeys = [];
      for (const entry of fastUnique) {
        const { rule, seen } = entry;
        let holds = true;
        if (rule.test) {
          try {
            holds = Boolean(rule.test(item));
          } catch (error) {
            const reason = error instanceof engine.UserError ? error.message : rule.message;
            addError(`Row ${rowNum}, ${ruleColumns(rule)}: ${reason}`);
            rowOk = false;
            continue;
          }
        }
        if (!holds) continue;
        if (rule.optional.some((name) => !item[name])) continue;
        const key = uniqueKey(rule, item);
        if (seen.has(key)) {
          addError(`Row ${rowNum}, ${ruleColumns(rule)}: ${rule.message}`);
          rowOk = false;
        } else {
          pendingKeys.push([seen, key]);
        }
      }

      if (!rowOk) {
        if (moreErrors) break;
        continue;
      }

      // Insert into DB (only when no errors so far, or when rules need DB state).
      if (errors.length === 0) {
        try {
          // What can be chosen may depend on the rows before this one, for example when places run out.
          for (const { field } of matched) {
            if (field.type !== "Record" || !item[field.name]) continue;
            const query = field.target.query();
            if (!query.where && !query.test) continue;
            engine.current().records.clear();
            if (engine.existsById(engine.findData(app, field.target.data), query, item[field.name])) continue;
            throw new engine.UserError(400, "The chosen {name} cannot be chosen now.", { name: engine.nameOf(field) }, field.name);
          }
          item._id = engine.insert(data, item, true);
          for (const field of data.stepped) {
            if (engine.db() !== engine.main().db && engine.statement("SELECT COUNT(*) AS n FROM _steps").get().n >= engine.MAX_SPACE_STEPS) {
              throw new engine.UserError(400, "It cannot hold more.");
            }
            engine.history.write(engine.statement, {
              data,
              field,
              id: item._id,
              was: engine.kept(field, ""),
              became: engine.kept(field, item[field.name]),
              user: null,
              day,
              at,
            });
          }
          if (selfLinks.length) {
            engine.current().records.clear();
            for (const { query, map } of selfLinks) {
              if (engine.existsById(data, query, item._id)) {
                const label = recordLabel(data, item);
                const list = map.get(label) ?? [];
                list.push(item._id);
                map.set(label, list);
              }
            }
          }
          for (const rule of postRules) {
            const holds = !rule.test || rule.test(item);
            if (!rule.unique.length) {
              if (!holds) {
                addError(`Row ${rowNum}, ${ruleColumns(rule)}: ${rule.message}`);
                rowOk = false;
              }
            } else if (holds && !rule.optional.some((name) => !item[name])) {
              try {
                engine.obey({ ...data, rules: [rule] }, item, data.fields.map((f) => f.name));
              } catch (error) {
                const reason = error instanceof engine.UserError ? error.message : rule.message;
                addError(`Row ${rowNum}, ${ruleColumns(rule)}: ${reason}`);
                rowOk = false;
              }
            }
          }
        } catch (error) {
          const full = error.errcode === 13;
          const reason = full ? "It cannot hold more." : error instanceof engine.UserError ? error.message : "Could not store row.";
          addError(`Row ${rowNum}: ${reason}`);
          rowOk = false;
        }
      }

      if (rowOk) {
        for (const [seen, key] of pendingKeys) seen.add(key);
      } else if (moreErrors) {
        break;
      }
    }

    if (errors.length > 0) {
      for (const message of errors) console.error(message);
      if (moreErrors) console.error("... stopped after too many errors.");
      process.exitCode = 1;
      return;
    }

    const elapsed = formatDuration(performance.now() - started);
    if (dry) {
      console.log(`Checked ${csvRows.length} ${csvRows.length === 1 ? "row" : "rows"} for ${data.name} in ${elapsed}. Nothing was written (--try).`);
      return;
    }

    if (spaceTxOpen) {
      engine.db().exec("COMMIT");
      spaceTxOpen = false;
      engine.forget();
      engine.use(engine.main());
      engine.spaces().changed(spaceId);
    } else if (mainTxOpen) {
      engine.db().exec("COMMIT");
      mainTxOpen = false;
      engine.forget();
    }
    committed = true;
    console.log(`Imported ${csvRows.length} ${csvRows.length === 1 ? "row" : "rows"} into ${data.name} in ${elapsed}.`);
  } catch (error) {
    const known = error instanceof ImportError || error instanceof engine.UserError;
    console.error(known ? error.message : `Import failed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    try {
      if (spaceTxOpen && spaceStore) spaceStore.db.exec("ROLLBACK");
    } catch {}
    try {
      if (spaceStore) spaceStore.db.close();
    } catch {}
    try {
      if (mainTxOpen && engine.main()) engine.main().db.exec("ROLLBACK");
    } catch {}
    try {
      if (engine.main()) engine.main().db.close();
    } catch {}
    if (!dry && !committed && !existedBefore) {
      removeFreshFiles(databasePath, hadKeyBefore);
    }
  }
}
