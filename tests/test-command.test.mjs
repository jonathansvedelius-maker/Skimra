// skimra test, run as somebody runs it: node --test tests/test-command.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { binary } from "./server.mjs";

const APP = `app Shelf
data Book { title: public Text lent: Bool = false }
screen Shelf {
  form Book
  list Book where not lent search title by title empty "No books yet." {
    text title
    button "Lend" { lent = true log("Lent") }
  }
}
`;
const STEPS = `[
  ["add", "Book", {"title": "Emma"}],
  ["add", "Book", {"title": "Ulysses"}],
  ["search", "Shelf", "ulys"],
  ["see", "Shelf", "Ulysses"],
  ["not", "Shelf", "Emma"],
  ["search", "Shelf", ""],
  ["press", "Shelf", "Emma", "Lend"],
  ["not", "Shelf", "Emma"],
  ["log", "Lent"]
]
`;

const root = mkdtempSync(join(tmpdir(), "skimra-command-"));
const temp = join(root, "temp");
mkdirSync(temp);
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

// An app in a folder of its own, with files beside it that must be left alone.
let made = 0;
function folder(app = APP, steps = STEPS) {
  const at = join(root, `app-${made++}`);
  mkdirSync(join(at, "backups"), { recursive: true });
  const files = { "app.skim": app, "app.db": "not a database", "app.key": "not a key" };
  if (steps !== null) files["app.json"] = steps;
  for (const [name, content] of Object.entries(files)) writeFileSync(join(at, name), content);
  return { at, files };
}

// Where the command makes its own folders, so that the test can see that none is left. The variable leads to
// the key of a real app, which a trial must neither read nor make.
const realKey = join(root, "real.key");
const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp, SKIMRA_KEY: realKey };

function skimra(at, ...args) {
  const child = spawn(binary, ["test", join(at, "app.skim"), ...args], { env });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  child.stderr.on("data", (chunk) => (err += chunk));
  const ended = new Promise((done) => child.on("close", (code) => done({ code, out, err })));
  return { child, ended };
}

const run = (at, ...args) => skimra(at, ...args).ended;

function untouched({ at, files }) {
  assert.deepEqual(readdirSync(at).sort(), [...Object.keys(files), "backups"].sort());
  for (const [name, content] of Object.entries(files)) assert.equal(readFileSync(join(at, name), "utf8"), content, name);
  assert.deepEqual(readdirSync(join(at, "backups")), []);
  assert.deepEqual(readdirSync(temp), [], "A folder was left behind");
}

test("the steps beside the app pass, and nothing beside it is touched", async () => {
  const app = folder();
  const { code, out, err } = await run(app.at);
  assert.equal(code, 0, err);
  assert.match(out, /All 9 steps .*app\.json passed\./);
  assert.doesNotMatch(out, /never pressed/);
  untouched(app);
});

// J2 in docs/niche.md.
test("a label that is changed fails, and the step is named", async () => {
  const app = folder(APP.replace('"Lend"', '"Hand out"'));
  const { code, out, err } = await run(app.at);
  assert.equal(code, 1, out);
  assert.match(err, /Step 7 on line 8 differed: \["press","Shelf","Emma","Lend"\]/);
  assert.match(err, /expected: a button "Lend" on Shelf in a row with "Emma"/);
  assert.match(err, /found:[\s\S]*"Emma \| Hand out"/);
  untouched(app);
});

test("a program gets the same as JSON", async () => {
  const app = folder(APP, '[\n  ["add", "Book", {"title": "Emma"}],\n  ["see", "Shelf", "Dune"]\n]');
  const { code, out } = await run(app.at, "--json");
  assert.equal(code, 1);
  const said = JSON.parse(out);
  assert.deepEqual([said.ok, said.ran, said.step, said.line, said.run], [false, 1, 2, 3, ["see", "Shelf", "Dune"]]);
  assert.equal(said.expected, 'the screen Shelf shows "Dune"');
  assert.match(said.found, /Emma/);
  untouched(app);
});

