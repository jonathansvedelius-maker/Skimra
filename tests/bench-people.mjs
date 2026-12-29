// Everyday apps with many people who have their page open while others act:
//   node tests/bench-people.mjs [app...] [people]
// Apps: courses, house, shifts (default: all). People defaults to 500.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { root, page, read } from "./server.mjs";
import { running } from "./people.mjs";

const ALL = ["courses", "house", "shifts"];
const args = process.argv.slice(2);
const countArg = args.find((a) => /^\d+$/.test(a));
const count = Number(countArg ?? 500);
const chosen = args.filter((a) => !/^\d+$/.test(a));
const unknown = chosen.filter((a) => !ALL.includes(a));
if (unknown.length) {
  console.error(`Unknown app: ${unknown.join(", ")}. Choose from: ${ALL.join(", ")}.`);
  process.exit(1);
}
const apps = chosen.length ? chosen : ALL;

const spread = (times) => {
  const sorted = times.toSorted((a, b) => a - b);
  return `median ${sorted[sorted.length >> 1].toFixed(0)} ms, slowest ${sorted.at(-1).toFixed(0)} ms`;
};
const timed = async (work) => {
  const from = performance.now();
  await work();
  return performance.now() - from;
};
const sourceOf = (name) => readFileSync(join(root, "apps", `${name}.skim`), "utf8");

// Choosing 500 passwords would take minutes, so test accounts are logged in directly in this trial's own database.
function seedUsers(at, role, total) {
  const db = new DatabaseSync(at.file.replace(/skim$/, "db"));
  const tokens = [];
  db.exec("BEGIN");
  for (let i = 0; i < total; i++) {
    const name = `person${i}`;
    db.prepare("INSERT INTO _users (name, role) VALUES (?, ?)").run(name, role);
    db.prepare("INSERT INTO _people (name) VALUES (?)").run(name);
    const token = randomBytes(32).toString("base64url");
    db.prepare("INSERT INTO _sessions VALUES (?, ?, ?)").run(
      createHash("sha256").update(token).digest(),
      name,
      Date.now() + 3_600_000,
    );
    tokens.push(token);
  }
  db.exec("COMMIT");
  db.close();
  const port = new URL(at.url()).port;
  return tokens.map((token) => `skimra_${port}=${token}`);
}

async function openPages(url, cookies) {
  const pages = [];
  const elapsed = await timed(async () => {
    for (const cookie of cookies) pages.push(await page(url, cookie));
  });
  console.log(`${pages.length} pages open after ${(elapsed / 1000).toFixed(2)} s`);
  return pages;
}

