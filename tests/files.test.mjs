// K1 and K2. Real app, accounts, files and requests.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { running } from "./people.mjs";
import { binary } from "./server.mjs";
import { inspect, turns, unpack, MAX } from "../runtime/files.mjs";

const source = `app Repairs
roles Resident
data Fault {
  photo: optional Image
  receipt: optional File
  owner: Person = me
  hidden: personal Bool = false
  seen by owner
  changed by owner
  keep 90 days
}
purpose Repair { reason "Document the repair" uses Fault.photo, Fault.receipt, Fault.owner, Fault.hidden who Resident }
screen Mine for Repair {
  form Fault
  list Fault where owner == me {
    if not hidden { image photo file receipt }
    button "Hide" { hidden = true }
    button "Replace" asks photo
    button "Delete" { remove }
  }
}
api Photos for Repair {
  faults: list Fault where owner == me { if not hidden { photo: image photo } }
  report: form Fault
}`;

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
function chunk(tag, data) {
  const part = Buffer.alloc(data.length + 12);
  part.writeUInt32BE(data.length);
  part.write(tag, 4);
  data.copy(part, 8);
  part.writeUInt32BE(crc32(part.subarray(4, -4)), part.length - 4);
  return Buffer.concat([png.subarray(0, 33), part, png.subarray(33)]);
}

async function upload(at, name, path, input, files) {
  const sizes = Object.entries(files).map(([name, b]) => [name, b.length]);
  const values = { ...input.values, ...Object.fromEntries(sizes.map(([name]) => [name, null])) };
  const command = { ...input, version: (await at.view(name)).version, values };
  const body = Buffer.concat([Buffer.from(JSON.stringify([command, sizes]) + "\n"), ...Object.values(files)]);
  return fetch(at.url() + path, { method: "POST", body,
    headers: { origin: at.url(), cookie: at.cookie(name), "content-type": "application/x-skimra-files" } });
}

test("K1: a file request checks the owner and the screen again, including after a restart", () =>
  running(source, async (at) => {
    await at.add("anna", "Resident");
    await at.add("bo", "Resident");
    const picture = chunk("tEXt", Buffer.from("Location\0Secret location"));
    const made = await upload(at, "anna", "/create", { data: "Fault" }, { photo: picture, receipt: png });
    assert.equal(made.status, 204, await made.text());
    const [row] = await at.list("anna", "Mine");
    const [image, file] = row.nodes;
    assert.equal(image.kind, "image");
    assert.equal(file.kind, "file");
    const get = (name, path) => fetch(at.url() + path, { headers: { cookie: at.cookie(name) } });
    const answer = await get("anna", image.value);
    assert.equal(answer.headers.get("content-type"), "image/png");
    assert.match(answer.headers.get("cache-control"), /no-store/);
    assert.match(answer.headers.get("content-security-policy"), /sandbox/);
    assert.deepEqual(Buffer.from(await answer.arrayBuffer()), png);
    assert.match((await get("anna", file.value)).headers.get("content-disposition"), /attachment/);
    const denied = await get("bo", image.value);
    const missing = await get("bo", image.value.replace(/[a-f0-9]{48}$/, "0".repeat(48)));
    assert.equal(denied.status, 404);
    assert.equal(missing.status, denied.status);
    assert.equal(await missing.text(), await denied.text());
    assert.equal((await get("", image.value)).status, 404);
    assert.equal((await at.list("bo", "Mine")).length, 0);
    assert.ok(!at.output().includes("Secret location"));
    await at.restart(source);
    assert.equal((await get("anna", image.value)).status, 200);
    const api = await (await get("anna", "/api?of=Photos")).json();
    const address = api.data.Photos.faults.items[0].photo;
    assert.equal((await get("anna", address)).status, 200);
    assert.equal((await get("bo", address)).status, 404);
    // What is stored about Anna has the file itself.
    const said = spawnSync(binary, ["person", at.file, "anna"], { encoding: "utf8" });
    const about = JSON.parse(readFileSync(said.stdout.match(/Written to (.*)/)[1].trim(), "utf8"));
    assert.deepEqual(about.records[0].values.Photo, { type: "image/png", base64: png.toString("base64") });
    assert.equal(await at.act("anna", 1, row.id, { photo: "" }), "");
    assert.equal((await get("anna", image.value)).status, 404);
    assert.equal((await get("anna", address)).status, 404);
    const replaced = await upload(at, "anna", "/act", { action: 1, id: row.id }, { photo: png });
    assert.equal(replaced.status, 204, await replaced.text());
    const fresh = (await at.list("anna", "Mine"))[0].nodes[0].value;
    assert.notEqual(fresh, image.value);
    assert.equal((await get("anna", fresh)).status, 200);
    assert.equal(await at.act("anna", 0, row.id), "");
    assert.equal((await get("anna", fresh)).status, 404);
    assert.equal((await get("anna", file.value)).status, 404);
    assert.equal(await at.act("anna", 2, row.id), "");
  }));