test("a mistake in the steps file says where, and nothing is started", async () => {
  for (const [steps, wanted] of [
    ['[\n  ["visitor"],\n  ["visitor" 1]\n]', /not JSON at line 3, column 14/],
    ['[\n  ["visitor"],\n]', /not JSON at line 3, column 1/],
    ['[["visitor"]', /not JSON at line 1, column 13/],
    ['{"visitor": 1}', /must hold a list/],
    ['[\n  ["visitor"],\n\n  ["click", "Shelf"]\n]', /Step 2 on line 4: There is no step "click"/],
    ["[]", /There are no steps, so nothing would be tested/],
    // Misspelled, these would always be true.
    ['[["absent", "Shelv"]]', /The app has no screen Shelv, so it is always gone/],
    ['[["missing", "Shelv", null, "Lend"]]', /The app has no screen Shelv/],
    ['[["missing", "Shelf", null, "Lendd"]]', /The app has nothing called "Lendd", so it is always missing/],
    ['[["see", "Shelf"]]', /Step 1 on line 1: "see" takes at least 2/],
    ['[["add", "Book", "Emma"]]', /Value 2 of "add" must be an object/],
    ['[\n  ["visitor"],\n  ["later", "soon"]\n]', /Step 2 on line 3: "later" takes a time such as "30 days"/],
    ['[["later", "2099-02-30"]]', /"later" takes a time/],
    ['[["later", "2099-05-01 24:00"]]', /"later" takes a time/],
    ['[["later", "-3 days"]]', /"later" takes a time/],
    ['[\n  ["visitor"],\n  ["add", "Book", {"title": {"file": "none.png"}}]\n]', /Step 2 on line 3: The file "none\.png" cannot be read/],
    ['[["add", "Book", {"title": {"file": "backups"}}]]', /The file "backups" cannot be read/],
    ['[["add", "Book", {"title": {"file": "../other.json"}}]]', /must be in the folder of the steps/],
    ['[["add", "Book", {"title": {"file": "C:/other.json"}}]]', /must be in the folder of the steps/],
    ['[["add", "Book", {"title": {"name": "a.png"}}]]', /"title" must be a text, true, false, a list or a file/],
  ]) {
    const app = folder(APP, steps);
    const { code, err } = await run(app.at);
    assert.equal(code, 1, steps);
    assert.match(err, wanted, steps);
    untouched(app);
  }
});

test("another steps file can be named, and one that is not there is said", async () => {
  const app = folder(APP, null);
  const none = await run(app.at);
  assert.equal(none.code, 1);
  assert.match(none.err, /Cannot read .*app\.json/);
  const other = join(root, "other.json");
  writeFileSync(other, '[["add", "Book", {"title": "Emma"}]]');
  const { code, out, err } = await run(app.at, other);
  assert.equal(code, 0, err);
  assert.match(out, /1 of 1 buttons were never pressed/);
  untouched(app);
});

test("an app that is not accepted is not started", async () => {
  const app = folder("app Shelf\nscreen Shelf { text missing }\n");
  const { code, out } = await run(app.at, "--json");
  assert.equal(code, 1);
  assert.equal(JSON.parse(out).ok, false);
  assert.ok(JSON.parse(out).diagnostics.length);
  untouched(app);
});

test("stopping the command removes its folder", async () => {
  // Far more steps than there is time for, so that it is stopped in the middle of them.
  const app = folder(APP, JSON.stringify(Array(2000).fill(["later", "1 minute"])));
  const { child, ended } = skimra(app.at);
  // The database is made when the server has started, with the script watching over the folder.
  const running = () => readdirSync(temp).some((name) => existsSync(join(temp, name, "app.db")));
  for (let i = 0; i < 500 && !running(); i++) await new Promise((done) => setTimeout(done, 10));
  assert.ok(running(), "The command started no server");
  child.kill("SIGINT");
  const { code, out, err } = await ended;
  assert.notEqual(code, 0);
  assert.doesNotMatch(out + err, /steps passed|differed|All /, "It ended by itself");
  for (let i = 0; i < 300 && readdirSync(temp).length; i++) await new Promise((done) => setTimeout(done, 20));
  untouched(app);
});

const EVERYDAY = `app Club
roles Staff, Board
data Member { name: Text keep 90 days }
purpose Contact { reason "Reach the members" uses Member.name who Staff, Board }
screen Members for Contact {
  form Member
  list Member by name { text name button "Remove" who Board { remove } }
  export Member by name "Download" who Board { name }
}
`;

test("steps say what somebody may not do, and what a download holds", async () => {
  const good = `[
    ["as", "anna", "Staff"],
    ["add", "Member", {"name": "Eva"}],
    ["missing", "Members", "Eva", "Remove"],
    ["missing", "Members", null, "Download"],
    ["as", "bo", "Board"],
    ["download", "Members", "Download", "Name", "Eva"],
    ["press", "Members", "Eva", "Remove"]
  ]`;
  const app = folder(EVERYDAY, good);
  const passed = await run(app.at);
  assert.equal(passed.code, 0, passed.err);
  untouched(app);

  for (const [step, wanted] of [
    ['["missing", "Members", "Eva", "Remove"]', /expected: no "Remove" on Members/],
    ['["missing", "Members", "Nobody", "Remove"]', /expected: a row with "Nobody"/],
    ['["download", "Members", "Download", "Adam"]', /expected: the download holds "Adam"/],
    ['["search", "Members", "Eva"]', /a list that can be searched/],
  ]) {
    const other = folder(EVERYDAY, `[["as", "bo", "Board"], ["add", "Member", {"name": "Eva"}], ${step}]`);
    const { code, err } = await run(other.at);
    assert.equal(code, 1, step);
    assert.match(err, wanted, step);
    untouched(other);
  }
});

