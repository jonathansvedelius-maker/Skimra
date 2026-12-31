// Who may let others in, decided by the server: node --test tests/invites.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openAccounts } from "../runtime/accounts.mjs";
import { running } from "./people.mjs";
import { binary, start } from "./server.mjs";

const CLUB = `app Club
roles Member, Leader invites Member, Board invites Member, Leader, Board
data Note { title: public Text }
screen Notes who Member, Leader, Board {
  form Note "Add"
  list Note empty "None." { text title }
}
api Feed who Member, Leader, Board {
  notes: list Note { title }
}
`;

const REFUSED = "403 You cannot change this account.";
const PASSWORD = "correct horse battery";

// Like at.post, but with the answer, which has the code of a new link.
async function ask(at, name, input, cookie = at.cookie(name)) {
  const { version } = await at.view(name);
  const headers = { origin: at.url(), cookie };
  const response = await fetch(`${at.url()}/people`, { method: "POST", headers, body: JSON.stringify({ ...input, version }) });
  const text = await response.text();
  return { status: response.status, ...(text ? JSON.parse(text) : {}), cache: response.headers.get("cache-control") };
}

const setup = async (at, code) => {
  const response = await fetch(`${at.url()}/setup`, {
    method: "POST",
    headers: { origin: at.url() },
    body: JSON.stringify({ code, password: PASSWORD }),
  });
  return { status: response.status, cookie: response.headers.get("set-cookie")?.split(";")[0] };
};
const accounts = (at) => at.user("list").split("\n").filter(Boolean).map((line) => line.split(/\s+/).slice(0, 2).join(" "));
const listed = async (at, name) => (await at.view(name)).people?.accounts.map((a) => `${a.name} ${a.role}`);
const loggedIn = async (at, cookie) => (await (await fetch(`${at.url()}/api/me`, { headers: { cookie } })).json()).user !== null;

async function club(at) {
  for (const [name, role] of [["anna", "Member"], ["lena", "Leader"], ["carl", "Board"], ["dora", "Board"]]) await at.add(name, role);
}

test("H3: an inviter cannot make, change or reach a role that is not named, nor themselves", () =>
  running(CLUB, async (at) => {
    await club(at);
    const before = accounts(at);
    for (const input of [
      { do: "add", name: "new", role: "Board" },
      { do: "add", name: "new", role: "Leader" },
      { do: "add", name: "new", role: "Boss" },
      { do: "role", name: "carl", role: "Member" },
      { do: "link", name: "carl" },
      { do: "remove", name: "carl" },
      { do: "role", name: "anna", role: "Board" },
      { do: "role", name: "lena", role: "Member" },
      { do: "link", name: "lena" },
      { do: "remove", name: "LENA" },
      { do: "remove", name: "nobody" },
    ]) {
      const { status, message } = await ask(at, "lena", input);
      assert.equal(`${status} ${message}`, REFUSED, JSON.stringify(input));
    }
    // Board may change a Leader, and still not themselves.
    for (const input of [{ do: "role", name: "carl", role: "Member" }, { do: "link", name: "carl" }, { do: "remove", name: "Carl" }]) {
      const { status, message } = await ask(at, "carl", input);
      assert.equal(`${status} ${message}`, REFUSED, JSON.stringify(input));
    }
    assert.deepEqual(accounts(at), before);
    assert.equal((await ask(at, "anna", { do: "add", name: "new", role: "Member" })).status, 403);
    assert.equal((await ask(at, "carl", { do: "add", name: "new", role: "Member" }, "")).status, 401);
    assert.equal((await ask(at, "lena", { do: "drop", name: "anna" })).status, 403);
    assert.deepEqual(accounts(at), before);
  }));

test("only those who can be changed are listed, and the link is told once and to nobody else", () =>
  running(CLUB, async (at) => {
    await club(at);
    assert.deepEqual(await listed(at, "lena"), ["anna Member"]);
    assert.deepEqual(await listed(at, "carl"), ["anna Member", "dora Board", "lena Leader"]);
    assert.equal((await at.view("anna")).people, undefined);
    for (const word of ["dora", "carl"]) assert.ok(!JSON.stringify(await at.view("lena")).includes(word), word);

    const open = await at.open("carl");
    const made = await ask(at, "lena", { do: "add", name: "Erik", role: "Member" });
    assert.equal(made.status, 200);
    assert.equal(made.cache, "no-store");
    assert.match(made.code, /^[\w-]{43}$/);
    while (!open.seen.state.people.accounts.some((a) => a.name === "erik")) await open.seen.reach(open.seen.count + 1);
    open.close();
    for (const sent of [JSON.stringify(open.seen.state), JSON.stringify(await at.view("lena")), at.output()]) {
      assert.ok(!sent.includes(made.code), sent);
    }
    assert.equal((await ask(at, "lena", { do: "add", name: "erik", role: "Member" })).status, 409);
    assert.equal((await ask(at, "lena", { do: "add", name: "e rik", role: "Member" })).status, 400);
    const erik = await setup(at, made.code);
    assert.equal(erik.status, 204);
    assert.ok(await loggedIn(at, erik.cookie));
    assert.equal((await setup(at, made.code)).status, 400);
  }));