test("K2: HTML is neither an image nor a file, and no part of the form is saved", () =>
  running(source, async (at) => {
    await at.add("anna", "Resident");
    const bad = Buffer.from("<html><script>alert(1)</script></html>");
    for (const files of [{ photo: bad }, { photo: png, receipt: bad }, { photo: png.subarray(0, -1) }]) {
      const result = await upload(at, "anna", "/create", { data: "Fault" }, files);
      assert.equal(result.status, 400);
      assert.match((await result.json()).message, /Invalid file/);
    }
    assert.equal((await at.list("anna", "Mine")).length, 0);
  }));

test("reject truncated, oversize or forged messages and keep just orientation", () => {
  assert.deepEqual(inspect(png, true), ["image/png", png]);
  const turn = Buffer.from("4d4d002a00000008000101120003000000010006000000000000", "hex");
  const clean = inspect(chunk("eXIf", Buffer.concat([turn, Buffer.from("GPS")])), true)[1];
  assert.deepEqual(clean, chunk("eXIf", turn));
  for (const bad of [Buffer.alloc(MAX + 1), Buffer.from("RIFF"), Buffer.from("%PDF-1.7\n%%EOF"), Buffer.from([255, 216, 255, 217])]) {
    assert.throws(() => inspect(bad, false));
  }
  assert.throws(() => unpack(Buffer.from('[{"values":{"f":null}},[["f",5]]]\n1234'), 256));
});