const CLINIC = `app Clinic
roles Staff, Board
data Pet { name: public Text }
data Visit { note: public Text pet: public Pet done: Bool = false }
data Bill { sum: public Text visit: public Visit }
screen Visits who Staff {
  form Pet
  form Visit
  list Visit as seen empty "No visits." {
    text note
    text pet.name
    if not done { text "Waiting" }
    button "Finish" { done = true log("Finished: {note}") }
    list Bill where visit == seen empty "No bills." {
      text sum
      button "Strike" { remove }
    }
  }
}
screen Bills who Staff, Board { form Bill }
api Given who Staff {
  visits: list Visit {
    note
    finish: button { done = true }
  }
  clear: button { log("Cleared") }
}
`;
const VISITS = [
  ["as", "anna", "Staff"],
  ["add", "Pet", { name: "Rex" }],
  ["add", "Pet", { name: "Luna" }],
  ["add", "Visit", { note: "Vaccine", pet: "Rex" }],
  ["add", "Visit", { note: 'Vaccine, said "ouch"', pet: "Rex" }],
  ["add", "Bill", { sum: "100 kr", visit: "Vaccine" }],
  ["add", "Bill", { sum: "250 kr", visit: 'Vaccine, said "ouch"' }],
];

test("a step means one row, and does not pass for something else than it says", async () => {
  const clinic = async (...steps) => {
    const app = folder(CLINIC, JSON.stringify([...VISITS, ...steps]));
    return { app, ...(await run(app.at)) };
  };
  const passed = await clinic(
    // All of what a row says goes before a part of it.
    ["press", "Visits", "Vaccine", "Finish"],
    ["log", "Finished: Vaccine"],
    ["press", "Visits", "250 kr", "Strike"],
    ["see", "Visits", "100 kr", "No bills."],
    ["do", "Given", "ouch", "visits.finish"],
    ["not", "Visits", "Waiting"],
    ["gives", "Given", '"visits":{', "ouch"],
    ["hides", "Given", "Rex"],
  );
  assert.equal(passed.code, 0, passed.err);

  const failing = [
    [/2 of them\. Write more of the row that is meant/, ["press", "Visits", "Vacc", "Finish"]],
    [/2 of them/, ["press", "Visits", null, "Finish"]],
    [/2 of them/, ["do", "Given", "Vacc", "visits.finish"]],
    // The button belongs to a bill, and no bill says this.
    [/expected: a button "Strike" on Visits in a row with "Vaccine"/, ["press", "Visits", "Vaccine", "Strike"]],
    [/"Luna" in a form or a button that asks/, ["not", "Visits", "Luna"]],
    [/expected: anna has the role Board/, ["as", "anna", "Board"]],
    [/expected: the line "log: Finished: Vaccine"/, ["press", "Visits", "Vaccine", "Finish"], ["add", "Pet", { name: "Ask" }], ["log", "Finished: Vaccine"]],
    // The name of a value is not something that is given, and a quotation mark is written in another way in JSON.
    [/expected: the api Given gives "visits"/, ["gives", "Given", "visits"]],
    [/expected: the api Given does not give/, ["hides", "Given", 'said "ouch"']],
    [/expected: a list on the way to clear, since a row is given/, ["do", "Given", "Vaccine", "clear"]],
    // What the api changed has reached the screens before the next step.
    [/shows "Waiting"/, ["do", "Given", "ouch", "visits.finish"], ["do", "Given", "Vaccine", "visits.finish"], ["see", "Visits", "Waiting"]],
  ];
  const ran = await Promise.all(failing.map(([, ...steps]) => clinic(...steps)));
  for (const [i, { code, err }] of ran.entries()) {
    const [wanted, ...steps] = failing[i];
    assert.equal(code, 1, JSON.stringify(steps));
    assert.match(err, wanted, JSON.stringify(steps));
    assert.match(err, new RegExp(`Step ${VISITS.length + steps.length} `));
  }
  for (const { app } of [passed, ...ran]) untouched(app);
});

