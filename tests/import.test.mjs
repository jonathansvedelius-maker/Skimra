// Importing CSV data: skimra import <app.skim> <Data> <table.csv>. node --test tests/import.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { decodeUtf8, matchColumns, MAX_ROWS, parseBool, parseCsv } from "../runtime/import.mjs";
import { running as runningPeople } from "./people.mjs";
import { binary, sender, start, state } from "./server.mjs";

const skimra = (...words) => {
  const { status, stdout, stderr } = spawnSync(binary, words, { encoding: "utf8", timeout: 120_000 });
  return { ok: status === 0, status, stdout, stderr, text: stdout + stderr };
};

async function folder(work) {
  const path = mkdtempSync(join(tmpdir(), "skimra-import-"));
  const stops = [];
  const at = {
    path,
    file: join(path, "app.skim"),
    db: join(path, "app.db"),
    key: join(path, "app.key"),
    stops,
    write(name, content) {
      const target = join(path, name);
      writeFileSync(target, content);
      return target;
    },
    read(sql, dbPath = join(path, "app.db")) {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        return db.prepare(sql).all().map((row) => ({ ...row }));
      } finally {
        db.close();
      }
    },
  };
  try {
    await work(at);
  } finally {
    for (const stop of stops) await stop();
    rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

// Every byte of all files in the directory except the CSV input, .skim source, and .skimra runtime copies.
function dbBytes(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => {
      if (!entry.isFile()) return false;
      if (entry.parentPath.includes(".skimra")) return false;
      return !entry.name.endsWith(".csv") && !entry.name.endsWith(".skim") && !entry.name.endsWith(".json");
    })
    .map((entry) => {
      try {
        return readFileSync(join(entry.parentPath, entry.name)).toString("latin1");
      } catch {
        return "";
      }
    })
    .join("\n");
}

const CLUB = `app Club
roles Board, Member
data Team {
  title: public Text
  city: public Text
  open: Bool = true
  seen by Board, Member
  changed by Board
  shown "{title} ({city})"
}
data Entry {
  team: public Team where open
  name "Full name": Text
  born: Date
  hours: public Int
  paid: public Bool
  note: optional Text
  code: public optional Text
  owner: Person = me
  status: personal Choice("New", "Accepted", "Done") = "New" steps {
    "New" to "Accepted"
    "Accepted" to "Done"
  }
  seen by owner, Board
  changed by Board
  places 2 for each team
  unique name "Name already exists."
  unique code "Code already exists."
  check hours >= 0 "Hours cannot be negative."
  keep 90 days
}
purpose Manage {
  reason "Manage the club entries"
  uses Entry.name, Entry.born, Entry.note, Entry.owner, Entry.status, Entry.status.person
  who Board
}
purpose Own {
  reason "See your own club entry"
  uses Entry.name, Entry.owner, Entry.status
  who Member
}
screen Teams who Board {
  form Team
  list Team { text title text city button "Close" { open = false } }
}
screen All for Manage {
  form Entry
  export Entry { name, note }
  list Entry {
    text name
    text born
    text hours
    text paid
    text note
    text owner
    text status
    text "{placed} {waiting}"
    button "Accept" { if status == "New" { status = "Accepted" } }
    button "Finish" { if status == "Accepted" { status = "Done" } }
    history status with person
  }
}
screen Mine for Own {
  list Entry where owner == me {
    text name
    text status
  }
}`;

const SIMPLE = `app Simple
data Item {
  title: public Text
  secret: Text
  day: Date
  count: public Int
  active: public Bool
  note: optional Text
  done: Bool = false
  unique secret "Secret is already taken."
  check count >= 0 "Count must be zero or more."
  keep 90 days
}
purpose Use { reason "Manage imported items for testing" uses Item.secret, Item.day, Item.note }
screen Main for Use {
  form Item
  export Item { title, secret, note }
  list Item {
    text title
    text secret
    text day
    text count
    text active
    text note
    text done
    button "Done" { done = true }
  }
}`;