test("storage binds bytes to the space, record and field and rolls back replacements", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { openSecret } = await import("../runtime/secret.mjs");
  const files = await import("../runtime/files.mjs");
  const dir = mkdtempSync(join(tmpdir(), "skimra-file-test-"));
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE _settings(name TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.exec(files.TABLE);
    const secret = openSecret(db, join(dir, "trial.db"));
    const vault = secret.vault("one");
    const statement = (sql) => db.prepare(sql);
    const field = { at: "fault.photo" };
    const store = (value) => files.save(statement, vault, field, 1, value, { id: 8 }, new Error("full"));
    const ref = store(files.upload(png, true));
    const read = () => statement("SELECT * FROM _files").get();
    const row = read();
    assert.ok(!Buffer.from(row.content).includes(png));
    const at = `file:fault.photo:1:${ref}`;
    assert.deepEqual(vault.openBytes(row.content, at).subarray(10), png);
    assert.throws(() => vault.openBytes(row.content, at.replace(":1:", ":2:")));
    assert.throws(() => vault.openBytes(row.content, at.replace("photo", "bill")));
    assert.throws(() => secret.vault("two").openBytes(row.content, at));
    db.exec("BEGIN");
    assert.notEqual(store(files.upload(png, true)), ref);
    db.exec("ROLLBACK");
    assert.equal(read().ref, ref);
    store("");
    assert.equal(read(), undefined);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a receipt opens only the file sent with it, until cancellation", () =>
  running(`app Claims
roles Staff
data Claim { bill: File receipt may cancel keep 90 days }
purpose Pay { reason "Check the bill" uses Claim.bill who Staff }
screen Submit for Pay who anyone { form Claim }
screen Office for Pay { list Claim { file bill } }`, async (at) => {
    await at.add("office", "Staff");
    const headers = { origin: at.url() };
    const post = (path, code) => fetch(at.url() + path, { method: "POST", headers, body: JSON.stringify({ code }) });
    const create = async () => {
      const version = (await at.view("office")).version;
      const command = { data: "Claim", version, values: { bill: null } };
      const body = Buffer.concat([Buffer.from(JSON.stringify([command, [["bill", png.length]]]) + "\n"), png]);
      const sent = await fetch(at.url() + "/create", { method: "POST", body,
        headers: { ...headers, "content-type": "application/x-skimra-files" } });
      assert.equal(sent.status, 200);
      return (await sent.json()).receipt;
    };
    const a = await create(), b = await create();
    const path = (await (await post("/receipt", a)).json()).fields[0].value;
    assert.ok(!path.includes(a));
    assert.equal((await fetch(at.url() + path)).status, 404);
    assert.equal((await post(path, b)).status, 404);
    assert.deepEqual(Buffer.from(await (await post(path, a)).arrayBuffer()), png);
    assert.equal((await post("/receipt/cancel", a)).status, 204);
    assert.equal((await post(path, a)).status, 404);
  }));

test("a button that asks for more than the file keeps it, and removing a record takes the files of old fields too", () => {
  const app = `app Desk
roles Staff
data Fault { title: public Text photo: optional Image keep 90 days }
purpose Repair { reason "Document the repair" uses Fault.photo who Staff }
screen Work for Repair {
  form Fault
  list Fault { text title image photo button "Change" asks title, photo button "Remove" { remove } }
}`;
  return running(app, async (at) => {
    await at.add("anna", "Staff");
    const made = await upload(at, "anna", "/create", { data: "Fault", values: { title: "Lamp" } }, { photo: png });
    assert.equal(made.status, 204, await made.text());
    const [{ id }] = await at.list("anna", "Work");
    const photo = async () => (await at.list("anna", "Work"))[0].nodes.find((n) => n.kind === "image")?.value;
    const before = await photo();
    assert.equal(await at.act("anna", 0, id, { title: "Lantern" }), "");
    assert.equal(await photo(), before);
    // The field is gone from the app, and then the record.
    await at.restart(app.replace(" photo: optional Image", "").replace(/purpose.*\n/, "").replace("for Repair", "who Staff").replace(" image photo", "").replace("title, photo", "title"));
    assert.equal(await at.act("anna", 1, id), "");
    const db = new DatabaseSync(at.file.replace(/skim$/, "db"), { readOnly: true });
    assert.equal(db.prepare("SELECT count(*) AS n FROM _files").get().n, 0);
    db.close();
  });
});

test("photos from phones: more after the end, no direction, and colours that are kept", async () => {
  const segment = (tag, text) => {
    const data = Buffer.from(text, "latin1");
    const head = Buffer.from([255, tag, 0, 0]);
    head.writeUInt16BE(data.length + 2, 2);
    return Buffer.concat([head, data]);
  };
  const table = segment(219, "\x00" + "\x01".repeat(64));
  const frame = segment(192, "\x08\x00\x01\x00\x01\x01\x01\x11\x00");
  const scan = Buffer.concat([segment(218, "\x01\x01\x00\x00\x3f\x00"), Buffer.from([1, 2, 3])]);
  const direction = "Exif\x00\x00MM\x00*\x00\x00\x00\x08\x00\x01\x01\x12\x00\x03\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00";
  const [start, end] = [Buffer.from([255, 216]), Buffer.from([255, 217])];
  const colours = [segment(226, "ICC_PROFILE\x00\x01\x01profile"), segment(238, "Adobe\x00d\x00\x00\x00\x00\x01")];
  const clean = Buffer.concat([start, ...colours, table, frame, scan, end]);
  const phone = Buffer.concat([
    start, segment(225, direction), segment(226, "MPF\x00secret"), ...colours, table, frame, scan, end,
    Buffer.from("the film with a place in it"),
  ]);
  assert.deepEqual(inspect(phone, true), ["image/jpeg", clean]);
});

test("somebody slow takes only their own turns", () => {
  const take = turns(5, 2);
  const [first] = [take("a"), take("a")];
  assert.equal(take("a"), null);
  assert.ok(take("b"));
  first();
  assert.ok(take("a"));
  assert.ok(take("") && take(""));
  assert.equal(take("c"), null);
});

test("a PDF is not an Image", () => {
  const head = "%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
  const objects = head + "2 0 obj\n<< /Type /Pages /Count 0 /Kids [] >>\nendobj\n";
  const pdf = Buffer.from(objects + "xref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n" +
    String(head.length).padStart(10, "0") + " 00000 n \ntrailer\n<< /Root 1 0 R /Size 3 >>\nstartxref\n" + objects.length + "\n%%EOF\n");
  assert.deepEqual(inspect(pdf, false), ["application/pdf", pdf]);
  assert.throws(() => inspect(pdf, true));
});

test("a file address does not draw the page each time, and is still tested when something has changed", () =>
  running(`app Lamps
roles Staff
data Lamp { title: public Text photo: public optional Image shown: Bool = true }
screen All who anyone { list Lamp where shown { text title image photo } }
screen Edit who Staff { form Lamp list Lamp by title { text title button "Hide" { shown = false } } }`, async (at) => {
    await at.add("anna", "Staff");
    assert.equal((await upload(at, "anna", "/create", { data: "Lamp", values: { title: "First" } }, { photo: png })).status, 204);
    const db = new DatabaseSync(at.file.replace(/skim$/, "db"), { timeout: 5000 });
    db.exec("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4000) INSERT INTO data_Lamp (title, photo, shown) SELECT 'Lamp ' || i, '', 1 FROM n");
    const { ref } = db.prepare("SELECT ref FROM _files").get();
    db.close();
    const get = (path) => fetch(at.url() + path).then(async (r) => (await r.arrayBuffer(), r.status));
    const time = async (path, status) => {
      const from = performance.now();
      for (let i = 0; i < 60; i++) assert.equal(await get(path), status);
      return performance.now() - from;
    };
    // There is no screen 99, so nothing is drawn for it.
    const nothing = await time(`/files/99/${ref}`, 404);
    const unknown = await time(`/files/0/${"0".repeat(48)}`, 404);
    const known = await time(`/files/0/${ref}`, 200);
    assert.ok(unknown < nothing * 4 + 100, `${unknown} ms for what is not there, ${nothing} ms for no screen`);
    assert.ok(known < nothing * 4 + 400, `${known} ms for one file, ${nothing} ms for no screen`);
    const hide = (await at.list("anna", "Edit")).find((row) => row.nodes[0].value === "First").nodes.find((n) => n.value === "Hide");
    assert.equal(await at.post("anna", "/act", { action: hide.action, id: hide.id, values: {} }), "");
    assert.equal(await get(`/files/0/${ref}`), 404);
  }));