const DIARY = `app Diary
roles Staff, Board
data Note { body: public Text day: public Date photo: public optional Image open: public Time keep 7 days after day }
screen Notes who Staff, Board {
  heading "It is {today} {now}"
  form Note
  list Note empty "Nothing." {
    text body
    if day == today { text "Today" }
    if open <= now { text "Open" }
  }
}
screen Album who Board {
  list Note empty "Nothing." {
    text body
    image photo
  }
}
`;
const NOTE = '["add", "Note", {"body": "Tea", "day": "2099-05-03", "photo": {"file": "red.png"}, "open": "09:30"}]';
const RED = readFileSync(new URL("../apps/files/lamp.png", import.meta.url));

function diary(...steps) {
  const app = folder(DIARY, `[\n${steps.join(",\n")}\n]`);
  app.files["red.png"] = RED;
  writeFileSync(join(app.at, "red.png"), RED);
  // Everything beside the app is compared as text.
  delete app.files["red.png"];
  return app;
}
const beside = (app) => {
  assert.deepEqual(readFileSync(join(app.at, "red.png")), RED);
  rmSync(join(app.at, "red.png"));
  untouched(app);
};

test("steps move the clock, and what depends on it follows", async () => {
  const app = diary(
    '["later", "2099-05-01"]',
    '["as", "anna", "Staff"]',
    NOTE,
    '["see", "Notes", "It is 2099-05-01 12:0", "Open"]',
    '["not", "Notes", "Today"]',
    // Longer than a login lasts, and past a night.
    '["later", "2 days"]',
    '["see", "Notes", "It is 2099-05-03 12:", "Today"]',
    '["later", "2099-05-04 09:29"]',
    '["not", "Notes", "Today", "Open"]',
    '["later", "2 minutes"]',
    '["see", "Notes", "Open"]',
    '["later", "3 hours"]',
    '["see", "Notes", "It is 2099-05-04 12:"]',
    // Somebody who is new after the clock has moved, and whoever was there before.
    '["as", "bo", "Board"]',
    '["see", "Notes", "Tea"]',
    '["as", "anna"]',
    '["see", "Notes", "Tea"]',
    // It is kept for seven days after its day, and not for eight.
    '["later", "2099-05-10"]',
    '["see", "Notes", "Tea"]',
    '["later", "1 day"]',
    '["see", "Notes", "Nothing."]',
  );
  const { code, err } = await run(app.at);
  assert.equal(code, 0, err);
  beside(app);

  const back = diary('["later", "2099-05-01"]', '["later", "2099-04-30"]');
  const refused = await run(back.at);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /Step 2 on line 3 differed[\s\S]*expected: a time that is still to come/);
  beside(back);
});

test("steps send a file, and say who can open it", async () => {
  const app = diary(
    '["as", "anna", "Staff"]', NOTE, '["absent", "Album"]',
    '["as", "bo", "Board"]', '["opens", "Album", "Tea", "photo"]',
    '["refuse", "Note", {"body": "Cup", "day": "2099-05-03", "photo": {"file": "app.json"}, "open": "09:30"}, "Invalid file for photo"]',
  );
  const { code, err } = await run(app.at);
  assert.equal(code, 0, err);
  beside(app);

  for (const [step, wanted] of [
    ['["missing", "Album", "Tea", "photo"]', /expected: no "photo" on Album/],
    // The address of a picture is not something that anybody sees.
    ['["see", "Album", "/"]', /expected: the screen Album shows "\/"/],
    ['["opens", "Album", "Tea", "receipt"]', /expected: a file "receipt" on Album in a row with "Tea"/],
  ]) {
    const other = diary('["as", "bo", "Board"]', NOTE, step);
    const differed = await run(other.at);
    assert.equal(differed.code, 1, step);
    assert.match(differed.err, wanted);
    beside(other);
  }
});

test("the example in the skill passes its own steps", async () => {
  const skill = readFileSync(new URL("../skills/skimra/SKILL.md", import.meta.url), "utf8").replace(/\r/g, "");
  const block = (after, kind) => skill.slice(skill.indexOf(after)).match(new RegExp("```" + kind + "\\n([\\s\\S]*?)\\n```"))[1];
  const app = folder(block("## The whole language", "skimra"), block("## Testing", "json"));
  const { code, out, err } = await run(app.at);
  assert.equal(code, 0, err);
  assert.match(out, /All 5 steps /);
  untouched(app);
});

test("the key of a real app is left alone", async () => {
  // Protected values need a key.
  const { at } = folder("app Notes\ndata Note { body: Text keep 90 days }\npurpose Care { reason \"Remember what each person needs help with\" basis \"Consent\" uses Note.body }\nscreen Notes for Care { form Note list Note empty \"None.\" { text body } }\n", '[["add", "Note", {"body": "Tea"}], ["see", "Notes", "Tea"]]');
  const { code, err } = await skimra(at).ended;
  assert.equal(code, 0, err);
  assert.ok(!existsSync(realKey));
});