test("a new role and removing end the sessions, the open pages and the links", () =>
  running(CLUB, async (at) => {
    await club(at);
    // A stream that ends when the server closes it.
    const stream = async (cookie) => {
      const response = await fetch(`${at.url()}/events`, { headers: { cookie } });
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let text = "";
      const ended = (async () => {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return text;
          text += decoder.decode(value, { stream: true });
        }
      })();
      while (!text.includes("data: {")) await new Promise((done) => setTimeout(done, 20));
      return ended;
    };
    for (const act of [{ do: "role", role: "Leader" }, { do: "remove" }]) {
      const name = `person-${act.do}`;
      await at.add(name, "Member");
      const cookie = at.cookie(name);
      const open = await at.open(name);
      const ending = stream(cookie);
      await open.seen.reach(1);
      const answer = await ask(at, "carl", { ...act, name });
      assert.ok([200, 204].includes(answer.status), `${act.do}: ${answer.status}`);
      const last = (await ending).split("\n\n").filter((part) => part.includes("data: {")).at(-1);
      assert.match(last, /"login":true/, act.do);
      assert.ok(!(await loggedIn(at, cookie)), act.do);
      assert.equal((await ask(at, name, { do: "add", name: "x", role: "Member" }, cookie)).status, 401);
      open.close();
    }
    // A link that was made for a member does not become a way in as a leader.
    const { code } = await ask(at, "lena", { do: "add", name: "fia", role: "Member" });
    assert.equal((await ask(at, "carl", { do: "role", name: "fia", role: "Leader" })).status, 204);
    assert.equal((await setup(at, code)).status, 400);
    // A new link ends the one before it, as long as nobody has been in.
    const [first, second] = [await ask(at, "carl", { do: "add", name: "gus", role: "Member" }), await ask(at, "carl", { do: "link", name: "gus" })];
    assert.equal((await setup(at, first.code)).status, 400);
    assert.equal((await setup(at, second.code)).status, 204);
  }));

test("nobody gets in to an account that is in use by giving it a new link", () =>
  running(CLUB, async (at) => {
    await club(at);
    const cookie = at.cookie("anna");
    assert.equal((await ask(at, "carl", { do: "link", name: "anna" })).status, 403);
    assert.ok(await loggedIn(at, cookie));
    // Not after the operator has reset the password either, or with another role.
    at.user("reset", "anna");
    assert.equal((await ask(at, "carl", { do: "link", name: "anna" })).status, 403);
    assert.equal((await ask(at, "carl", { do: "role", name: "anna", role: "Leader" })).status, 204);
    assert.equal((await ask(at, "carl", { do: "link", name: "anna" })).status, 403);
  }));

test("an account from before this was kept counts as used, also when its password was reset", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE _users (name TEXT PRIMARY KEY, role TEXT NOT NULL, salt BLOB, hash BLOB)");
  db.exec("INSERT INTO _users VALUES ('anna', 'Member', x'00', x'00'), ('bo', 'Member', NULL, NULL)");
  assert.deepEqual(openAccounts(db).list().map(({ name, used }) => [name, used]), [["anna", 1], ["bo", 1]]);
});

test("two who press at the same time cannot leave nobody who can invite", () =>
  running(CLUB, async (at) => {
    await at.add("carl", "Board");
    await at.add("dora", "Board");
    for (const act of [{ do: "remove" }, { do: "role", role: "Member" }]) {
      const { version } = await at.view("carl");
      const press = (who, name) =>
        fetch(`${at.url()}/people`, {
          method: "POST",
          headers: { origin: at.url(), cookie: at.cookie(who) },
          body: JSON.stringify({ ...act, name, version }),
        });
      const answers = await Promise.all([press("carl", "dora"), press("dora", "carl")]);
      const winners = answers.filter((a) => a.ok);
      assert.equal(winners.length, 1, `${act.do}: ${answers.map((a) => a.status)}`);
      assert.equal(answers.find((a) => !a.ok).status, 401);
      const [winner, loser] = answers[0].ok ? ["carl", "dora"] : ["dora", "carl"];
      assert.ok(accounts(at).includes(`${winner} Board`), act.do);
      // Back to two, for the next way.
      if (act.do === "remove") await at.add(loser, "Board");
      else {
        at.user("remove", loser);
        await at.add(loser, "Board");
      }
    }
  }));

