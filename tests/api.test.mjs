// What a page of its own gets and may do through an api: node --test tests/api.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { request } from "node:http";
import { test } from "node:test";
import { running, swap } from "./people.mjs";
import { binary, state } from "./server.mjs";

const APP = `app Trips
roles Guest, Leader
terms "How we use it" { "We call you about the trip." }
data Trip {
  title: public Text
  starts: public Date
  ends: public optional Date
  meet: public optional Time
  size: public Int
  open: Bool = true
  changed by Leader
}
data Signup {
  trip: optional Trip where open
  name: Text
  phone: optional Text
  children: Int
  extra: Bool
  owner: Person = me
  state: personal Choice("New", "Accepted", "Done") = "New" steps { "New" to "Accepted" "Accepted" to "Done" }
  seen by owner, Leader
  changed by owner, Leader
  check children < 10 "Bring fewer than ten children."
  keep 90 days
}
data Request {
  name: Text
  phone: Text
  seen by Leader
  changed by Leader
  receipt may change phone and cancel
  keep 90 days
}
purpose Mine { reason "Let people handle their own signup" uses Signup.name, Signup.phone, Signup.children, Signup.extra, Signup.owner, Signup.trip, Signup.state who Guest }
purpose Lead { reason "Know who comes" uses Signup.name, Signup.owner, Signup.phone, Signup.children, Signup.extra, Signup.trip, Signup.state, Request.name, Request.phone who Leader }
purpose Ask { reason "We call you back" uses Request.name, Request.phone who Leader }
screen Calls for Lead {
  form Trip "Add trip"
  list Trip empty "None." {
    text "{title} {size}"
    button "Close" { open = false }
  }
  list Request empty "None." {
    text "{name} {phone}"
    button "Called" { remove }
  }
  list Signup empty "None." {
    text "{name} {phone} {children} {extra} {owner}"
    button "Send away" { remove }
  }
}
api Trips for Mine {
  me
  signups: list Signup where owner == me {
    name
    phone
    children
    extra
    by: owner
    state
    trip: trip.title
    starts: trip.starts
    meet: trip.meet
    size: trip.size
    if state == "New" {
      cancel: button { remove }
    }
    correct: button asks name, phone, children, extra, trip
  }
  add: form Signup
}
api Work for Lead {
  trips: list Trip as journey by starts {
    title
    ends
    huge: size * 9007199254740991
    signups: list Signup where trip == journey {
      name
      if state == "New" { accept: button { state = "Accepted" } }
      finish: button { if state == "Accepted" { state = "Done" } }
    }
  }
}
api Front who anyone {
  trips: list Trip where open by starts { title starts }
  number: count(Trip where open)
}
api Callback for Ask who anyone { ask: form Request }
`;

const anna = { trip: "1", name: "Anna", phone: "070-111", children: "2", extra: true };
const bo = { trip: null, name: "Bo", phone: null, children: 0, extra: false };

// What an api gives one person, and what they send.
function caller(at) {
  const headers = (name) => ({ origin: at.url(), cookie: name ? at.cookie(name) : "" });
  const get = async (name, path) => {
    const answer = await fetch(at.url() + path, { headers: headers(name) });
    return { status: answer.status, ...(await answer.json()) };
  };
  const send = async (name, body, extra = {}) => {
    const answer = await fetch(`${at.url()}/api`, { method: "POST", headers: { ...headers(name), ...extra }, body: JSON.stringify(body) });
    const text = await answer.text();
    return { status: answer.status, ...(text ? JSON.parse(text) : {}) };
  };
  return { get, send, data: async (name, of) => (await get(name, `/api?of=${of}`)).data?.[of] };
}