async function post(url, path, body, cookie = "") {
  const headers = cookie ? { origin: url, cookie } : { origin: url };
  const answer = await fetch(`${url}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  return { status: answer.status, text: await answer.text() };
}

async function viewAll(url, cookie, show = 1000) {
  const stop = new AbortController();
  const response = await fetch(`${url}/events?show=${show}`, { headers: { cookie }, signal: stop.signal });
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of response.body) {
    text += decoder.decode(chunk, { stream: true });
    text = text.replace(/data: \{"version":"[^"]*","name":null.*\n\n/, "");
    if (/data: \{.*\n\n/.test(text)) break;
  }
  stop.abort();
  return read(text.match(/data: (\{.*)\n\n/)[1]);
}

function addDays(offset) {
  const at = new Date();
  const utc = Date.UTC(at.getFullYear(), at.getMonth(), at.getDate() + offset);
  return new Date(utc).toISOString().slice(0, 10);
}

async function runCourses() {
  const COURSES = 10;
  const SEATS = 20;
  console.log(`\n=== courses (${count} participants) ===`);
  await running(sourceOf("courses"), async (at) => {
    await at.add("office", "Office");
    await at.add("lena", "Leader");
    const cookies = seedUsers(at, "Participant", count);
    const leader = (await at.view("office")).screens
      .flatMap((s) => s.nodes)
      .find((n) => n.data === "Course")
      .fields.find((f) => f.name === "leader");
    for (let i = 0; i < COURSES; i++) {
      const values = {
        name: `Course ${i}`,
        leader: leader.choices.find((c) => c.label === "lena").value,
        starts: "2099-01-01",
        seats: String(SEATS),
      };
      assert.equal(await at.create("office", "Course", values), "");
    }
    const pages = await openPages(at.url(), cookies);
    try {
      const version = pages[0].state.version;
      const send = async (index) => {
        const values = { course: String((index % COURSES) + 1), wish: `wish-${index}` };
        const res = await post(at.url(), "/create", { version, data: "Entry", values }, cookies[index]);
        assert.equal(res.status, 204, res.text);
      };
      const one = Math.min(20, count);
      const alone = [];
      for (let i = 0; i < one; i++) alone.push(await timed(() => send(i)));
      console.log(`one at a time, all pages open: ${spread(alone)}`);
      const together = [];
      const all = await timed(() =>
        Promise.all(cookies.slice(one).map(async (_, i) => together.push(await timed(() => send(i + one))))),
      );
      if (together.length) {
        console.log(`${together.length} at once: ${spread(together)}, all done after ${(all / 1000).toFixed(2)} s`);
      }
      const mine = (seen) => seen.state.screens.find((s) => s.name === "Mine").nodes.find((n) => n.kind === "list").items;
      const settled = await timed(async () => {
        for (const seen of pages) while (!mine(seen).length) await seen.reach(seen.count + 1);
      });
      console.log(`every page shows its own entry after another ${(settled / 1000).toFixed(2)} s`);

      // Check privacy and ownership on every open page.
      for (let i = 0; i < pages.length; i++) {
        const screens = pages[i].state.screens;
        assert.deepEqual(
          screens.map((s) => s.name),
          ["Open", "Mine"],
          "participant sees unexpected screens",
        );
        const items = mine(pages[i]);
        assert.equal(items.length, 1, "somebody sees more than their own");
        assert.equal(items[0].nodes[0].value, `Course ${i % COURSES}, startar 2099-01-01`);
        const raw = JSON.stringify(screens);
        assert.ok(!raw.includes("wish-"), "personal wish leaked to participant screen");
        assert.ok(!raw.includes("person"), "participant name leaked to participant screen");
      }

      console.log(`office draws in ${(await timed(() => at.view("office"))).toFixed(0)} ms`);
      const plan = await at.list("office", "Plan");
      let totalWaiting = 0;
      for (let c = 0; c < COURSES; c++) {
        const perCourse = c < count ? Math.floor((count - 1 - c) / COURSES) + 1 : 0;
        const expectedPlaced = Math.min(SEATS, perCourse);
        const expectedWait = Math.max(0, perCourse - SEATS);
        const course = plan.find((item) => item.nodes[0].value === `Course ${c}, startar 2099-01-01`);
        assert.ok(course, `Course ${c} missing from Plan`);
        const line = JSON.stringify(course);
        assert.ok(line.includes(`${expectedPlaced} av ${SEATS}`), line.slice(0, 300));
        const entries = course.nodes.find((n) => n.kind === "list").items;
        assert.equal(entries.length, Math.min(100, perCourse), `unexpected entry count for Course ${c}`);
        const numbers = [...line.matchAll(/Nummer (\d+) i kön/g)].map((m) => Number(m[1])).sort((a, b) => a - b);
        const wanted = Array.from({ length: expectedWait }, (_, k) => k + 1);
        assert.deepEqual(numbers, wanted, `waiting line has gaps or duplicates in Course ${c}`);
        totalWaiting += numbers.length;
      }
      assert.equal(totalWaiting, Math.max(0, count - COURSES * SEATS));
      console.log(`${COURSES} courses with ${SEATS} places each, and ${totalWaiting} wait with no gaps`);
    } finally {
      for (const seen of pages) seen.close();
    }
  });
}

async function runHouse() {
  const SLOTS = ["07:00-10:00", "10:00-13:00", "13:00-16:00", "16:00-19:00", "19:00-22:00"];
  const slotOf = (n) => ({ day: addDays(1 + Math.floor(n / SLOTS.length)), slot: SLOTS[n % SLOTS.length] });
  console.log(`\n=== house (${count} residents) ===`);
  await running(sourceOf("house"), async (at) => {
    await at.add("board", "Board");
    const cookies = seedUsers(at, "Resident", count);
    const pages = await openPages(at.url(), cookies);
    try {
      const version = pages[0].state.version;
      const fault = await post(
        at.url(),
        "/create",
        { version, data: "Fault", values: { title: "secret-fault-0", place: "Basement", phone: "555-0100" } },
        cookies[0],
      );
      assert.equal(fault.status, 204, fault.text);

      const one = Math.min(20, count);
      const half = Math.max(1, Math.floor((count - one) / 2));
      const targetOf = (i) => (i < one ? slotOf(i) : slotOf(one + ((i - one) % half)));
      const won = new Array(count).fill(false);

      const book = async (index) => {
        const values = targetOf(index);
        const res = await post(at.url(), "/create", { version, data: "Laundry", values }, cookies[index]);
        if (res.status === 204) {
          won[index] = true;
          return true;
        }
        assert.equal(res.status, 400, res.text);
        assert.ok(res.text.includes("That time is already booked."), res.text);
        return false;
      };

      const alone = [];
      for (let i = 0; i < one; i++) {
        let ok;
        alone.push(await timed(async () => (ok = await book(i))));
        assert.ok(ok, "sequential booking failed");
      }
      console.log(`one at a time, all pages open: ${spread(alone)}`);

      const together = [];
      const all = await timed(() =>
        Promise.all(cookies.slice(one).map(async (_, i) => together.push(await timed(() => book(i + one))))),
      );
      const expectedBooked = one + Math.min(half, count - one);
      const booked = won.filter(Boolean).length;
      assert.equal(booked, expectedBooked, `expected ${expectedBooked} bookings, got ${booked}`);
      if (together.length) {
        console.log(
          `${together.length} at once (${booked - one} booked, ${together.length - (booked - one)} taken): ${spread(together)}, all done after ${(all / 1000).toFixed(2)} s`,
        );
      }

      const listsOf = (seen) => seen.state.screens.find((s) => s.name === "Washing").nodes.filter((n) => n.kind === "list");
      const shownTaken = Math.min(100, expectedBooked);
      const settled = await timed(async () => {
        for (let i = 0; i < pages.length; i++) {
          const seen = pages[i];
          while (listsOf(seen)[0].items.length !== (won[i] ? 1 : 0) || listsOf(seen)[1].items.length < shownTaken) {
            await seen.reach(seen.count + 1);
          }
        }
      });
      console.log(`every page updated after another ${(settled / 1000).toFixed(2)} s`);

      // Check privacy and ownership on every resident page.
      for (let i = 0; i < pages.length; i++) {
        const screens = pages[i].state.screens;
        assert.deepEqual(
          screens.map((s) => s.name),
          ["Home", "Washing", "Guests", "MyFaults"],
          "resident sees unexpected screens",
        );
        const [myTimes] = listsOf(pages[i]);
        if (won[i]) {
          assert.equal(myTimes.items.length, 1);
          const { day, slot } = targetOf(i);
          assert.equal(myTimes.items[0].nodes[0].value, `${day} ${slot}`);
        } else {
          assert.equal(myTimes.items.length, 0);
        }
        const raw = JSON.stringify(screens);
        assert.ok(!raw.includes("person"), "resident name leaked to resident screen");
        if (i === 0) assert.ok(raw.includes("secret-fault-0"), "person0 should see own fault");
        else {
          assert.ok(!raw.includes("secret-fault-0"), "fault leaked to another resident");
          assert.ok(!raw.includes("555-0100"), "phone leaked to another resident");
        }
      }

      console.log(`board draws in ${(await timed(() => at.view("board"))).toFixed(0)} ms`);
      const boardState = await viewAll(
        at.url(),
        (await fetch(`${at.url()}/login`, {
          method: "POST",
          headers: { origin: at.url() },
          body: JSON.stringify({ name: "board", password: "correct horse battery" }),
        })).headers.get("set-cookie").split(";")[0],
        1000,
      );
      const taken = boardState.screens
        .find((s) => s.name === "Washing")
        .nodes.filter((n) => n.kind === "list")[1]
        .items.map((item) => item.nodes[0].value);
      assert.equal(taken.length, expectedBooked, "board sees wrong number of laundry slots");
      assert.equal(new Set(taken).size, expectedBooked, "a laundry slot was given twice");
      const repair = JSON.stringify(boardState.screens.find((s) => s.name === "Repair"));
      assert.ok(repair.includes("secret-fault-0"), "board should see reported fault");
      console.log(`${expectedBooked} unique laundry slots booked, 0 duplicates, ${count - expectedBooked} refused`);
    } finally {
      for (const seen of pages) seen.close();
    }
  });
}

async function runShifts() {
  const SHIFTS = ["Lördag 9-12, kiosk", "Lördag 12-15, kiosk", "Söndag 10-13, parkering"];
  const LIMIT = 2;
  const CAPACITY = SHIFTS.length * LIMIT;
  console.log(`\n=== shifts (${count} visitors, no account, receipts) ===`);
  await running(sourceOf("shifts"), async (at) => {
    await at.add("board", "Board");
    const pages = await openPages(at.url(), Array(count).fill(""));
    try {
      const version = pages[0].state.version;
      const signup = async (shift, name, phone) => {
        const res = await post(at.url(), "/create", {
          version,
          data: "Signup",
          accept: true,
          values: { shift, name, phone },
        });
        if (res.status === 200) return { ok: true, receipt: JSON.parse(res.text).receipt };
        assert.equal(res.status, 400, res.text);
        assert.ok(res.text.includes("Passet är fullt"), res.text);
        return { ok: false, receipt: null };
      };

      // Stay within the 100/hour anonymous form limit: 20 sequential sign-ups (cancelled via receipt to keep shifts open) + 6 winners from the 500-way burst = 26 accepted forms.
      const one = Math.min(20, count);
      const alone = [];
      const receiptChange = [];
      for (let i = 0; i < one; i++) {
        let code;
        alone.push(
          await timed(async () => {
            const out = await signup(SHIFTS[i % SHIFTS.length], `Solo ${i}`, `070-100${i}`);
            assert.ok(out.ok, "sequential shift signup failed");
            code = out.receipt;
          }),
        );
        receiptChange.push(
          await timed(async () => {
            const changed = await post(at.url(), "/receipt/change", { version, code, values: { phone: `070-200${i}` } });
            assert.equal(changed.status, 204, changed.text);
          }),
        );
        const cancelled = await post(at.url(), "/receipt/cancel", { version, code });
        assert.equal(cancelled.status, 204, cancelled.text);
      }
      console.log(`one at a time, all pages open: signup ${spread(alone)}; receipt change ${spread(receiptChange)}`);

      // Wait until the open pages reflect all shifts being empty before the burst.
      const joinTexts = (seen) =>
        seen.state.screens
          .find((s) => s.name === "Join")
          .nodes.filter((n) => n.kind === "text")
          .map((n) => n.value);
      for (const seen of pages) {
        while (!SHIFTS.every((s) => joinTexts(seen).includes(`${s}: 2 platser kvar`))) {
          await seen.reach(seen.count + 1);
        }
      }

      const together = [];
      const winners = [];
      const all = await timed(() =>
        Promise.all(
          Array.from({ length: count }, async (_, i) => {
            const shift = SHIFTS[i % SHIFTS.length];
            const name = `Volunteer ${i}`;
            const phone = `070-9${String(i).padStart(5, "0")}`;
            let out;
            together.push(await timed(async () => (out = await signup(shift, name, phone))));
            if (out.ok) winners.push({ index: i, shift, name, phone, receipt: out.receipt });
          }),
        ),
      );
      const expectedWinners = Math.min(CAPACITY, count);
      assert.equal(winners.length, expectedWinners, `expected ${expectedWinners} winners, got ${winners.length}`);
      console.log(
        `${count} at once (${winners.length} signed up, ${count - winners.length} full): ${spread(together)}, all done after ${(all / 1000).toFixed(2)} s`,
      );

      const settled = await timed(async () => {
        for (const seen of pages) {
          while (!SHIFTS.every((s) => joinTexts(seen).includes(`${s}: Fullt`))) {
            await seen.reach(seen.count + 1);
          }
        }
      });
      console.log(`every page shows full shifts after another ${(settled / 1000).toFixed(2)} s`);

      // Check shift limits and privacy on all 500 anonymous pages.
      for (const shift of SHIFTS) {
        const inShift = winners.filter((w) => w.shift === shift);
        assert.equal(inShift.length, Math.min(LIMIT, Math.ceil(count / SHIFTS.length)), `shift over limit: ${shift}`);
      }
      for (const seen of pages) {
        const screens = seen.state.screens;
        assert.deepEqual(
          screens.map((s) => s.name),
          ["Join"],
          "anonymous visitor sees unexpected screens",
        );
        const raw = JSON.stringify(screens);
        assert.ok(!raw.includes("Volunteer "), "volunteer name leaked to anonymous page");
        assert.ok(!raw.includes("070-9"), "volunteer phone leaked to anonymous page");
        assert.ok(!raw.includes("Solo "), "cancelled volunteer name leaked");
      }

      // Check receipts: each holder sees only their own record, can change phone, wrong code is refused.
      for (const w of winners) {
        const shown = await post(at.url(), "/receipt", { code: w.receipt });
        assert.equal(shown.status, 200, shown.text);
        const body = JSON.parse(shown.text);
        const byName = Object.fromEntries(body.fields.map((f) => [f.name, f.value]));
        assert.deepEqual(byName, { shift: w.shift, name: w.name, phone: w.phone });
        assert.equal(body.cancel, true);
        const updatedPhone = `073-${String(w.index).padStart(6, "0")}`;
        const changed = await post(at.url(), "/receipt/change", { version, code: w.receipt, values: { phone: updatedPhone } });
        assert.equal(changed.status, 204, changed.text);
        w.phone = updatedPhone;
      }
      const wrong = await post(at.url(), "/receipt", { code: "AAAA-BBBB-CCCC" });
      assert.equal(wrong.status, 401, wrong.text);

      // Check Board sees all 6 winners with updated phones.
      console.log(`board draws in ${(await timed(() => at.view("board"))).toFixed(0)} ms`);
      const staff = await at.list("board", "Staff");
      assert.equal(staff.length, expectedWinners);
      const staffText = JSON.stringify(staff);
      for (const w of winners) {
        assert.ok(staffText.includes(w.name) && staffText.includes(w.phone), `missing winner ${w.name}`);
      }
      console.log(`${SHIFTS.length} shifts with ${LIMIT} places each: ${winners.length} placed, 0 over limit, receipts verified`);
    } finally {
      for (const seen of pages) seen.close();
    }
  });
}

const runners = { courses: runCourses, house: runHouse, shifts: runShifts };
for (const name of apps) await runners[name]();