test("only so many accounts can be made in an hour, and a refused one does not count", () =>
  running(CLUB, async (at) => {
    await club(at);
    for (let n = 0; n < 5; n++) assert.equal((await ask(at, "anna", { do: "add", name: `no${n}`, role: "Member" })).status, 403);
    const { version } = await at.view("carl");
    const add = (name) =>
      fetch(`${at.url()}/people`, {
        method: "POST",
        headers: { origin: at.url(), cookie: at.cookie("carl") },
        body: JSON.stringify({ do: "add", name, role: "Member", version }),
      });
    // Nor does a name that is taken.
    for (let n = 0; n < 5; n++) assert.equal((await add("anna")).status, 409);
    for (let n = 0; n < 60; n++) assert.equal((await add(`m${n}`)).status, 200, `${n}`);
    const refused = await add("one-more");
    assert.equal(refused.status, 429);
    assert.equal((await refused.json()).message, "Too many have been created. Try again later.");
    assert.ok(!accounts(at).some((line) => line.startsWith("one-more")));
  }));

test("another website and a program with a token cannot use the page, and an app without invites has none", async () => {
  await running(CLUB, async (at) => {
    await club(at);
    const { version } = await at.view("carl");
    const headers = { origin: "http://evil.example", cookie: at.cookie("carl") };
    const body = JSON.stringify({ do: "add", name: "x", role: "Member", version });
    assert.equal((await fetch(`${at.url()}/people`, { method: "POST", headers, body })).status, 403);
  });
  await running(CLUB.replace("Leader invites Member, Board invites Member, Leader, Board", "Leader, Board"), async (at) => {
    await at.add("carl", "Board");
    assert.equal((await at.view("carl")).people, undefined);
    assert.equal((await ask(at, "carl", { do: "add", name: "x", role: "Member" })).status, 403);
  });
  // The token of a program.
  const folder = mkdtempSync(join(tmpdir(), "skimra-invites-"));
  const file = join(folder, "app.skim");
  writeFileSync(file, CLUB);
  const app = await start(file, "--tokens");
  try {
    const added = spawnSync(binary, ["user", file, "add", "carl", "Board"], { encoding: "utf8" }).stdout;
    const code = added.match(/#setup=(\S+)/)[1];
    await fetch(`${app.url}/setup`, { method: "POST", headers: { origin: app.url }, body: JSON.stringify({ code, password: PASSWORD }) });
    const login = await fetch(`${app.url}/login`, { method: "POST", body: JSON.stringify({ name: "carl", password: PASSWORD, token: true }), headers: { origin: app.url } });
    const { token } = await login.json();
    const answer = await fetch(`${app.url}/people`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ do: "add", name: "x", role: "Member" }),
    });
    assert.equal(answer.status, 403);
    // It gets the screens, but not the names of the accounts.
    const stream = await fetch(`${app.url}/events`, { headers: { authorization: `Bearer ${token}` } });
    const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
    let seen = "";
    while (!seen.includes('"screens"')) seen += (await reader.read()).value;
    await reader.cancel();
    assert.match(seen, /"user":\{/);
    assert.ok(!seen.includes('"people"'), seen);
  } finally {
    await app.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("who was given what is kept for whoever runs the app, with who did it, and for 90 days", () =>
  running(CLUB, async (at) => {
    await club(at);
    const said = () => at.user("log").trim().split("\n").map((line) => line.replace(/^\d{4}-\d\d-\d\d \d\d:\d\d  /, ""));
    const before = said();
    assert.equal(before.length, 4);
    assert.equal(before[0], "anna was added as Member, by whoever runs the app");
    const { code } = await ask(at, "carl", { do: "add", name: "eva", role: "Member" });
    await ask(at, "carl", { do: "link", name: "eva" });
    await ask(at, "carl", { do: "role", name: "eva", role: "Leader" });
    // Nothing is new, or was refused.
    await ask(at, "carl", { do: "role", name: "eva", role: "Leader" });
    assert.equal((await ask(at, "lena", { do: "remove", name: "carl" })).status, 403);
    assert.equal((await ask(at, "carl", { do: "add", name: "eva", role: "Member" })).status, 409);
    await ask(at, "carl", { do: "remove", name: "eva" });
    at.user("role", "anna", "Board");
    assert.deepEqual(said().slice(4), [
      "eva was added as Member, by carl",
      "eva, Member, got a new link to log in with, by carl",
      "eva went from Member to Leader, by carl",
      "eva was removed, and had been Leader, by carl",
      "anna went from Member to Board, by whoever runs the app",
    ]);
    // It is not for the page, and has no codes in it.
    assert.ok(!JSON.stringify(await at.view("carl")).includes("whoever runs the app"));
    const db = new DatabaseSync(at.file.replace(/skim$/, "db"), { timeout: 5000 });
    assert.ok(!JSON.stringify(db.prepare("SELECT * FROM _given").all()).includes(code));
    db.prepare("UPDATE _given SET at = ? WHERE name <> 'anna'").run(Date.now() - 91 * 24 * 60 * 60 * 1000);
    db.close();
    assert.deepEqual(said().map((line) => line.split(" ")[0]), ["anna", "anna"]);
  }));

const DAY = 24 * 60 * 60 * 1000;
// As if the role had ended a moment ago.
function over(at, name) {
  const db = new DatabaseSync(at.file.replace(/skim$/, "db"), { timeout: 5000 });
  const { changes } = db.prepare("UPDATE _users SET ends = ? WHERE name = ? AND ends IS NOT NULL").run(Date.now() - 1000, name);
  db.close();
  assert.equal(changes, 1);
}

test("a role with an end goes back to the one before, at once and on open pages too", () =>
  running(CLUB, async (at) => {
    await club(at);
    assert.match(at.user("role", "anna", "Board", "--days", "7"), /After 7 days they are Member again\./);
    assert.match(at.user("list"), /anna  Board  until \d{4}-\d\d-\d\d \d\d:\d\d, then Member/);
    assert.equal((await at.view("anna")).user.role, "Board");
    const stream = await fetch(`${at.url()}/events`, { headers: { cookie: at.cookie("anna") } });
    const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
    let seen = "";
    const sees = async (text) => {
      while (!seen.includes(text)) {
        const { value, done } = await reader.read();
        assert.ok(!done, text);
        seen += value;
      }
    };
    await sees('"role":"Board"');
    over(at, "anna");
    assert.equal((await ask(at, "anna", { do: "add", name: "eva", role: "Member" })).status, 403);
    assert.equal((await at.view("anna")).user.role, "Member");
    await sees('"role":"Member"');
    await reader.cancel();
    assert.match(at.user("log"), /anna was Board until now, and is Member again\n/);
    assert.match(at.user("log"), /anna went from Member to Board until \d{4}-\d\d-\d\d \d\d:\d\d, by whoever runs the app/);
  }));

test("an account that was added for some days is not let in after them, but is still there", () =>
  running(CLUB, async (at) => {
    await club(at);
    const code = at.user("add", "eva", "Member", "--days", "2").match(/#setup=(\S+)/)[1];
    const { cookie } = await setup(at, code);
    assert.ok(await loggedIn(at, cookie));
    over(at, "eva");
    assert.ok(!(await loggedIn(at, cookie)));
    const login = async (password) => {
      const response = await fetch(`${at.url()}/login`, { method: "POST", headers: { origin: at.url() }, body: JSON.stringify({ name: "eva", password }) });
      return `${response.status} ${await response.text()}`;
    };
    assert.match(await login(PASSWORD), /^403 .*Your access has ended/);
    // Whoever does not know the password learns nothing.
    assert.match(await login("wrong horse battery"), /^401 /);
    // Neither the old session nor a link from before is of use when they get a role again.
    const late = at.user("add", "finn", "Member", "--days", "1").match(/#setup=(\S+)/)[1];
    over(at, "finn");
    assert.notEqual((await setup(at, late)).status, 204);
    at.user("role", "finn", "Member");
    assert.notEqual((await setup(at, late)).status, 204);
    assert.match(at.user("list"), /eva  -  \(is no longer let in\)/);
    assert.match(at.user("log"), /eva was Member until now, and is no longer let in\n/);
    assert.ok(!(await listed(at, "carl")).some((line) => line.startsWith("eva")));
    at.user("role", "eva", "Member");
    assert.ok(!(await loggedIn(at, cookie)));
    assert.match(await login(PASSWORD), /^2\d\d /);
  }));

test("nothing lasts longer because of a role with an end", () => {
  const db = new DatabaseSync(":memory:");
  const accounts = openAccounts(db);
  const ends = () => db.prepare("SELECT role, ends, after FROM _users WHERE name = 'eva'").get();
  accounts.add("eva", "Member", undefined, 7);
  assert.equal(accounts.setRole("eva", "Board", undefined, 30), null);
  accounts.setRole("eva", "Member");
  assert.deepEqual({ ...ends() }, { role: "Member", ends: null, after: null });
  assert.equal(accounts.setRole("eva", "Leader", undefined, 1), "Member");
  // It goes back to the lasting one, not to the one in between.
  assert.equal(accounts.setRole("eva", "Board", undefined, 5), "Member");
  assert.ok(Math.abs(ends().ends - Date.now() - 5 * DAY) < 5000);
  for (const days of [0, -1, 1.5, 3651, NaN]) assert.throws(() => accounts.setRole("eva", "Board", undefined, days), /Say from 1/);
  // An hour that has passed counts before anybody has written it down.
  const over = Date.now() - 1000;
  db.prepare("UPDATE _users SET ends = ?").run(over);
  assert.deepEqual(accounts.list().map((one) => [one.role, one.ends, one.after]), [["Member", null, null]]);
  assert.deepEqual(accounts.people().map((one) => one.role), ["Member"]);
  accounts.settle();
  accounts.settle();
  assert.deepEqual(accounts.given().filter((one) => one.what === "ended").map((one) => [one.was, one.role, one.at]), [["Board", "Member", over]]);
  // One that was over long ago is not remembered from today.
  accounts.setRole("eva", "Board", undefined, 1);
  db.prepare("UPDATE _users SET ends = ?").run(Date.now() - 95 * DAY);
  accounts.settle();
  assert.equal(accounts.given().filter((one) => one.what === "ended").length, 1);
});

test("whoever lets people in for some days cannot give their own role away for ever", () =>
  running(CLUB, async (at) => {
    await club(at);
    at.user("role", "anna", "Board", "--days", "7");
    // Leaders let people in too, so they are not for somebody who has the role for a week.
    assert.deepEqual(await listed(at, "anna"), []);
    assert.equal((await ask(at, "anna", { do: "add", name: "eva", role: "Board" })).status, 403);
    assert.equal((await ask(at, "anna", { do: "role", name: "lena", role: "Board" })).status, 403);
    assert.equal((await ask(at, "anna", { do: "add", name: "eva", role: "Member" })).status, 200);
    assert.deepEqual(await listed(at, "anna"), ["eva Member"]);
    // The page cannot take an end away, or reach somebody who becomes more than they may see.
    at.user("add", "gus", "Member", "--days", "2");
    for (const [who, role] of [["lena", "Member"], ["carl", "Leader"], ["carl", "Member"]]) {
      assert.equal((await ask(at, who, { do: "role", name: "gus", role })).status, 204);
      assert.match(at.user("list"), new RegExp(`gus  ${role}  until .*, then not let in`));
    }
    at.user("role", "dora", "Member", "--days", "1");
    assert.ok(!(await listed(at, "lena")).some((line) => line.startsWith("dora")));
    assert.equal((await ask(at, "lena", { do: "remove", name: "dora" })).status, 403);
    // Others see until when.
    const { accounts: seen } = (await at.view("carl")).people;
    assert.match(seen.find((one) => one.name === "anna").ends, /^\d{4}-\d\d-\d\d$/);
    // Wrong words change nothing.
    for (const words of [["role", "anna", "Board", "--days"], ["role", "anna", "Board", "--days", "x"], ["reset", "anna", "--days", "7"]]) {
      const told = spawnSync(binary, ["user", at.file, ...words], { encoding: "utf8" });
      assert.notEqual(told.status, 0, words.join(" "));
    }
  }));

test("what only a role may see and do ends with it, before anybody has written it down", () =>
  running(`app Desk
roles Member, Board
data Note { title: public Text }
screen All who Member, Board { list Note { text title } }
screen Work who Board { form Note list Note { text title button "Clear" { remove } } }
api Feed who Board { notes: list Note { title } }`, async (at) => {
    await at.add("anna", "Member");
    at.user("role", "anna", "Board", "--days", "7");
    const feed = async () => (await fetch(`${at.url()}/api?of=Feed`, { headers: { cookie: at.cookie("anna") } })).status;
    assert.equal(await at.post("anna", "/create", { data: "Note", values: { title: "One" } }), "");
    const clear = (await at.list("anna", "Work"))[0].nodes.find((node) => node.value === "Clear");
    assert.equal(await feed(), 200);
    over(at, "anna");
    assert.equal(await feed(), 403);
    assert.notEqual(await at.post("anna", "/create", { data: "Note", values: { title: "Two" } }), "");
    assert.notEqual(await at.post("anna", "/act", { action: clear.action, id: clear.id, values: {} }), "");
    assert.deepEqual((await at.view("anna")).screens.map((screen) => screen.name), ["All"]);
  }));
