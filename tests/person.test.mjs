// All that is stored about somebody, for the day they ask: node --test tests/person.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { binary, page, sender, start } from "./server.mjs";

const APP = `app A
roles Staff, Boss
data Team { title: public Text }
data Task {
  what "What to do": Text
  by: Person = me
  helper: optional Person
  team: public optional Team
  cost "What to do": public Decimal(2)
  days: public Choices("Mon", "Tue")
  state: Choice("New", "Done") = "New" steps { "New" to "Done" }
  seen by by, helper, Staff
  changed by by, Staff
  keep 90 days
}
data Client { title: public Text owner: Person = me seen by owner, Boss changed by owner, Boss keep until removed "The boss decides when a client is over" }
data Visit { client: Client where owner == me summary: Text seen by client.owner, Boss changed by client.owner keep 90 days }
data Journal { client: Client note: Text seen by Boss changed by Boss keep 90 days }
data Report { about: Text details: Text seen by Boss changed by Boss keep 90 days }
data Memo { owner: Text = me body: Text seen by Staff changed by Staff keep 90 days }
purpose P { reason "Needed for testing" uses Task.what, Task.by, Task.helper, Memo.owner, Memo.body who Staff }
purpose Q { reason "Needed for testing" uses Client.owner, Visit.client, Visit.summary who Staff }
purpose R { reason "Needed for testing" uses Report.about, Report.details, Journal.client, Journal.note, Client.owner, Visit.client who Boss }
screen Mine for Q {
  form Client
  list Client where owner == me { text title }
  form Visit
  list Visit where client.owner == me { text summary }
}
screen Told for R { form Journal list Journal { text note text client.title } form Report list Report { text about text details } }
screen S for P {
  form Team
  form Task
  form Memo
  list Memo { text owner text body }
  list Team { text title }
  list Task {
    text cost text days text what text by text helper text state
    if team != none { text team.title }
    button "Done" { state = "Done" }
  }
}
screen Over for R { list Client { text title text owner button "Remove" { remove } } }`;

const skimra = (...words) => {
  const { status, stdout, stderr } = spawnSync(binary, words, { encoding: "utf8" });
  return { ok: status === 0, text: stdout + stderr };
};

