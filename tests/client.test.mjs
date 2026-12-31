// The client that Skimra writes, against an app that runs: node --test tests/client.test.mjs
// Node runs TypeScript as it is, so this needs no packages. tests/typescript.mjs tests the types.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { CONTRACT, SkimraClient, SkimraError } from "../examples/angular/src/app/courses.api.ts";
import { binary, root, start, state } from "./server.mjs";

const example = join(root, "examples", "angular");
const folder = mkdtempSync(join(tmpdir(), "skimra-client-"));
const file = join(folder, "app.skim");
const password = "correct horse battery";
let app;
let office;
let walks;

const run = (...words) => {
  const { status, stdout, stderr } = spawnSync(binary, words, { encoding: "utf8" });
  assert.equal(status, 0, stderr + stdout);
  return stdout;
};

/** Signs in with a token, like a program that is no page. */
async function client(name, options = {}) {
  const made = new SkimraClient({ baseUrl: app.url, ...options });
  await made.login(name, password, { token: true });
  return made;
}

/** The latest that a stream has given, and a way to wait for what is to come. */
function listening(made, apis) {
  const heard = { errors: [], statuses: [] };
  const waiting = [];
  const look = () => {
    for (const one of [...waiting]) if (one.holds()) waiting.splice(waiting.indexOf(one), 1)[0].done();
  };
  heard.stream = made.listen(apis, {
    onData: (snapshot) => ((heard.now = snapshot), look()),
    onError: (error) => (heard.errors.push(error), look()),
    onStatus: (status) => (heard.statuses.push(status), look()),
  });
  heard.until = (test) => {
    const holds = () => test(heard);
    return holds() ? undefined : new Promise((done) => waiting.push({ holds, done }));
  };
  return heard;
}

// What the office does, on Skimra's own page.
async function onThePage(path, body) {
  const { version } = await state(app.url, office);
  const answer = await fetch(app.url + path, { method: "POST", headers: { origin: app.url, cookie: office }, body: JSON.stringify({ ...body, version }) });
  assert.equal(answer.status, 204, await answer.text());
}