// An open stream, and what has come on it.
function listen(at, name, path) {
  const came = { messages: [], text: "", status: 0, ended: false };
  const sent = request(at.url() + path, { headers: { cookie: name ? at.cookie(name) : "" } }, (response) => {
    came.status = response.statusCode;
    response.setEncoding("utf8");
    response.on("data", (chunk) => {
      came.text += chunk;
      came.messages = [...came.text.matchAll(/^data: (\{.*\})\n\n/gm)].map((m) => JSON.parse(m[1]));
    });
    response.on("end", () => (came.ended = true));
    response.on("error", () => (came.ended = true));
  });
  sent.on("error", () => {});
  sent.end();
  came.close = () => sent.destroy();
  return came;
}

async function until(what) {
  for (let i = 0; i < 200 && !what(); i++) await new Promise((done) => setTimeout(done, 25));
  assert.ok(what(), `Never happened: ${what}`);
}

async function people(at) {
  for (const [name, role] of [["anna", "Guest"], ["bo", "Guest"], ["lo", "Leader"]]) await at.add(name, role);
  assert.equal(await at.create("lo", "Trip", { title: "Lake", starts: "9999-05-01", ends: "", meet: "09:00", size: "7" }), "");
}

test("values are given as they are, and only the person's own", () =>
  running(APP, async (at) => {
    await people(at);
    const { get, send, data } = caller(at);
    assert.equal((await send("anna", { api: "Trips", do: "add", values: anna })).status, 204);
    assert.equal((await send("bo", { api: "Trips", do: "add", values: bo })).status, 204);

    const { status, contract, user, data: all } = await get("anna", "/api?of=Trips,Front");
    assert.equal(status, 200);
    assert.match(contract, /^[0-9a-f]{16}$/);
    assert.deepEqual(user, { name: "anna", role: "Guest", label: "Guest" });
    assert.deepEqual(Object.keys(all), ["Trips", "Front"]);
    assert.equal(all.Trips.me, "anna");
    const [mine, ...rest] = all.Trips.signups.items;
    assert.deepEqual(rest, []);
    const { correct, ...plain } = mine;
    const lake = { trip: "Lake", starts: "9999-05-01", meet: "09:00", size: 7 };
    assert.deepEqual(plain, { id: 1, name: "Anna", phone: "070-111", children: 2, extra: true, by: "anna", state: "New", ...lake, cancel: {} });
    assert.deepEqual(correct.asks.map((f) => [f.name, f.type, f.value]), [
      ["name", "Text", "Anna"], ["phone", "Text", "070-111"], ["children", "Int", 2], ["extra", "Bool", true], ["trip", "Record", "1"],
    ]);
    assert.deepEqual(correct.asks[4].choices, [{ value: "1", label: "Lake" }]);
    assert.deepEqual(all.Trips.add.fields.map((f) => f.name), ["trip", "name", "phone", "children", "extra"]);
    assert.deepEqual(all.Front, { trips: { items: [{ id: 1, title: "Lake", starts: "9999-05-01" }], more: false }, number: 1 });

    // Nothing is there, and nothing is chosen.
    const [his] = (await data("bo", "Trips")).signups.items;
    assert.deepEqual([his.phone, his.children, his.extra], [null, 0, false]);
    assert.deepEqual([his.trip, his.starts, his.meet, his.size], [null, null, null, null]);
    assert.deepEqual(his.correct.asks.map((f) => f.value), ["Bo", null, 0, false, null]);
    // What was given can be sent back as it is.
    const again = Object.fromEntries(his.correct.asks.map((f) => [f.name, f.value]));
    assert.equal((await send("bo", { api: "Trips", do: "signups.correct", id: his.id, values: again })).status, 204);
    assert.deepEqual((await data("bo", "Trips")).signups.items, [his]);

    const work = await data("lo", "Work");
    assert.deepEqual([work.trips.items[0].ends, work.trips.items[0].huge], [null, null], "A too large number is missing");
  }));