test("skimra person writes what is stored about one person, and nothing of others' alone", async () => {
  const folder = mkdtempSync(join(tmpdir(), "skimra-person-"));
  const file = join(folder, "app.skim");
  writeFileSync(file, APP);
  const app = await start(file);
  const post = sender(app.url);
  try {
    const login = (name, role) => {
      const token = randomBytes(32).toString("base64url");
      const db = new DatabaseSync(join(folder, "app.db"), { timeout: 5000 });
      db.prepare("INSERT INTO _users (name, role) VALUES (?, ?)").run(name, role);
      db.prepare("INSERT INTO _people (name) VALUES (?)").run(name);
      db.prepare("INSERT INTO _sessions VALUES (?, ?, ?)").run(createHash("sha256").update(token).digest(), name, Date.now() + 1e9);
      db.close();
      return `skimra_${new URL(app.url).port}=${token}`;
    };
    // The server has to have made the tables of the app first.
    const made = () => {
      const db = new DatabaseSync(join(folder, "app.db"), { timeout: 5000 });
      try {
        return db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'data_Task'").get();
      } catch {
        return false;
      } finally {
        db.close();
      }
    };
    for (let i = 0; !made(); i++) {
      assert.ok(i < 100, app.output());
      await new Promise((next) => setTimeout(next, 100));
    }
    const [ann, bo, eva] = [login("ann", "Staff"), login("bo", "Staff"), login("eva", "Boss")];
    const first = await page(app.url, ann);
    const { version } = first.state;
    first.close();
    const create = async (values, cookie, data = "Task") =>
      assert.equal((await post("/create", { data, values, version }, cookie)).status, 204);
    await create({ title: "North" }, ann, "Team");
    await create({ what: "Annsecret", helper: "2", team: "1", cost: "-0.05", days: ["Tue", "Mon"] }, ann);
    await create({ what: "Boalone", helper: "", team: "", cost: "1", days: [] }, bo);
    await create({ what: "Bohelped", helper: "1", team: "", cost: "1", days: [] }, bo);
    await create({ body: "Annmemo" }, ann, "Memo");
    await create({ body: "Bomemo" }, bo, "Memo");
    await create({ title: "Annclient" }, ann, "Client");
    await create({ title: "Boclient" }, bo, "Client");
    await create({ client: "1", summary: "Annvisit" }, ann, "Visit");
    await create({ client: "2", summary: "Bovisit" }, bo, "Visit");
    await create({ about: "ann", details: "Told in confidence" }, eva, "Report");
    await create({ about: "ann", details: "bo" }, eva, "Report");
    await create({ client: "1", note: "Aboutclient" }, eva, "Journal");
    await create({ client: "2", note: "Aboutother" }, eva, "Journal");
    // Ann takes a step on a record that is only Bo's.
    assert.equal((await post("/act", { action: 0, id: 2, version }, ann)).status, 204);
    assert.equal((await post("/act", { action: 0, id: 1, version }, bo)).status, 204);

    // What was given to an earlier account with the same name is not hers.
    const given = new DatabaseSync(join(folder, "app.db"), { timeout: 5000 });
    const remember = given.prepare("INSERT INTO _given (at, person, name, what, role) VALUES (?, ?, ?, 'added', ?)");
    remember.run(Date.now(), given.prepare("SELECT id FROM _people WHERE name = 'ann'").get().id, "ann", "Staff");
    remember.run(Date.now(), 999, "ann", "Earlier");
    given.close();

    const run = skimra("person", file, "Ann");
    assert.ok(run.ok, run.text);
    // Nothing of it on the screen.
    for (const word of ["Annsecret", "Bohelped", "Boalone", "North"]) assert.ok(!run.text.includes(word), run.text);
    const name = readdirSync(folder).find((each) => each.includes(".person-"));
    assert.ok(run.text.includes(name), run.text);
    assert.ok(!name.includes("ann"), name);
    const told = JSON.parse(readFileSync(join(folder, name), "utf8"));
    assert.equal(told.account.name, "ann");
    assert.equal(told.account.role, "Staff");
    assert.deepEqual(told.permissions.map(({ what, role, by }) => [what, role, by]), [["added", "Staff", "whoever runs the app"]]);
    assert.deepEqual(told.records.map((record) => `${record.data} ${record.record}`).sort(), ["Client 1", "Memo 1", "Report 1", "Report 2", "Task 1", "Task 3", "Visit 1"]);
    // Theirs only because of what it points to.
    const visit = told.records.find((record) => record.data === "Visit");
    assert.deepEqual([visit.values.Summary, visit.foundThrough, visit.notSeenInTheApp], ["Annvisit", ["client.owner"], undefined]);
    // About them, but kept from them in the app.
    const reports = told.records.filter((record) => record.data === "Report");
    assert.deepEqual(reports.map((r) => [r.foundByName, r.notSeenInTheApp, r.namesOthers]), [[["about"], true, undefined], [["about"], true, ["Details"]]]);
    assert.match(run.text, /2 of the records are kept from them in the app/);
    assert.match(run.text, /3 of the records only have the name in a text/);
    // That there is something about their client, and not what it says.
    assert.deepEqual(told.linksToTheirs, [{ data: "Journal", record: 1, field: "Client", to: { data: "Client", record: 1 } }]);
    assert.match(run.text, /1 records point to these, and are only listed/);
    assert.match(run.text, /1 of the records are there because they may see them, and can be about somebody else/);
    assert.equal(told.account.signsInElsewhere, false);
    // Whose it is stands only in a text.
    const memo = told.records.find((record) => record.data === "Memo");
    assert.deepEqual([memo.values.Body, memo.foundByName], ["Annmemo", ["owner"]]);
    const [own, helped] = told.records.filter((record) => record.data === "Task");
    // The day that the time it is kept counts from.
    const { "Made on": counted, ...values } = own.values;
    assert.match(counted, /^\d{4}-\d\d-\d\d$/);
    assert.deepEqual(values, {
      "What to do": "Annsecret", By: "ann", Helper: "bo", Team: { data: "Team", record: 1 }, "What to do (cost)": "-0.05", Days: ["Mon", "Tue"], State: "Done",
    });
    assert.deepEqual(own.namesOthers, ["Helper", "History"]);
    assert.equal(own.history[0].became, "Done");
    assert.equal(own.history[0].by, "bo");
    assert.equal(helped.values["What to do"], "Bohelped");
    assert.deepEqual(helped.namesOthers, ["By"]);
    assert.deepEqual(told.stepsTaken.map(({ data, record }) => [data, record]), [["Task", 2]]);
    const whole = JSON.stringify(told);
    assert.ok(!whole.includes("Boalone") && !whole.includes("Bomemo") && !whole.includes("Bovisit") && !whole.includes("Aboutclient"), whole);
    assert.ok(!/salt|hash"/.test(whole), whole);
    assert.match(run.text, /3 of the records name others/);

    const none = skimra("person", file, "carl");
    assert.ok(!none.ok && none.text.includes("There is no such user."), none.text);
  } finally {
    post.close();
    await app.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