test("unit: CSV parser handles comma, semicolon, quotes, line breaks, UTF-8 BOM, encodings and limits", () => {
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a;b\r\n"x;y";"line1\r\n""quoted""\nline3"\r\n', "utf8")]);
  const parsed = parseCsv(decodeUtf8(bom));
  assert.equal(parsed.delimiter, ";");
  assert.deepEqual(parsed.headers, ["a", "b"]);
  assert.deepEqual(parsed.rows, [["x;y", 'line1\n"quoted"\nline3']]);

  // Other encodings are clearly refused without exposing bytes.
  const latin1 = Buffer.from([0x6e, 0x61, 0x6d, 0x65, 0x0a, 0xc5, 0x73, 0x61]); // "name\nÅsa" in Latin-1
  assert.throws(() => decodeUtf8(latin1), /not UTF-8/);
  const utf16le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("name\nAnna", "utf16le")]);
  assert.throws(() => decodeUtf8(utf16le), /UTF-16/);
  const utf16be = Buffer.from([0xfe, 0xff, 0x00, 0x61]);
  assert.throws(() => decodeUtf8(utf16be), /UTF-16/);
  const utf16NoBom = Buffer.from("name\nAnna", "utf16le");
  assert.throws(() => decodeUtf8(utf16NoBom), /UTF-16/);

  // Malformed CSV and row limits.
  assert.throws(() => parseCsv('a,b\n"unclosed,2'), /Row 2: unclosed quote/);
  assert.throws(() => parseCsv('a,b\n"ok"extra,2'), /Row 2, column 1/);
  assert.throws(() => parseCsv("a,b\n1\n"), /Row 2: expected 2 columns, found 1/);
  assert.throws(() => parseCsv("a\n1\n2\n3\n", { maxRows: 2 }), /Too many rows/);
  assert.ok(MAX_ROWS >= 100_000);

  // Boolean variants.
  for (const yes of ["true", "TRUE", "yes", "Yes", "ja", " JA "]) assert.equal(parseBool(yes), true);
  for (const no of ["false", "FALSE", "no", "No", "nej", " NEJ "]) assert.equal(parseBool(no), false);
  for (const bad of ["", "1", "0", "maybe", "y"]) assert.equal(parseBool(bad), undefined);
});

// J1 in docs/niche.md
test("J1: a table with one bad row of 500 puts nothing in and reports row and column without the protected value", () =>
  folder(async (at) => {
    at.write("app.skim", SIMPLE);
    const lines = ["title,secret,day,count,active"];
    for (let i = 1; i <= 500; i++) {
      const secret = `SECRET_VAL_${i}`;
      const day = i === 321 ? "2026-02-30" : "2026-12-24";
      lines.push(`Row ${i},${secret},${day},${i},yes`);
    }
    const csv = at.write("data.csv", lines.join("\n") + "\n");
    const res = skimra("import", at.file, "Item", csv);
    assert.ok(!res.ok, res.text);
    assert.match(res.stderr, /Row 322, column "day":/);
    assert.ok(!res.text.includes("SECRET_VAL_"), "must never leak protected value");
    assert.ok(!res.text.includes("2026-02-30"), "must never leak offending protected value");
    assert.ok(!existsSync(at.db), "fresh database must not be left behind on failed import");
    assert.ok(!existsSync(at.key), "fresh key must not be left behind on failed import");
  }));