before(async () => {
  copyFileSync(join(example, "courses.skim"), file);
  // What npm init writes in the folder of a page. The server beside it has to start all the same.
  writeFileSync(join(folder, "package.json"), '{ "type": "commonjs" }');
  const other = join(folder, "walks.skim");
  writeFileSync(other, `app Walks
terms "How we use it" { "We call you." "Nobody else sees it." }
roles Staff
data Request {
  name: Text
  phone: Text
  seen by Staff
  receipt may change phone and cancel
  keep 90 days
}
purpose Call { reason "We call you back" uses Request.name, Request.phone who Staff }
api Ask for Call who anyone { ask: form Request }
api Calls for Call { requests: list Request { name phone } }
`);
  walks = await start(other);
  app = await start(file, "--tokens");
  for (const [name, role] of [["anna", "Participant"], ["bo", "Participant"], ["lena", "Leader"], ["olle", "Office"], ["gone", "Participant"]]) {
    const code = run("user", file, "add", name, role).match(/#setup=(\S+)/)[1];
    const answer = await fetch(`${app.url}/setup`, { method: "POST", headers: { origin: app.url }, body: JSON.stringify({ code, password }) });
    if (name === "olle") office = answer.headers.get("set-cookie").split(";")[0];
  }
  const form = (await state(app.url, office)).screens.flatMap((s) => s.nodes).find((n) => n.kind === "form");
  const leader = form.fields.find((f) => f.name === "leader").choices.find((c) => c.label === "lena").value;
  await onThePage("/create", { data: "Course", values: { name: "Keramik", leader, starts: "2027-02-01", seats: "1" } });
});
after(async () => {
  await app?.stop();
  await walks?.stop();
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("the client beside the Angular page is the one that would be written now", () => {
  run("api", join(example, "courses.skim"), "--ts", "--check", join(example, "src", "app", "courses.api.ts"));
});

test("two people sign up, hear of each other, and one cancels", async () => {
  const [anna, bo] = [await client("anna"), await client("bo")];
  assert.deepEqual((await anna.me()).user, { name: "anna", role: "Participant", label: "Deltagare" });
  const [hers, his] = [anna, bo].map((one) => listening(one, ["Offers", "MyCourses"]));
  await Promise.all([hers, his].map((one) => one.until(({ now }) => now)));
  assert.equal(hers.now.contract, CONTRACT);
  assert.equal(hers.now.contractMismatch, false);
  const [course] = hers.now.data.Offers.courses.items;
  assert.deepEqual([course.name, course.starts, course.seats, course.taken, course.waiting], ["Keramik", "2027-02-01", 1, 0, undefined]);
  await anna.send(hers.now.data.Offers.add, { course: String(course.id), wish: null });
  await his.until(({ now }) => now.data.Offers.courses.items[0].taken === 1);
  await bo.send(his.now.data.Offers.add, { course: String(course.id), wish: "Vid fönstret" });
  await his.until(({ now }) => now.data.MyCourses.entries.items.length === 1);
  const [mine] = his.now.data.MyCourses.entries.items;
  assert.deepEqual([mine.wish, mine.placed, mine.waiting, mine.status], ["Vid fönstret", false, 1, "Anmäld"]);
  await assert.rejects(anna.send(hers.now.data.Offers.add, { course: String(course.id) }), (error) => error instanceof SkimraError && error.status === 400);
  // One of them never gets what belongs to the other.
  assert.ok(!JSON.stringify(hers.now).includes("fönstret"));
  await hers.until(({ now }) => now.data.MyCourses.entries.items.length === 1);
  await anna.press(hers.now.data.MyCourses.entries.items[0].cancel);
  await his.until(({ now }) => now.data.MyCourses.entries.items[0].placed);
  hers.stream.close();
  his.stream.close();
  await anna.logout();
  assert.equal((await anna.me()).user, null);
});

test("a leader presses a button in a list in a list, and reads nothing for others", async () => {
  const lena = await client("lena");
  const shown = (await state(app.url, office)).screens.flatMap((s) => s.nodes).find((n) => n.kind === "list" && n.data === "Course");
  const begin = shown.items[0].nodes.find((n) => n.value === "Starta kursen");
  await onThePage("/act", { action: begin.action, id: begin.id });
  const read = async () => (await lena.read(["MyGroups"])).data.MyGroups.courses.items[0].entries.items[0];
  const entry = await read();
  assert.deepEqual([entry.owner, entry.status], ["bo", "Anmäld"]);
  await lena.press(entry.done);
  assert.equal((await read()).status, "Genomförd");
  assert.equal((await read()).done, undefined);
  // It was pressed on what is no longer there.
  await assert.rejects(lena.press(entry.done), { status: 409 });
  await assert.rejects(lena.read(["MyGroups", "Offers"]), { status: 403 });
  await assert.rejects(lena.press({}), /did not come from the server/);
});

test("a stream says when the person may no longer listen, and stops asking", async () => {
  const heard = listening(await client("gone"), ["MyCourses"]);
  await heard.until(({ now }) => now);
  run("user", file, "remove", "gone");
  await heard.until(({ statuses }) => statuses.at(-1) === "closed");
  assert.equal(heard.errors.at(-1).status, 401);
});

test("a page that was built for another api is told, and a lost connection comes back", async () => {
  let calls = 0;
  const told = [];
  const fake = async () => {
    calls += 1;
    const contract = calls === 1 ? CONTRACT : "another";
    return new Response(`retry: 20\ndata: ${JSON.stringify({ contract, user: null, data: {} })}\n\n`, { headers: { "content-type": "text/event-stream" } });
  };
  const made = new SkimraClient({ fetch: fake, onContractMismatch: (...both) => told.push(both) });
  const heard = listening(made, ["Offers"]);
  await heard.until(({ now }) => now?.contractMismatch);
  heard.stream.close();
  assert.deepEqual(told[0], [CONTRACT, "another"]);
  assert.ok(heard.statuses.includes("reconnecting"));
});

test("the terms come with their text, and terms that cannot be read are an error", async () => {
  const answering = (terms) => new SkimraClient({ fetch: async () => Response.json({ contract: CONTRACT, user: null, terms }) }).me();
  // Not made up here: it is what the server gives for an app with terms.
  const { terms } = await (await fetch(`${walks.url}/api/me`)).json();
  assert.ok(terms.title && terms.body.length);
  assert.deepEqual((await new SkimraClient({ baseUrl: walks.url }).me()).terms, terms);
  assert.equal((await new SkimraClient({ baseUrl: app.url }).me()).terms, null);
  for (const odd of ["a text", { title: "Terms" }, { title: "Terms", body: [1] }]) await assert.rejects(answering(odd), SkimraError);
});

test("a check of a TypeScript file does not need to be told that it is one", () => {
  run("api", join(example, "courses.skim"), "--check", join(example, "src", "app", "courses.api.ts"));
});

test("whoever sent something without an account reads, changes and cancels it with the code", async () => {
  // This app has a client of its own.
  const written = join(folder, "walks.mts");
  writeFileSync(written, run("api", join(folder, "walks.skim"), "--ts"));
  const own = await import(pathToFileURL(written).href);
  // A browser says by itself which page it is.
  const asPage = (url, init) => fetch(url, { ...init, headers: { ...init.headers, origin: walks.url } });
  const made = new own.SkimraClient({ baseUrl: walks.url, fetch: asPage });
  const { data } = await made.read(["Ask"]);
  const { receipt } = await made.send(data.Ask.ask, { name: "Eva", phone: "070-1" }, { accept: true });
  const { fields, cancel } = await made.openReceipt(receipt);
  assert.deepEqual([fields.map((f) => [f.name, f.value, f.may]), cancel], [[["name", "Eva", false], ["phone", "070-1", true]], true]);
  await made.changeReceipt(receipt, { phone: "070-2" });
  assert.equal((await made.openReceipt(receipt)).fields[1].shown, "070-2");
  await made.cancelReceipt(receipt);
  await assert.rejects(made.openReceipt(receipt), { status: 401 });
});

test("a page that the server has no room for still gets what there is now, and asks again later", async () => {
  const made = [];
  // What a browser has, and Node has not.
  globalThis.EventSource = class extends EventTarget {
    static CLOSED = 2;
    constructor() {
      super();
      made.push(this);
    }
    close() {
      this.closed = true;
    }
    say(type, data) {
      this.dispatchEvent(Object.assign(new Event(type), { data }));
    }
  };
  try {
    const heard = listening(new SkimraClient(), ["Offers"]);
    const [source] = made;
    source.say("open");
    source.say("later", "1");
    assert.ok(!source.closed);
    source.say("message", JSON.stringify({ contract: CONTRACT, user: null, data: {} }));
    assert.ok(heard.now && source.closed);
    assert.equal(heard.statuses.at(-1), "reconnecting");
    heard.stream.close();
    assert.equal(made.length, 1);
  } finally {
    delete globalThis.EventSource;
  }
});