test("an api that does not exist and one for others get the same answer", () =>
  running(APP, async (at) => {
    await people(at);
    const { get, send } = caller(at);
    const same = async (name, status, ...names) => {
      const answers = [];
      for (const of of names) {
        answers.push(await get(name, `/api?of=${of}`));
        const stream = listen(at, name, `/api/events?of=${of}`);
        await until(() => stream.ended);
        assert.equal(stream.status, status);
        answers.push(JSON.parse(stream.text));
        answers.push(await send(name, { api: of, do: "trips.signups.accept", id: 1, outer: 1 }));
      }
      const messages = new Set(answers.map((a) => a.message));
      assert.equal(messages.size, 1, [...messages].join());
      for (const answer of answers) assert.ok(!answer.data && (answer.status ?? status) === status, JSON.stringify(answer));
    };
    // Calls is a screen, and never given as an api.
    await same("anna", 403, "Work", "Nothing", "Calls", "Front,Work", "", "__proto__");
    await same("", 401, "Work", "Trips", "Nothing", "Calls", "Front,Trips");
    assert.equal((await get("", "/api?of=Front")).status, 200);
    assert.equal((await get("", "/api?of=Front")).user, null);
    // A name on the way that is not there, or is no button.
    for (const path of ["nothing", "trips", "trips.title", "number", undefined, null, 4, "constructor"]) {
      assert.equal((await send("lo", { api: "Work", do: path, id: 1 })).status, 403, String(path));
    }
  }));