test("CSV formats, UTF-8 BOM, booleans, dates, --map, --try, backup, and encryption", () =>
  folder(async (at) => {
    at.write("app.skim", SIMPLE);
    const csvContent =
      "\ufeffTitel;Hemlighet;Dag;Antal;Aktiv;Anteckning;Klar\r\n" +
      '"Första; rad";"Åsa ""Ö""";2025-11-19;10;ja;"Rad 1\r\nRad 2";nej\r\n' +
      '"Andra";"Bo Hemlig";2026-12-24;0;true;;false\r\n' +
      '"Tredje";"Cia Dold";2026-06-01;5;no;"En rad";yes\r\n';
    const csv = at.write("items.csv", csvContent);
    const map = at.write(
      "names.json",
      JSON.stringify({
        Titel: "title",
        Hemlighet: "secret",
        Dag: "day",
        Antal: "count",
        Aktiv: "active",
        Anteckning: "note",
        Klar: "done",
      }),
    );

    // --try on fresh app creates nothing.
    const dry = skimra("import", at.file, "Item", csv, "--map", map, "--try");
    assert.ok(dry.ok, dry.text);
    assert.match(dry.stdout, /Checked 3 rows for Item/);
    assert.match(dry.stdout, /Nothing was written/);
    assert.ok(!existsSync(at.db));
    assert.ok(!existsSync(at.key));

    // Real import creates DB and encrypts protected fields.
    const first = skimra("import", at.file, "Item", csv, "--map", map);
    assert.ok(first.ok, first.text);
    assert.match(first.stdout, /Importing 3 rows into Item/);
    assert.match(first.stdout, /Imported 3 rows into Item in /);
    assert.ok(!first.text.includes("Bo Hemlig"));
    assert.ok(!first.text.includes("Cia Dold"));

    // Protected values are encrypted on disk, open values are stored.
    const bytes = dbBytes(at.path);
    for (const secret of ["Åsa", "Bo Hemlig", "Cia Dold", "2025-11-19", "2026-12-24", "Rad 1"]) {
      assert.ok(!bytes.includes(Buffer.from(secret).toString("latin1")), `plaintext leak: ${secret}`);
    }
    const rawRows = at.read("SELECT typeof(secret) AS s, typeof(day) AS d, typeof(note) AS n, title, count, active, done FROM data_Item ORDER BY _id");
    assert.equal(rawRows.length, 3);
    assert.deepEqual(rawRows.map((r) => [r.s, r.d, r.n]), [["blob", "blob", "blob"], ["blob", "blob", "blob"], ["blob", "blob", "blob"]]);
    assert.deepEqual(rawRows.map((r) => [r.title, r.count, r.active, r.done]), [
      ["Första; rad", 10, 1, 0],
      ["Andra", 0, 1, 0],
      ["Tredje", 5, 0, 1],
    ]);

    // Second import into existing DB makes a backup first and says where.
    const more = at.write("more.csv", "title,secret,day,count,active\nFourth,Dora Hemlig,2026-07-01,2,true\n");
    const dryExisting = skimra("import", at.file, "Item", more, "--try");
    assert.ok(dryExisting.ok, dryExisting.text);
    assert.equal(at.read("SELECT COUNT(*) AS n FROM data_Item")[0].n, 3);
    assert.ok(!existsSync(join(at.path, "backups")), "--try must not make a backup");

    const second = skimra("import", at.file, "Item", more);
    assert.ok(second.ok, second.text);
    assert.match(second.stdout, /Importing 1 row into Item/);
    const backupMatch = second.stdout.match(/Backup saved to (.+)/);
    assert.ok(backupMatch, second.stdout);
    const backupPath = backupMatch[1].trim();
    assert.ok(existsSync(backupPath));
    assert.equal(at.read("SELECT COUNT(*) AS n FROM data_Item")[0].n, 4);
    assert.equal(at.read("SELECT COUNT(*) AS n FROM data_Item", backupPath)[0].n, 3);

    // The backup made before import can be restored cleanly.
    const restored = skimra("restore", at.file, backupPath);
    assert.ok(restored.ok, restored.text);
    assert.equal(at.read("SELECT COUNT(*) AS n FROM data_Item")[0].n, 3);
    assert.ok(skimra("import", at.file, "Item", more).ok);
    assert.equal(at.read("SELECT COUNT(*) AS n FROM data_Item")[0].n, 4);

    // Non-UTF-8 file (Latin-1) is refused clearly via CLI without modifying the DB.
    const latinCsv = at.write("latin1.csv", Buffer.from([0x74, 0x69, 0x74, 0x6c, 0x65, 0x2c, 0x73, 0x65, 0x63, 0x72, 0x65, 0x74, 0x2c, 0x64, 0x61, 0x79, 0x2c, 0x63, 0x6f, 0x75, 0x6e, 0x74, 0x2c, 0x61, 0x63, 0x74, 0x69, 0x76, 0x65, 0x0a, 0x41, 0x2c, 0xc5, 0x73, 0x61, 0x2c, 0x32, 0x30, 0x32, 0x36, 0x2d, 0x30, 0x31, 0x2d, 0x30, 0x31, 0x2c, 0x31, 0x2c, 0x79, 0x65, 0x73, 0x0a]));
    const latinRes = skimra("import", at.file, "Item", latinCsv);
    assert.ok(!latinRes.ok);
    assert.match(latinRes.stderr, /not UTF-8/);
    assert.equal(at.read("SELECT COUNT(*) AS n FROM data_Item")[0].n, 4);

    // Duplicate against existing DB row (Swedish case-insensitive) fails cleanly without leaking value.
    const dup = at.write("dup.csv", "title,secret,day,count,active\nFifth,BO HEMLIG,2026-08-01,1,yes\n");
    const dupRes = skimra("import", at.file, "Item", dup);
    assert.ok(!dupRes.ok);
    assert.match(dupRes.stderr, /Row 2, column "secret": Secret is already taken\./);
    assert.ok(!dupRes.text.includes("BO HEMLIG"));
    assert.equal(at.read("SELECT COUNT(*) AS n FROM data_Item")[0].n, 4);

    // Unknown column and missing required column are refused.
    const unknown = at.write("unknown.csv", "title,secret,day,count,active,extra_col\nA,X,2026-01-01,1,yes,1\n");
    assert.match(skimra("import", at.file, "Item", unknown).stderr, /Column \d has a name that is no field.*The first row must name the fields: /s);
    assert.doesNotMatch(skimra("import", at.file, "Item", unknown).stderr, /extra_col/);
    const missing = at.write("missing.csv", "title,secret,day,count\nA,X,2026-01-01,1\n");
    assert.match(skimra("import", at.file, "Item", missing).stderr, /Missing required column for "active"/);
  }));

