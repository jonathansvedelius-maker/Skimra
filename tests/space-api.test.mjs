// An api in an app with space, a page of its own for it, and the raised limit: node --test tests/space-api.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { binary, start, state } from "./server.mjs";

const APP = `app Cups
roles Boss, Hand
space Cup who anyone as Boss keep 30 days
data Cup { name: public Text }
data Note { t: public Text unique t "Already there" }
api Look who anyone { cups: list Cup { name } notes: list Note { t } }
api Send who anyone { add: form Note }
api Work who Boss, Hand { add: form Note notes: list Note { t drop: button { remove } } }
api End who Boss { cups: list Cup { name close: button { remove } } }`;

async function running(t, flags = [], source = APP, extra = () => []) {
  const folder = mkdtempSync(join(tmpdir(), "skimra-space-api-"));
  const file = join(folder, "app.skim");
  let app;
  t.after(async () => {
    await app?.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  writeFileSync(file, source);
  app = await start(file, ...flags, ...extra(folder));
  const url = app.url;
  const cookieOf = (response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";
  const post = async (path, body, cookie = "") => {
    const response = await fetch(url + path, { method: "POST", headers: { origin: url, cookie }, body: JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, cookie: cookieOf(response), ...(text ? JSON.parse(text) : {}) };
  };
  const read = async (path, cookie = "") => {
    const response = await fetch(url + path, { headers: { cookie } });
    return { status: response.status, headers: response.headers, ...(await response.json()) };
  };
  const make = async (name) => {
    const made = await post("/new", { values: { name } });
    assert.equal(made.status, 200, made.message);
    return { id: made.id, code: made.code, cookie: made.cookie, at: `/s/${made.id}` };
  };
  const send = (space, api, path, values = {}, cookie = "", more = {}) =>
    post(`${space.at}/api`, { api, do: path, values, ...more }, cookie);
  const changed = (space) => {
    const db = new DatabaseSync(file.replace(/skim$/, "db"), { readOnly: true });
    try {
      return db.prepare("SELECT changed FROM _spaces WHERE id = ?").get(space.id)?.changed;
    } finally {
      db.close();
    }
  };
  return { url, app, folder, file, post, read, make, send, changed };
}

// An open stream, and what has come on it.
function listen(url, path, cookie = "") {
  const came = { messages: [], status: 0, ended: false };
  let text = "";
  const sent = get(url + path, { headers: { cookie } }, (response) => {
    came.status = response.statusCode;
    response.setEncoding("utf8").on("data", (chunk) => {
      text += chunk;
      came.messages = [...text.matchAll(/^data: (\{.*\})\n\n/gm)].map((m) => JSON.parse(m[1]));
    });
    response.on("end", () => (came.ended = true));
    response.on("error", () => (came.ended = true));
  });
  sent.on("error", () => {});
  came.close = () => sent.destroy();
  return came;
}

async function until(what) {
  for (let i = 0; i < 400 && !what(); i++) await new Promise((done) => setTimeout(done, 25));
  assert.ok(what(), `Never happened: ${what}`);
}

test("each space has an api of its own, and nothing is shared between two", async (t) => {
  const { url, file, read, make, send, post } = await running(t);
  const [one, two] = [await make("First cup"), await make("Second cup")];
  assert.equal((await send(one, "Work", "add", { t: "only in one" }, one.cookie)).status, 204);
  assert.equal((await send(two, "Work", "add", { t: "only in two" }, two.cookie)).status, 204);

  // Without a space there is no api, only the question of who is there.
  assert.equal((await read("/api?of=Look")).status, 404);
  assert.equal((await post("/api", { api: "Look", do: "add", values: {} })).status, 404);
  assert.deepEqual((await read("/api/me")).user, null);
  assert.equal((await read("/s/abcdefgh/api/me")).status, 404);
  assert.equal((await read("/s/abcdefgh/api?of=Look")).status, 404);

  const look = async (space, cookie) => JSON.stringify((await read(`${space.at}/api?of=Look`, cookie)).data);
  for (const [space, mine, other] of [[one, "First cup", "Second cup"], [two, "Second cup", "First cup"]]) {
    const shown = await look(space);
    assert.ok(shown.includes(mine) && !shown.includes(other) && !shown.includes(space === one ? "in two" : "in one"), shown);
  }
  assert.equal((await read(`${one.at}/api?of=Look`)).headers.get("x-robots-tag"), "noindex");

  // A visit counts only where it was made.
  assert.equal((await read(`${one.at}/api/me`, one.cookie)).user.role, "Boss");
  assert.equal((await read(`${two.at}/api/me`, one.cookie)).user, null);
  assert.equal((await read(`${two.at}/api?of=Work`, one.cookie)).status, 401);
  assert.equal((await send(two, "Work", "add", { t: "intruder" }, one.cookie)).status, 401);
  assert.equal((await send(two, "End", "cups.close", {}, one.cookie, { id: 1 })).status, 401);
  assert.match((await read(`${two.at}/api?of=Work`)).message, /code/i);

  // Coming in with a code, from the space and from the front.
  const hand = (await post(`${one.at}/code`, { role: "Hand", version: (await state(url)).version }, one.cookie)).code;
  assert.equal((await post(`${two.at}/enter`, { code: hand })).status, 401);
  const here = await post(`${one.at}/enter`, { code: hand });
  const front = await post("/enter", { code: hand });
  assert.deepEqual([here.status, front.id], [204, one.id]);
  assert.equal((await read(`${one.at}/api?of=Work`, here.cookie)).status, 200);
  assert.equal((await read(`${one.at}/api?of=End`, here.cookie)).status, 403);

  // Streams of two spaces that are drawn in the same go, and again when all are told.
  const streams = [one, two].flatMap((space) => [listen(url, `${space.at}/api/events?of=Look`), listen(url, `${space.at}/api/events?of=Work`, space.cookie)]);
  await until(() => streams.every((s) => s.messages.length));
  writeFileSync(file, APP.replace("notes: list Note { t } }", "notes: list Note { t again: t } }"));
  await until(() => streams[0].messages.at(-1).contract !== streams[0].messages[0].contract && streams.every((s) => s.messages.length > 1));
  for (const [index, stream] of streams.entries()) {
    const all = JSON.stringify(stream.messages);
    assert.ok(index < 2 ? !all.includes("in two") && !all.includes("Second") : !all.includes("in one") && !all.includes("First"), all);
  }
  for (const stream of streams) stream.close();
});

test("reading and what strangers send keep no space alive, and a removed one ends its streams", async (t) => {
  const { url, read, make, send, changed } = await running(t);
  const space = await make("Cup");
  const before = changed(space);
  const pause = () => new Promise((done) => setTimeout(done, 20));
  await pause();
  const stream = listen(url, `${space.at}/api/events?of=Look`);
  await until(() => stream.messages.length);
  await read(`${space.at}/api?of=Look`);
  await read(`${space.at}/api?of=Work`, space.cookie);
  assert.equal((await send(space, "Send", "add", { t: "from a stranger" })).status, 204);
  assert.equal(changed(space), before);
  await until(() => JSON.stringify(stream.messages.at(-1)).includes("from a stranger"));
  // A stranger has no button, and cannot use what is not for anyone.
  assert.equal((await send(space, "Work", "notes.drop", {}, "", { id: 1 })).status, 401);
  assert.equal((await send(space, "End", "cups.close", {}, "", { id: 1 })).status, 401);
  assert.equal(changed(space), before);

  assert.equal((await send(space, "Work", "notes.drop", {}, space.cookie, { id: 1 })).status, 204);
  assert.ok(changed(space) > before);

  assert.equal((await send(space, "End", "cups.close", {}, space.cookie, { id: 1 })).status, 204);
  await until(() => stream.ended);
  assert.equal(changed(space), undefined);
  assert.equal((await read(`${space.at}/api?of=Look`)).status, 404);
  assert.equal((await send(space, "Send", "add", { t: "too late" })).status, 404);
  const again = listen(url, `${space.at}/api/events?of=Look`);
  await until(() => again.ended);
  assert.equal(again.status, 404);
});

test("the limits of a space hold for its api", async (t) => {
  const { make, send, post, read } = await running(t);
  const [one, two] = [await make("One"), await make("Two")];
  for (let i = 0; i < 100; i++) assert.equal((await send(one, "Send", "add", { t: `n${i}` })).status, 204);
  assert.equal((await send(one, "Send", "add", { t: "more" })).status, 429);
  // One space that is full of strangers does not stop another.
  assert.equal((await send(two, "Send", "add", { t: "n" })).status, 204);
  // What has a code is not held to it.
  assert.equal((await send(one, "Work", "add", { t: "more" }, one.cookie)).status, 204);
  assert.equal((await read(`${one.at}/api?of=Look&show=5000`)).data.Look.notes.items.length, 101);
  // An anonymous stream takes a place as a page does.
  assert.equal((await post(`${one.at}/enter`, { code: "AAAA-AAAA" })).status, 401);
});

test("the limit on forms from strangers can be raised, and only that", async (t) => {
  const { make, send } = await running(t, ["--forms-per-hour", "103"]);
  const space = await make("One");
  for (let i = 0; i < 103; i++) assert.equal((await send(space, "Send", "add", { t: `n${i}` })).status, 204);
  assert.equal((await send(space, "Send", "add", { t: "more" })).status, 429);
});

test("a number that the limit cannot be is refused", () => {
  for (const number of ["99", "10001", "many", "-1"]) {
    const result = spawnSync(binary, ["dev", "no.skim", "--forms-per-hour", number, "--no-open"], { encoding: "utf8", timeout: 5000 });
    assert.match(result.stderr, /--forms-per-hour needs a number from 100 to 10000/);
  }
});

test("a page of its own is at the front and at the address of each space", async (t) => {
  const { url, file, make } = await running(t, [], APP, (folder) => {
    const site = join(folder, "site");
    mkdirSync(site);
    writeFileSync(join(site, "index.html"), "<!doctype html><title>Own page</title>");
    writeFileSync(join(site, "main.js"), "// own");
    return ["--site", site];
  });
  const space = await make("Cup");
  const page = async (path) => {
    const response = await fetch(url + path);
    return { status: response.status, text: await response.text(), robots: response.headers.get("x-robots-tag") };
  };
  for (const path of ["/", space.at, `${space.at}/`, `${space.at}/anything/below`, "/s/abcdefgh"]) {
    const shown = await page(path);
    assert.ok(shown.status === 200 && shown.text.includes("Own page"), `${path} ${shown.status}`);
    assert.equal(shown.robots, path === "/" ? null : "noindex", path);
  }
  for (const path of ["/skimra", `/skimra${space.at}`, `/skimra${space.at}/`]) {
    const shown = await page(path);
    assert.ok(shown.status === 200 && shown.text.includes('src="/skimra/client.js"'), `${path} ${shown.status}`);
    assert.equal(shown.robots, path === "/skimra" ? null : "noindex", path);
  }
  assert.equal((await page("/main.js")).text, "// own");
  assert.equal((await page("/skimra/client.js")).status, 200);
  assert.equal((await page(`${space.at}/main.js`)).status, 404);
  assert.equal((await page(`${space.at}/api/typo`)).status, 404);
  // The address that is shared is the app's, not that of Skimra's pages.
  const code = spawnSync(binary, ["spaces", file, "code", space.id], { encoding: "utf8" });
  assert.match(code.stdout, new RegExp(`localhost:\\d+/s/${space.id}`), code.stdout + code.stderr);
  assert.ok(!code.stdout.includes("/skimra/"));
});

test("the client for a space starts one, comes in, listens and is told when it is gone", async (t) => {
  const { url, file, folder } = await running(t);
  const written = join(folder, "cups.mts");
  const made = spawnSync(binary, ["api", file, "--ts"], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  writeFileSync(written, made.stdout);
  const { SkimraClient, KEEP_DAYS } = await import(pathToFileURL(written).href);
  assert.equal(KEEP_DAYS, 30);
  // A browser keeps the cookie of each space and says by itself which page it is.
  const browser = () => {
    const jar = new Map();
    return (address, init = {}) => {
      const { pathname } = new URL(address);
      const at = pathname.match(/^\/s\/[a-z0-9]{8}/)?.[0] ?? "";
      const cookie = jar.get(at) ?? "";
      return fetch(address, { ...init, headers: { ...init.headers, origin: url, cookie } }).then(async (response) => {
        const set = response.headers.get("set-cookie");
        if (set) jar.set(set.match(/Path=([^;]*)/)[1].replace(/^\/$/, ""), set.split(";")[0]);
        return response;
      });
    };
  };
  const boss = browser();
  const front = new SkimraClient({ baseUrl: url, fetch: boss });
  assert.equal((await front.me()).user, null);
  await assert.rejects(front.read(["Look"]), { status: 404 });
  const { space, code } = await front.start({ name: "Keramik" });
  assert.match(code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  const own = new SkimraClient({ baseUrl: url, fetch: boss, space });
  assert.equal((await own.me()).user.role, "Boss");
  const { data } = await own.read(["Work"]);
  await own.send(data.Work.add, { t: "coffee" });

  const guest = browser();
  assert.deepEqual(await new SkimraClient({ baseUrl: url, fetch: guest }).enter(code), { space });
  const second = new SkimraClient({ baseUrl: url, fetch: guest, space });
  assert.deepEqual(await second.enter(code), { space });
  const heard = { now: null, errors: [], closed: false };
  const stream = second.listen(["Look"], {
    onData: (now) => (heard.now = now),
    onError: (error) => heard.errors.push(error),
    onStatus: (status) => (heard.closed ||= status === "closed"),
  });
  t.after(() => stream.close());
  await until(() => heard.now?.data.Look.notes.items[0]?.t === "coffee");
  assert.equal(heard.now.contractMismatch, false);
  const end = (await own.read(["End"])).data.End.cups.items[0];
  await own.press(end.close);
  await until(() => heard.closed);
  assert.equal(heard.errors.at(-1).status, 404);

  for (const space of ["K7QF-3MXW", "abc", "../../x"]) assert.throws(() => new SkimraClient({ space }), /space/);
});

test("skimra test follows steps through the apis of a space", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "skimra-space-steps-"));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const file = join(folder, "app.skim");
  writeFileSync(file, APP);
  writeFileSync(join(folder, "app.json"), JSON.stringify([
    ["start", "boss", { name: "Keramik" }],
    ["do", "Work", null, "add", { t: "coffee" }],
    ["gives", "Look", "coffee", "Keramik"],
    ["visitor"],
    ["deny", "Send", null, "add", { t: "coffee" }, "Already there"],
    ["as", "boss"],
    ["do", "Work", "coffee", "notes.drop"],
    ["hides", "Look", "coffee"],
    ["do", "End", "Keramik", "cups.close"],
    ["gone"],
  ]));
  const result = spawnSync(binary, ["test", file], { encoding: "utf8", timeout: 60000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("a stream ends when a new version gives the app spaces, or takes them away", async (t) => {
  const plain = `app Cups
data Cup { name: public Text }
api Look { cups: list Cup { name } }`;
  const spaced = `app Cups
roles Boss
space Cup who anyone as Boss keep 30 days
data Cup { name: public Text }
api Look who anyone { cups: list Cup { name } }
api Mine who Boss { cups: list Cup { name } }`;
  const { url, app, file, read } = await running(t, [], plain);
  const stream = listen(url, "/api/events?of=Look");
  await until(() => stream.messages.length);
  writeFileSync(file, spaced);
  await until(() => stream.ended);
  assert.equal(stream.messages.length, 1);
  assert.equal((await read("/api?of=Look")).status, 404);
  assert.ok(!app.output().includes("Internal error"), app.output());
});

test("files, decimals and several choices work in the api of a space, and an address there leads nowhere else", async (t) => {
  const source = `app Cups
roles Boss, Hand
space Cup who anyone as Boss keep 30 days
data Cup { name: public Text size: public Int fee: public Decimal(2) days: public Choices("Sat", "Sun") }
data Fault { what: public Text photo: Image }
purpose Repair { reason "See what has to be mended" uses Fault.photo who Boss }
api Look who anyone { cups: list Cup { name size fee days } }
api Work for Repair { add: form Fault faults: list Fault { what picture: image photo } }
screen Codes who Hand { list Fault { text what } }`;
  const { url, folder, file, read, post } = await running(t, [], source);
  const start = async (name) => {
    const made = await post("/new", { values: { name, size: 8, fee: "12.5", days: ["Sun", "Sat"] } });
    assert.equal(made.status, 200, made.message);
    return { at: `/s/${made.id}`, cookie: made.cookie };
  };
  const [one, two] = [await start("One"), await start("Two")];
  const [cup] = (await read(`${one.at}/api?of=Look`)).data.Look.cups.items;
  assert.deepEqual([cup.size, cup.fee, cup.days], [8, "12.50", ["Sat", "Sun"]]);

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const command = { api: "Work", do: "add", values: { what: "Net", photo: null } };
  const bytes = Buffer.concat([Buffer.from(`${JSON.stringify([command, [["photo", png.length]]])}\n`), png]);
  const upload = (space, cookie) =>
    fetch(`${url}${space.at}/api`, { method: "POST", headers: { origin: url, cookie, "content-type": "application/x-skimra-files" }, body: bytes });
  assert.equal((await upload(one, one.cookie)).status, 204);
  assert.equal((await upload(two, one.cookie)).status, 401);
  const { picture } = (await read(`${one.at}/api?of=Work`, one.cookie)).data.Work.faults.items[0];
  assert.ok(picture.startsWith(`${one.at}/files/`), picture);
  const fetched = async (path, cookie) => (await fetch(url + path, { headers: { cookie } })).status;
  assert.equal(await fetched(picture, one.cookie), 200);
  // The client that Skimra writes takes the address as it is.
  const written = join(folder, "cups.api.ts");
  writeFileSync(written, spawnSync(binary, ["api", file, "--ts"], { encoding: "utf8" }).stdout);
  const { SkimraClient } = await import(pathToFileURL(written).href);
  const boss = (path, init) => fetch(path, { ...init, headers: { ...init?.headers, cookie: one.cookie } });
  const client = (space) => new SkimraClient({ baseUrl: url, fetch: boss, space: space.at.slice(3) });
  assert.equal((await client(one).file(picture)).size > 0, true);
  await assert.rejects(client(two).file(picture), /Invalid file address/);
  assert.equal(await fetched(picture, ""), 404);
  assert.equal(await fetched(picture, two.cookie), 404);
  assert.equal(await fetched(picture.replace(one.at, two.at), two.cookie), 404);
});

test("what is refused anyway does not tell that a space is full, or that a button is for others", async (t) => {
  const { url, make, send, post } = await running(t, [], APP.replace("notes: list Note { t drop: button { remove } }", 'notes: list Note { t drop: button who Boss { remove } }'));
  const one = await make("One");
  const { version } = await state(url);
  const { code } = await post(`${one.at}/code`, { role: "Hand", version }, one.cookie);
  const hand = (await post(`${one.at}/enter`, { code })).cookie;
  assert.equal((await send(one, "Work", "add", { t: "first" }, one.cookie)).status, 204);
  const kept = await send(one, "Work", "notes.drop", {}, hand, { id: 1 });
  const none = await send(one, "Work", "notes.gone", {}, hand, { id: 1 });
  assert.deepEqual([kept.status, kept.message], [none.status, none.message]);
  assert.equal(kept.status, 403);

  const before = await send(one, "Send", "add", {});
  assert.equal(before.status, 400);
  for (let i = 1; i < 499; i++) assert.equal((await send(one, "Work", "add", { t: `n${i}` }, one.cookie)).status, 204);
  // There is room for one more, and then there is not.
  assert.equal((await send(one, "Send", "add", { t: "last" })).status, 204);
  assert.equal((await send(one, "Send", "add", { t: "too many" })).status, 429);
  for (const values of [{}, { t: "first" }]) assert.equal((await send(one, "Send", "add", values)).status, 400);
  // Nothing was stored of what was refused.
  assert.equal((await send(one, "Work", "add", { t: "too many" }, one.cookie)).status, 204);
});