test("Skimra's own page and an api do not mix", () =>
  running(APP, async (at) => {
    await people(at);
    const { get, send } = caller(at);
    await send("anna", { api: "Trips", do: "add", values: anna });
    const { screens } = await at.view("lo");
    assert.deepEqual(screens.map((s) => s.name), ["Calls"]);
    assert.deepEqual((await at.view("anna")).screens, []);
    // The number of every button that is in an api. The page of Skimra never gets them.
    const code = spawnSync(binary, ["js", at.file], { encoding: "utf8" }).stdout;
    const all = code.slice(code.lastIndexOf("actions: [")).match(/^\{screen: \d+, .*/gm);
    const inApi = all.flatMap((line, action) => (line.includes(", path: ") ? [action] : []));
    assert.deepEqual([all.length, inApi.length], [7, 4]);
    for (const action of inApi) {
      for (const name of ["anna", "lo"]) assert.match(await at.act(name, action, 1), /^403/, `${name} ${action}`);
    }
    // The form for Signup is only in the api, and the one for Trip only on the screen.
    assert.match(await at.create("anna", "Signup", { ...anna }), /^400 The form does not exist/);
    assert.equal((await send("lo", { api: "Work", do: "add", values: { title: "X" } })).status, 403);
    assert.equal((await get("anna", "/api?of=Trips")).data.Trips.signups.items.length, 1);
    // Strangers send what a page for anyone has, and that is not here.
    const answer = await fetch(`${at.url()}/create`, { method: "POST", headers: { origin: at.url() }, body: JSON.stringify({ data: "Request", values: { name: "Eva", phone: "1" }, accept: true }) });
    assert.equal(answer.status, 401);
  }));

test("the server tests whose it is, the steps and the rules again", () =>
  running(APP, async (at) => {
    await people(at);
    const { send, data } = caller(at);
    const add = (values) => send("anna", { api: "Trips", do: "add", values });
    assert.equal((await add(anna)).status, 204);
    const cancel = (name, id, extra) => send(name, { api: "Trips", do: "signups.cancel", id, ...extra });
    assert.equal((await cancel("bo", 1)).status, 409, "It is somebody else's");
    for (const id of [undefined, null, "1", 1.5, 99, { id: 1 }]) assert.equal((await cancel("anna", id)).status, 409);
    assert.equal((await send("bo", { api: "Trips", do: "signups.correct", id: 1, values: { ...bo } })).status, 409);

    const many = await add({ ...anna, children: 12 });
    assert.deepEqual([many.status, many.message], [400, "Bring fewer than ten children."]);
    const empty = await add({ ...anna, name: "" });
    assert.deepEqual([empty.status, empty.field], [400, "name"]);
    for (const wrong of [{ ...anna, owner: "2" }, { ...anna, children: "many" }, { ...anna, children: 1e300 }, { ...anna, extra: "yes" }, { ...anna, trip: 9 }, { ...anna, name: { a: 1 } }, { ...anna, name: [1] }, null, "text", undefined]) {
      assert.equal((await add(wrong)).status, 400, JSON.stringify(wrong));
    }

    const step = (name, extra) => send("lo", { api: "Work", do: `trips.signups.${name}`, id: 1, outer: 1, ...extra });
    assert.equal((await step("accept", { outer: null })).status, 409, "The list around is needed");
    assert.equal((await step("finish")).status, 204);
    assert.equal((await data("anna", "Trips")).signups.items[0].state, "New", "It had not come so far");
    assert.equal((await step("accept")).status, 204);
    assert.equal((await step("accept")).status, 409, "The button is gone");
    assert.equal((await cancel("anna", 1)).status, 409);
    assert.ok(!("cancel" in (await data("anna", "Trips")).signups.items[0]));
    assert.equal((await step("finish")).status, 204);
    assert.equal((await data("anna", "Trips")).signups.items[0].state, "Done");
  }));

test("another website cannot send anything", () =>
  running(APP, async (at) => {
    await people(at);
    const { send } = caller(at);
    for (const origin of ["https://example.com", "null", ""]) {
      assert.equal((await send("anna", { api: "Trips", do: "add", values: anna }, { origin })).status, 403);
    }
    const read = await fetch(`${at.url()}/api?of=Front`, { headers: { origin: "https://example.com" } });
    assert.equal(read.headers.get("access-control-allow-origin"), null);
    assert.match(read.headers.get("cache-control"), /no-store/);
    assert.equal((await fetch(`${at.url()}/api?of=Front`, { method: "PUT", headers: { origin: at.url() } })).status, 404);
  }));

test("somebody without an account sends a form, accepts the terms and gets a receipt once", () =>
  running(APP, async (at) => {
    await people(at);
    const { get, send, data } = caller(at);
    const me = await get("", "/api/me");
    assert.deepEqual([me.status, me.user, me.terms.title], [200, null, "How we use it"]);
    assert.deepEqual((await get("anna", "/api/me")).user, { name: "anna", role: "Guest", label: "Guest" });
    const { ask } = await data("", "Callback");
    assert.equal(ask.reason, "We call you back");
    const values = { name: "Eva", phone: "070-222" };
    assert.deepEqual(await send("", { api: "Callback", do: "ask", values }), { status: 400, message: "Accept the terms first." });
    const { status, receipt } = await send("", { api: "Callback", do: "ask", values, accept: true });
    assert.equal(status, 200);
    const opened = await fetch(`${at.url()}/receipt`, { method: "POST", headers: { origin: at.url() }, body: JSON.stringify({ code: receipt }) });
    assert.equal((await opened.json()).fields[0].value, "Eva");
    assert.ok((await at.page("lo")).includes("070-222"));
    assert.ok(!JSON.stringify(await get("", "/api?of=Callback,Front")).includes("Eva"));
    // The same limit as for a page for anyone.
    const long = await send("", { api: "Callback", do: "ask", values: { name: "x".repeat(2000), phone: "1" }, accept: true });
    assert.equal(long.status, 400);
    // A page of its own knows no version. Skimra's page says one, and an old one is refused.
    const held = async (path, more = {}) => {
      const answer = await fetch(at.url() + path, { method: "POST", headers: { origin: at.url() }, body: JSON.stringify({ code: receipt, ...more }) });
      return answer.status;
    };
    assert.equal(await held("/receipt/change", { values: { phone: "070-333" }, version: "old" }), 409);
    assert.equal(await held("/receipt/change", { values: { phone: 70333 } }), 400);
    assert.equal(await held("/receipt/change", { values: { phone: "070-333" } }), 204);
    assert.equal(await held("/receipt/change", { values: { phone: "070-444", name: "Mallory" } }), 400);
    const now = await at.page("lo");
    assert.ok(now.includes("070-333") && now.includes("Eva") && !now.includes("Mallory"));
    assert.equal(await held("/receipt/cancel"), 204);
    assert.equal(await held("/receipt/cancel"), 401);
    let last;
    for (let i = 0; i < 101 && last !== 429; i++) last = (await send("", { api: "Callback", do: "ask", values, accept: true })).status;
    assert.equal(last, 429);
  }));

test("a stream sends all of it again, to each their own, and ends when they may no longer have it", () =>
  running(APP, async (at) => {
    await people(at);
    const { send } = caller(at);
    const streams = Object.fromEntries(["anna", "bo"].map((name) => [name, listen(at, name, "/api/events?of=Trips,Front")]));
    streams.nobody = listen(at, "", "/api/events?of=Front");
    const all = Object.values(streams);
    await until(() => all.every((s) => s.messages.length));
    for (const [name, values] of [["anna", anna], ["bo", { ...bo, name: "Bosse" }]]) await send(name, { api: "Trips", do: "add", values });
    const own = (stream) => stream.messages.at(-1).data.Trips.signups.items.map((i) => i.name);
    await until(() => own(streams.anna).length && own(streams.bo).length);
    assert.deepEqual([own(streams.anna), own(streams.bo)], [["Anna"], ["Bosse"]]);
    assert.deepEqual(all.slice(0, 2).map((s) => s.messages.at(-1).user.name), ["anna", "bo"]);
    assert.ok(!streams.anna.text.includes("Bosse") && !streams.bo.text.includes("070-111"));
    assert.ok(!/Anna|Bosse|070/.test(streams.nobody.text));
    // The page of Skimra that is open at the same time is not told through the api either.
    assert.ok(!JSON.stringify(await at.view("anna")).includes("signups"));
    await fetch(`${at.url()}/logout`, { method: "POST", headers: { origin: at.url(), cookie: at.cookie("anna") }, body: "{}" });
    await until(() => streams.anna.ended);
    assert.equal((await caller(at).get("anna", "/api?of=Trips")).status, 401);
    at.user("remove", "bo");
    await until(() => streams.bo.ended);
    assert.equal(streams.nobody.ended, false);
    for (const stream of all) stream.close();
  }));

test("many who ask at once get each their own", () =>
  running(APP, async (at) => {
    await people(at);
    const { get, send } = caller(at);
    await send("anna", { api: "Trips", do: "add", values: anna });
    await send("bo", { api: "Trips", do: "add", values: bo });
    const names = Array.from({ length: 60 }, (_, i) => ["anna", "bo"][i % 2]);
    const answers = await Promise.all(names.map((name) => get(name, "/api?of=Trips")));
    for (const [i, { data, user }] of answers.entries()) {
      assert.equal(user.name, names[i]);
      assert.deepEqual([data.Trips.me, data.Trips.signups.items.map((item) => item.by)], [names[i], [names[i]]]);
    }
  }));

test("the limits are those of a page", () =>
  running(APP, async (at) => {
    await people(at);
    const { get, send, data } = caller(at);
    for (let i = 0; i < 104; i++) {
      assert.equal((await send("anna", { api: "Trips", do: "add", values: { ...anna, name: `Anna ${i}` } })).status, 204);
    }
    const first = (await data("anna", "Trips")).signups;
    assert.deepEqual([first.items.length, first.more], [100, true]);
    for (const show of [101, 300, 100000]) {
      const { signups } = (await get("anna", `/api?of=Trips&show=${show}`)).data.Trips;
      assert.deepEqual([signups.items.length, signups.more], [104, false]);
    }
    for (const show of ["-4", "x", ""]) assert.equal((await get("anna", `/api?of=Trips&show=${show}`)).status, 200, show);

    // One person may have so many open, and the next is told what there is now and to come back later.
    const streams = Array.from({ length: 20 }, () => listen(at, "anna", "/api/events?of=Trips"));
    await until(() => streams.every((s) => s.messages.length));
    const more = listen(at, "anna", "/api/events?of=Trips");
    await until(() => more.ended);
    assert.match(more.text, /event: later/);
    assert.equal(more.messages.length, 1);
    for (const stream of streams) stream.close();
  }));

test("what there is to choose from cannot fill the server when it is repeated", () =>
  running(APP, async (at) => {
    await people(at);
    const { get, send } = caller(at);
    const title = "A very long name of a trip that somebody has written ".repeat(4).slice(0, 199);
    for (let i = 0; i < 400; i += 20) {
      await Promise.all(Array.from({ length: 20 }, () => at.create("lo", "Trip", { title, starts: "9999-05-01", ends: "", meet: "", size: "7" })));
    }
    for (let i = 0; i < 100; i++) await send("anna", { api: "Trips", do: "add", values: anna });
    const answer = await fetch(`${at.url()}/api?of=Trips`, { headers: { cookie: at.cookie("anna") } });
    const text = await answer.text();
    const { signups } = JSON.parse(text).data.Trips;
    assert.ok(text.length < 5_000_000, `${text.length}`);
    assert.ok(signups.items.length < 100 && signups.more, "It says that there are more");
    assert.equal((await get("", "/api?of=Front")).status, 200);
  }));

test("the contract changes with an api and not with a screen", () =>
  running(APP, async (at) => {
    const { get } = caller(at);
    // A server that has just started may not have got the app yet.
    const contract = async () => {
      for (;;) {
        const found = await get("", "/api?of=Front").catch(() => null);
        if (found?.contract) return found.contract;
        await new Promise((next) => setTimeout(next, 20));
      }
    };
    const first = await contract();
    await at.restart(APP.replace('button "Called"', 'text "Call them" button "Called"'));
    assert.equal(await contract(), first);
    await at.restart(APP.replace("list Trip where open by starts { title starts }", "list Trip where open by starts { title }"));
    assert.notEqual(await contract(), first);
  }));

test("an app without an api, and one with only an api", async () => {
  const bare = `app Notes\ndata Note { text: public Text }\nscreen All { form Note "Add" list Note { text text } }`;
  await running(bare, async (at) => {
    const { get, send } = caller(at);
    assert.equal((await get("", "/api?of=All")).status, 403);
    assert.equal((await get("", "/api/me")).status, 404);
    assert.equal((await send("", { api: "All", do: "", values: { text: "x" } })).status, 403);
  });
  const only = `app Notes\ndata Note { text: public Text }\napi All { notes: list Note { text drop: button { remove } } add: form Note }`;
  await running(only, async (at) => {
    const { get, send, data } = caller(at);
    assert.equal((await send("", { api: "All", do: "add", values: { text: "Milk" } })).status, 204);
    assert.deepEqual((await data("", "All")).notes.items, [{ id: 1, text: "Milk", drop: {} }]);
    assert.equal((await send("", { api: "All", do: "notes.drop", id: 1 })).status, 204);
    assert.deepEqual((await get("", "/api/me")).user, null);
  });
});

test("the page that Skimra serves says nothing about a missing api", () =>
  running(APP, async (at) => {
    for (const path of ["/api/other?of=Front", "/apis?of=Front", "/api/me/x"]) {
      assert.equal((await fetch(at.url() + path)).status, 404, path);
    }
  }));

// The other lock: the server does not trust that the check has done its work.
const NOTES = `app Notes
roles Guest
data Note { body: Text owner: Person = me seen by owner changed by owner keep 90 days }
data Sign { title: public Text changed by Guest }
purpose Mine { reason "Let people keep their own notes" uses Note.body, Note.owner who Guest }
api Notes for Mine {
  notes: list Note where owner == me { body drop: button { remove } }
  add: form Note
  sign: form Sign
  signs: list Sign { title down: button { remove } }
}
`;

test("without the compiler, an api still keeps a record from others", () =>
  running(NOTES, async (at) => {
    for (const name of ["anna", "bo"]) await at.add(name, "Guest");
    const asked = (name, body) =>
      fetch(`${at.url()}/api`, { method: "POST", headers: { origin: at.url(), cookie: at.cookie(name) }, body: JSON.stringify({ api: "Notes", ...body }) });
    const given = async (name) => (await fetch(`${at.url()}/api?of=Notes`, { headers: { cookie: at.cookie(name) } })).json();
    assert.equal((await asked("anna", { do: "add", values: { body: "Secret of Anna" } })).status, 204);
    await at.bypass((code) => {
      const open = code.replaceAll(/rt\.same\([^;{}]*?rt\.self\(\)\)|\(?it\["owner"\] === rt\.self\(\)\)?/g, "true");
      assert.notEqual(open, code);
      return open.replaceAll(/, sql: \{[^}]*\}/g, "");
    });
    const seen = await given("bo");
    assert.ok(!JSON.stringify(seen).includes("Secret"), JSON.stringify(seen));
    const [{ id }] = (await given("anna")).data.Notes.notes.items;
    assert.ok((await asked("bo", { do: "notes.drop", id })).status >= 400);
    assert.equal((await given("anna")).data.Notes.notes.items.length, 1);
  }));