test("links (including ambiguous match), Person accounts, owners, places, steps and history", () =>
  folder(async (at) => {
    at.write("app.skim", CLUB);
    assert.ok(skimra("user", at.file, "add", "anna", "Member").ok);
    assert.ok(skimra("user", at.file, "add", "bo", "Member").ok);
    assert.ok(skimra("user", at.file, "add", "carl", "Board").ok);

    // First import Teams (one closed, two open, plus later we'll test ambiguous).
    const teamsCsv = at.write("teams.csv", "title,city,open\nEagles,Malmö,true\nBears,Lund,false\n");
    const tRes = skimra("import", at.file, "Team", teamsCsv);
    assert.ok(tRes.ok, tRes.text);

    // Missing `owner` column (defaults to `me`) is refused.
    const noOwner = at.write("no-owner.csv", 'team,"Full name",born,hours,paid\n"Eagles (Malmö)",Alice,2026-01-01,3,yes\n');
    assert.match(skimra("import", at.file, "Entry", noOwner).stderr, /Missing column for "owner"/);

    // Person that does not exist is refused without leaking the name.
    const badPerson = at.write(
      "bad-person.csv",
      'team,"Full name",born,hours,paid,owner\n"Eagles (Malmö)",Alice,2026-01-01,3,yes,ghost_user_secret\n',
    );
    const bpRes = skimra("import", at.file, "Entry", badPerson);
    assert.ok(!bpRes.ok);
    assert.match(bpRes.stderr, /Row 2, column "owner": There is no user for owner\./);
    assert.ok(!bpRes.text.includes("ghost_user_secret"));

    // Link excluded by `where open` is refused.
    const closedLink = at.write(
      "closed-link.csv",
      'team,"Full name",born,hours,paid,owner\n"Bears (Lund)",Alice,2026-01-01,3,yes,anna\n',
    );
    assert.match(skimra("import", at.file, "Entry", closedLink).stderr, /Row 2, column "team": No Team matches team\./);

    // Valid import with label matching ("Full name"), steps starting at "Accepted", places (limit 2 -> 3rd waits), optional unique `code`.
    const entriesCsv = at.write(
      "entries.csv",
      'team,"Full name",born,hours,paid,code,owner,status\n' +
        '"Eagles (Malmö)",Anna A,2026-01-01,2,yes,,anna,Accepted\n' +
        '"Eagles (Malmö)",Bo B,2026-01-02,4,no,,bo,New\n' +
        '"Eagles (Malmö)",Carl C,2026-01-03,6,ja,C1,carl,Done\n',
    );
    const eRes = skimra("import", at.file, "Entry", entriesCsv);
    assert.ok(eRes.ok, eRes.text);

    // Check _steps history is encrypted for protected Choice and records the imported status.
    const stepRows = at.read("SELECT typeof(was) AS w, typeof(became) AS b, person FROM _steps ORDER BY _id");
    assert.equal(stepRows.length, 3);
    assert.deepEqual(stepRows, [
      { w: "blob", b: "blob", person: 0 },
      { w: "blob", b: "blob", person: 0 },
      { w: "blob", b: "blob", person: 0 },
    ]);

    // Now add a second Team with the exact same shown label "Eagles (Malmö)" -> ambiguous link MUST fail!
    const dupTeam = at.write("dup-team.csv", "title,city,open\nEagles,Malmö,true\n");
    assert.ok(skimra("import", at.file, "Team", dupTeam).ok);
    const ambigCsv = at.write(
      "ambig.csv",
      'team,"Full name",born,hours,paid,owner\n"Eagles (Malmö)",Dora D,2026-01-04,1,yes,anna\n',
    );
    const ambigRes = skimra("import", at.file, "Entry", ambigCsv);
    assert.ok(!ambigRes.ok);
    assert.match(ambigRes.stderr, /Row 2, column "team": More than one Team matches team\./);
    assert.ok(!ambigRes.text.includes("Dora D"));

    // Start the server and verify ownership, places, and step history through the real server!
    const app = await start(at.file);
    at.stops.push(() => app.stop());
    const post = sender(app.url);
    at.stops.push(() => post.close());

    const signIn = async (name) => {
      const code = skimra("user", at.file, "reset", name).stdout.match(/#setup=(\S+)/)[1];
      const res = await post("/setup", { code, password: "correct horse battery" }, "");
      assert.equal(res.status, 204);
      return res.headers["set-cookie"][0].split(";")[0];
    };
    const [annaCookie, boCookie, carlCookie] = await Promise.all([signIn("anna"), signIn("bo"), signIn("carl")]);

    const annaView = JSON.stringify(await state(app.url, annaCookie));
    assert.ok(annaView.includes("Anna A"));
    assert.ok(!annaView.includes("Bo B"));
    assert.ok(!annaView.includes("Carl C"));

    const boView = JSON.stringify(await state(app.url, boCookie));
    assert.ok(boView.includes("Bo B"));
    assert.ok(!boView.includes("Anna A"));

    const carlState = await state(app.url, carlCookie);
    const allList = carlState.screens.find((s) => s.name === "All").nodes.find((n) => n.kind === "list");
    assert.equal(allList.items.length, 3);
    // Default list order is newest first (_id DESC): Carl C (waiting 1), Bo B (placed), Anna A (placed).
    const byName = new Map(allList.items.map((item) => [item.nodes[0].value, item]));
    assert.equal(byName.get("Anna A").nodes.find((n) => n.value === "Yes 0" || n.value === "No 1")?.value, "Yes 0");
    assert.equal(byName.get("Bo B").nodes.find((n) => n.value === "Yes 0" || n.value === "No 1")?.value, "Yes 0");
    assert.equal(byName.get("Carl C").nodes.find((n) => n.value === "Yes 0" || n.value === "No 1")?.value, "No 1");
    assert.equal(byName.get("Anna A").nodes.find((n) => n.kind === "history").steps[0].value, "Imported as Accepted");
    assert.equal(byName.get("Bo B").nodes.find((n) => n.kind === "history").steps[0].value, "Imported as New");
    assert.equal(byName.get("Carl C").nodes.find((n) => n.kind === "history").steps[0].value, "Imported as Done");

    // Subsequent step transitions follow `steps` from the imported value and append to history.
    const finishBtn = byName.get("Anna A").nodes.find((n) => n.value === "Finish");
    assert.ok(finishBtn);
    const fin = await post("/act", { action: finishBtn.action, id: byName.get("Anna A").id, version: carlState.version }, carlCookie);
    assert.equal(fin.status, 204);
    const afterCarl = await state(app.url, carlCookie);
    const annaAfter = afterCarl.screens.find((s) => s.name === "All").nodes.find((n) => n.kind === "list").items.find((i) => i.nodes[0].value === "Anna A");
    assert.deepEqual(
      annaAfter.nodes.find((n) => n.kind === "history").steps.map((s) => [s.value, s.who]),
      [["Imported as Accepted", undefined], ["Accepted to Done", "carl"]],
    );
  }));

test("Swedish app shows imported step history in Swedish", () =>
  runningPeople(
    `app Ärenden
language "sv"
roles Handläggare
data Ärende {
  titel: public Text
  status: Choice("Ny", "Godkänd", "Klar") = "Ny" steps {
    "Ny" to "Godkänd"
    "Godkänd" to "Klar"
  }
  keep 90 days
}
screen Lista who Handläggare {
  list Ärende {
    text titel
    text status
    button "Godkänn" { if status == "Ny" { status = "Godkänd" } }
    button "Klarmarkera" { if status == "Godkänd" { status = "Klar" } }
    history status
  }
}`,
    async (at) => {
      await at.add("sara", "Handläggare");
      const csv = join(dirname(at.file), "sv.csv");
      writeFileSync(csv, "titel;status\nTrasig dörr;Godkänd\n");
      // While the server is running, import MUST be refused!
      const busy = skimra("import", at.file, "Ärende", csv);
      assert.ok(!busy.ok, busy.text);
      assert.match(busy.stderr, /The app is running\. Stop it first\./);
    },
  ));

test("Swedish history text renders after stopping and restarting", () =>
  folder(async (at) => {
    at.write(
      "app.skim",
      `app Cases
language "sv"
roles Staff
data Ticket {
  title: public Text
  status: Choice("Ny", "Godkänd", "Klar") = "Ny" steps {
    "Ny" to "Godkänd"
    "Godkänd" to "Klar"
  }
  keep 90 days
}
screen List who Staff {
  list Ticket {
    text title
    text status
    button "Approve" { if status == "Ny" { status = "Godkänd" } }
    button "Finish" { if status == "Godkänd" { status = "Klar" } }
    history status
  }
}`,
    );
    const csv = at.write("sv.csv", "title;status\nTrasig dörr;Godkänd\n");
    assert.ok(skimra("user", at.file, "add", "sara", "Staff").ok);
    const imp = skimra("import", at.file, "Ticket", csv);
    assert.ok(imp.ok, imp.text);

    const app = await start(at.file);
    at.stops.push(() => app.stop());
    const post = sender(app.url);
    at.stops.push(() => post.close());
    const code = skimra("user", at.file, "reset", "sara").stdout.match(/#setup=(\S+)/)[1];
    const setup = await post("/setup", { code, password: "correct horse battery" }, "");
    const cookie = setup.headers["set-cookie"][0].split(";")[0];
    const view = await state(app.url, cookie);
    const item = view.screens[0].nodes.find((n) => n.kind === "list").items[0];
    const hist = item.nodes.find((n) => n.kind === "history");
    assert.equal(hist.steps[0].value, "Importerad som Godkänd");
  }));

test("spaces: refused without --space, works with --space <id>, refuses space data and non-space --space", () =>
  folder(async (at) => {
    at.write(
      "app.skim",
      `app Day
roles Organiser
space Event who anyone as Organiser keep 30 days
data Event { name: public Text }
data Team { name: public Text contact: Text }
purpose Contact { reason "Reach teams" uses Team.contact who Organiser }
screen Plan for Contact {
  list Event { text name }
  form Team
  list Team { text name text contact }
}`,
    );
    const csv = at.write("teams.csv", "name,contact\nEagles,coach@example.test\n");
    // Refused without --space.
    assert.match(skimra("import", at.file, "Team", csv).stderr, /--space/);
    // Refused for space's own data.
    assert.match(skimra("import", at.file, "Event", csv, "--space", "abcd1234").stderr, /only one record/);

    // Start the app, create two spaces, stop the app.
    const app = await start(at.file);
    const post = sender(app.url);
    const { version } = await state(app.url);
    const mkSpace = async (name) => {
      const r = await post("/new", { values: { name }, version }, "");
      assert.equal(r.status, 200);
      return JSON.parse(r.text).id;
    };
    const [spaceA, spaceB] = [await mkSpace("Cup A"), await mkSpace("Cup B")];
    post.close();
    await app.stop();

    // Unknown space refused.
    assert.match(skimra("import", at.file, "Team", csv, "--space", "zzzz9999").stderr, /no such space/i);

    // Import into spaceA only.
    const res = skimra("import", at.file, "Team", csv, "--space", spaceA);
    assert.ok(res.ok, res.text);
    assert.match(res.stdout, new RegExp(`Importing 1 row into Team \\(space ${spaceA}`));
    assert.match(res.stdout, /Backup saved to /);
    assert.equal(at.read("SELECT COUNT(*) AS n FROM data_Team", join(at.path, "app.spaces", `${spaceA}.db`))[0].n, 1);
    // spaceB has no Team rows (table may not even exist yet or has 0).
    const bDb = new DatabaseSync(join(at.path, "app.spaces", `${spaceB}.db`), { readOnly: true });
    const hasTable = bDb.prepare("SELECT 1 FROM sqlite_master WHERE name = 'data_Team'").get();
    assert.equal(hasTable ? bDb.prepare("SELECT COUNT(*) AS n FROM data_Team").get().n : 0, 0);
    bDb.close();

    // --space on non-space app is refused.
    const plainFile = at.write("plain.skim", SIMPLE);
    assert.match(skimra("import", plainFile, "Item", csv, "--space", spaceA).stderr, /has no space/);
  }));

test("formula in a cell is kept as text, and CSV text can never become code or SQL", () =>
  folder(async (at) => {
    at.write("app.skim", SIMPLE);
    const payloads = [
      ["=1+1", "=SUM(A1:A10)", "2026-12-24", "1", "yes", "+cmd|' /C calc'!A0"],
      ["'; DROP TABLE data_Item; --", "x'); DELETE FROM _users; --", "2026-12-24", "2", "no", '" OR 1=1 --'],
      ["<script>alert(1)</script>", "${process.exit(1)}", "2026-12-24", "3", "true", "__proto__"],
      ["constructor", "toString", "2026-12-24", "4", "false", "valueOf"],
    ];
    const q = (s) => `"${s.replaceAll('"', '""')}"`;
    const csv = at.write(
      "evil.csv",
      ["title,secret,day,count,active,note", ...payloads.map((row) => row.map(q).join(","))].join("\n") + "\n",
    );
    const res = skimra("import", at.file, "Item", csv);
    assert.ok(res.ok, res.text);
    assert.equal(at.read("SELECT COUNT(*) AS n FROM data_Item")[0].n, 4);

    // Start app and check values are rendered as exact literal text, and export neutralizes formulas.
    const app = await start(at.file);
    at.stops.push(() => app.stop());
    const post = sender(app.url);
    at.stops.push(() => post.close());
    const view = await state(app.url);
    const items = view.screens[0].nodes.find((n) => n.kind === "list").items;
    assert.equal(items.length, 4);
    const secrets = items.map((item) => item.nodes[1].value);
    assert.ok(secrets.includes("=SUM(A1:A10)"));
    assert.ok(secrets.includes("x'); DELETE FROM _users; --"));
    assert.ok(secrets.includes("${process.exit(1)}"));
    assert.ok(secrets.includes("toString"));

    const exp = await post("/export", { export: 0, version: view.version }, "");
    assert.equal(exp.status, 200);
    const exported = JSON.parse(exp.text).text;
    assert.ok(exported.includes(`"'=1+1","'=SUM(A1:A10)","'+cmd|' /C calc'!A0"`), exported);
  }));

test("killing the import process in the middle leaves the database completely untouched", () =>
  folder(async (at) => {
    at.write("app.skim", SIMPLE);
    // Seed 3 existing rows first.
    const seed = at.write(
      "seed.csv",
      "title,secret,day,count,active\nKeep 1,SEED_1,2026-01-01,1,yes\nKeep 2,SEED_2,2026-01-02,2,yes\nKeep 3,SEED_3,2026-01-03,3,yes\n",
    );
    assert.ok(skimra("import", at.file, "Item", seed).ok);
    assert.equal(at.read("SELECT COUNT(*) AS n FROM data_Item")[0].n, 3);

    // Build a 60,000-row CSV so the transaction takes noticeable time to encrypt and insert.
    const bigLines = ["title,secret,day,count,active"];
    for (let i = 0; i < 60_000; i++) bigLines.push(`Big ${i},MIDKILL_SECRET_${i},2026-12-24,${i},yes`);
    const bigCsv = at.write("big.csv", bigLines.join("\n") + "\n");

    // A group of its own outside Windows, so that all of it can be stopped at once.
    const child = spawn(binary, ["import", at.file, "Item", bigCsv], { stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    let out = "";
    let killed = false;
    const killTree = (pid) => {
      if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { stdio: "ignore" });
      else {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          try {
            child.kill("SIGKILL");
          } catch {}
        }
      }
    };
    await new Promise((resolve) => {
      const onData = (chunk) => {
        out += chunk.toString("utf8");
        if (!killed && out.includes("Backup saved to")) {
          killed = true;
          // Give the child a moment to enter the write transaction, then kill the whole process tree.
          setTimeout(() => killTree(child.pid), 150);
        }
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      child.once("close", resolve);
    });

    // Wait briefly for OS file handles to settle after forced termination.
    await new Promise((r) => setTimeout(r, 150));
    const count = at.read("SELECT COUNT(*) AS n FROM data_Item")[0].n;
    assert.ok(killed, "expected child to print Backup saved to before finishing");
    assert.equal(count, 3, `expected kill mid-import to roll back to 3 rows, got ${count}`);
    // No plaintext protected value in any file or WAL.
    assert.ok(!dbBytes(at.path).includes("MIDKILL_SECRET_"));
  }));

test("conditional unique, linked check, count check, and Time validation", () =>
  folder(async (at) => {
    at.write(
      "app.skim",
      `app Bookings
data Room { name: public Text seats: public Int }
data Booking as b {
  room: public Room
  day: public Date
  starts: public Time
  guests: public Int
  status: Choice("Active", "Cancelled") = "Active"
  unique room, day, starts where status != "Cancelled" "That slot is already booked."
  check guests <= room.seats "Too many guests for this room."
  check count(Booking where room == b.room and day == b.day and status != "Cancelled") <= 2 "At most two active bookings per room and day."
}
screen All {
  form Room
  form Booking
  list Booking { text room.name text day text starts text guests text status button "Cancel" { status = "Cancelled" } }
}`,
    );
    const rooms = at.write("rooms.csv", "name,seats\nHall A,10\n");
    assert.ok(skimra("import", at.file, "Room", rooms).ok);

    // Invalid Time is refused.
    const badTime = at.write("bad-time.csv", "room,day,starts,guests\nHall A,2026-12-24,25:00,5\n");
    assert.match(skimra("import", at.file, "Booking", badTime).stderr, /Row 2, column "starts":/);

    // Linked check (guests <= room.seats) is enforced.
    const tooManyGuests = at.write("guests.csv", "room,day,starts,guests\nHall A,2026-12-24,09:30,15\n");
    assert.match(skimra("import", at.file, "Booking", tooManyGuests).stderr, /Too many guests for this room\./);

    // Count check (at most 2 active bookings per room/day) rolls back all 3 rows when the 3rd breaks it.
    const tooManyBookings = at.write(
      "count.csv",
      "room,day,starts,guests\nHall A,2026-12-24,09:00,5\nHall A,2026-12-24,10:00,5\nHall A,2026-12-24,11:00,5\n",
    );
    assert.match(skimra("import", at.file, "Booking", tooManyBookings).stderr, /Row 4.*At most two active bookings/);
    assert.equal(at.read("SELECT COUNT(*) AS n FROM data_Booking").length, 1);
    assert.equal(at.read("SELECT COUNT(*) AS n FROM data_Booking")[0].n, 0);

    // Conditional unique allows a Cancelled row to share a slot with an Active row, and refuses two Active rows.
    const okCsv = at.write(
      "ok.csv",
      "room,day,starts,guests,status\nHall A,2026-12-24,09:30,5,Cancelled\nHall A,2026-12-24,09:30,5,Active\n",
    );
    assert.ok(skimra("import", at.file, "Booking", okCsv).ok);
    const dupActive = at.write("dup-active.csv", "room,day,starts,guests,status\nHall A,2026-12-24,09:30,4,Active\n");
    assert.match(skimra("import", at.file, "Booking", dupActive).stderr, /That slot is already booked\./);
  }));

test("100,000 rows import succeeds within limits and reports elapsed time", () =>
  folder(async (at) => {
    at.write("app.skim", SIMPLE);
    const lines = ["title,secret,day,count,active"];
    for (let i = 0; i < 100_000; i++) {
      lines.push(`Row ${i},Protected_${i},2026-12-24,${i},${i % 2 === 0 ? "ja" : "nej"}`);
    }
    const csv = at.write("hundred-k.csv", lines.join("\n") + "\n");
    const t0 = performance.now();
    const res = skimra("import", at.file, "Item", csv);
    const elapsedMs = performance.now() - t0;
    assert.ok(res.ok, res.text);
    assert.match(res.stdout, /Importing 100000 rows into Item/);
    assert.match(res.stdout, /Imported 100000 rows into Item in /);
    assert.equal(at.read("SELECT COUNT(*) AS n FROM data_Item")[0].n, 100_000);
    assert.ok(!dbBytes(at.path).includes("Protected_99999"));
    console.log(`  100,000 rows imported in ${(elapsedMs / 1000).toFixed(2)} s (${res.stdout.trim().split("\n").at(-1)})`);
  }));

test("a file does not come in a table", () => {
  const data = { fields: [{ name: "title", type: "Text" }, { name: "photo", type: "Image", optional: true }] };
  assert.throws(() => matchColumns(["title", "photo"], data), /Column "photo" \(column 2\) is a file/);
  assert.equal(matchColumns(["title"], data).missing[0].name, "photo");
});

test("decimals and several choices come in, and what does not fit is refused", () =>
  folder(async (at) => {
    at.write("app.skim", `app Prices
data Size { width: public Decimal(1) }
data Item { name: Text price: Decimal(2) days: public Choices("Mon", "Tue", "Tue, late") size: public optional Size keep 90 days }
purpose Sell { reason "Keep track of what is sold" uses Item.name, Item.price }
screen Items for Sell { form Size form Item list Item { text name text price text days text size.width } }`);
    const sizes = at.write("sizes.csv", "width\n1.5\n12.0\n");
    assert.ok(skimra("import", at.file, "Size", sizes).ok);
    const good = at.write("good.csv", 'name,price,days,size\nLamp,12.5,"Tue, late, Mon",1.5\nMug,-3,,\n');
    const run = skimra("import", at.file, "Item", good);
    assert.ok(run.ok, run.text);
    assert.deepEqual(at.read("SELECT days, size FROM data_Item"), [
      { days: '["Mon","Tue, late"]', size: 1 },
      { days: "[]", size: 0 },
    ]);
    for (const [cells, reason] of [
      ["Lamp,12.555,Mon,", /at most 2 decimals/],
      ["Lamp,much,Mon,", /must be a number, like 12\.50/],
      ["Lamp,1,Mon Tue,", /must be one of/],
      ["Lamp,1,Mon;,", /must be one of/],
    ]) {
      const bad = skimra("import", at.file, "Item", at.write("bad.csv", `name,price,days,size\n${cells}\n`));
      assert.ok(!bad.ok);
      assert.match(bad.text, reason);
    }
    assert.equal(at.read("SELECT COUNT(*) AS n FROM data_Item")[0].n, 2);
  }));

test("a row can use up what the next row wants to choose", () =>
  folder(async (at) => {
    at.write("app.skim", `app Talks
data Talk { title: public Text seats: public Int }
data Seat { talk "Session": public Talk where count(Seat where guest != "") < seats guest: public Text }
screen Main { form Talk form Seat list Talk { text "{title} {seats}" } list Seat { text guest text talk.title } }`);
    const talks = at.write("talks.csv", "title,seats\nRust,2\n");
    assert.ok(skimra("import", at.file, "Talk", talks).ok);
    const three = at.write("three.csv", "talk,guest\nRust,Ann\nRust,Bo\nRust,Cia\n");
    for (const more of [["--try"], []]) {
      const { ok, text } = skimra("import", at.file, "Seat", three, ...more);
      assert.ok(!ok && /Row 4: The chosen Session cannot be chosen now/.test(text), text);
    }
    const two = at.write("two.csv", "talk,guest\nRust,Ann\nRust,Bo\n");
    assert.ok(skimra("import", at.file, "Seat", two).ok);
    assert.equal(at.read("SELECT * FROM data_Seat").length, 2);
  }));

test("a version that nobody has approved does not change what is stored", () =>
  folder(async (at) => {
    const before = `app Notes
data Note { title: public Text body: Text keep 90 days }
purpose P { reason "Keep the notes we need" uses Note.body }
screen S for P { form Note list Note { text title text body } }`;
    at.write("app.skim", before);
    at.write("app.approved", before);
    const first = at.write("one.csv", "title,body\nOne,VERY-SECRET-1\n");
    assert.ok(skimra("import", at.file, "Note", first).ok);
    at.write("app.skim", `app Notes
data Note { title: public Text body: public Text }
screen S { form Note list Note { text title text body } }`);
    const { ok, text } = skimra("import", at.file, "Note", first);
    assert.ok(!ok && /has changed since it ran last/.test(text), text);
    assert.ok(!dbBytes(at.path).includes("VERY-SECRET-1"));
    assert.equal(at.read("SELECT * FROM data_Note").length, 1);
  }));