test("without the compiler, a stranger still presses no button in an api", () =>
  running(NOTES, async (at) => {
    await at.add("anna", "Guest");
    const asked = (name, body) =>
      fetch(`${at.url()}/api`, { method: "POST", headers: { origin: at.url(), cookie: at.cookie(name) }, body: JSON.stringify({ api: "Notes", ...body }) });
    assert.equal((await asked("anna", { do: "sign", values: { title: "Welcome" } })).status, 204);
    await at.bypass((code) => swap(code, "anyone: false", "anyone: true"));
    assert.equal((await asked("nobody", { do: "signs.down", id: 1 })).status, 401);
    const { data } = await (await fetch(`${at.url()}/api?of=Notes`, { headers: { cookie: at.cookie("anna") } })).json();
    assert.equal(data.Notes.signs.items.length, 1);
  }));

test("what is empty and what is missing are told apart, also through a link and a name", () =>
  running(
    `app Notes
data Parent { title: public Text note: Text = "" }
data Child { parent: public optional Parent phone: public optional Text level: public Choice("Low", "High") }
screen All { form Parent form Child list Parent empty "None." { text "{title} {note}" button "Empty" { note = "" } } }
api Board {
  children: list Child {
    note: parent.note
    phone
    let p = phone
    named: p
    let l = level
    step: l
  }
  add: form Child
}
`,
    async (at) => {
      const { send, data } = caller(at);
      const { version } = await state(at.url());
      await fetch(`${at.url()}/create`, { method: "POST", headers: { origin: at.url() }, body: JSON.stringify({ data: "Parent", values: { title: "One" }, version }) });
      assert.equal((await send("", { api: "Board", do: "add", values: { parent: 1, phone: null, level: "Low" } })).status, 204);
      assert.equal((await send("", { api: "Board", do: "add", values: { parent: null, phone: "070", level: "High" } })).status, 204);
      assert.equal((await send("", { api: "Board", do: "add", values: { parent: null, phone: 70, level: "High" } })).status, 400);
      const seen = (await data("", "Board")).children.items.map(({ note, phone, named, step }) => [note, phone, named, step]);
      assert.deepEqual(seen.sort((a, b) => (a[3] < b[3] ? 1 : -1)), [["", null, null, "Low"], [null, "070", "070", "High"]]);
    },
  ));
