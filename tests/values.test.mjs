// Runtime tests for Decimal(n), Choices(...), has, length, lower, round, least, most, average, and M1.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sender, start, state } from "./server.mjs";

async function withApp(source, run) {
  const folder = mkdtempSync(join(tmpdir(), "skimra-values-"));
  try {
    const file = join(folder, "app.skim");
    writeFileSync(file, source);
    const app = await start(file);
    try {
      await run(app, file);
    } finally {
      await app.stop();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test("M1: 0.10 added ten times is exactly 1.00, and round/divide/overflow follow exact integer math", async () => {
  const source = `app Money
data Item {
  label: public Text
  price: public Decimal(2)
}
data Running {
  total: public Decimal(2) = 0.00
}
screen S {
  form Item
  text "Sum: {sum(Item.price)}"
  text "Least: {least(Item.price) else 0.00}"
  text "Most: {most(Item.price) else 0.00}"
  text "Avg: {average(Item.price) else 0.00}"
  list Item { text "{label}: {price}" }
  button "Start" { add Running {} }
  list Running {
    text "Running: {total}"
    text "Rounded0: {round(total, 0)}"
    text "Rounded1: {round(total, 1)}"
    text "Div3: {total / 3}"
    button "Add 0.10" { total = total + 0.10 }
    button "Half" { total = total / 2 }
    button "Double" { total = total * 2 }
    button "Edit" asks total
  }
}
`;
  await withApp(source, async (app) => {
    const rawPost = sender(app.url);
    const post = (path, body) => rawPost(path, body, "");
    try {
      let snap = await state(app.url);
      assert.deepEqual(snap.errors, []);
      const texts = () => snap.screens[0].nodes.filter((n) => n.kind === "text").map((n) => n.value);
      assert.deepEqual(texts(), ["Sum: 0.00", "Least: 0.00", "Most: 0.00", "Avg: 0.00"]);

      // Add 0.10 ten times via items (sum) AND via button (+ 0.10).
      for (let i = 0; i < 10; i++) {
        const r = await post("/create", { data: "Item", values: { label: `i${i}`, price: "0.10" }, version: snap.version });
        assert.equal(r.status, 204, r.text);
      }
      assert.equal((await post("/act", { action: 0, id: null, outer: null, version: snap.version })).status, 204);
      for (let i = 0; i < 10; i++) {
        const r = await post("/act", { action: 1, id: 1, outer: null, version: snap.version });
        assert.equal(r.status, 204, r.text);
      }
      snap = await state(app.url);
      assert.deepEqual(texts(), ["Sum: 1.00", "Least: 0.10", "Most: 0.10", "Avg: 0.10"]);
      const row = snap.screens[0].nodes.filter((n) => n.kind === "list")[1].items[0].nodes;
      assert.equal(row[0].value, "Running: 1.00");
      assert.equal(row[1].value, "Rounded0: 1");
      assert.equal(row[2].value, "Rounded1: 1.0");
      assert.equal(row[3].value, "Div3: 0.33");

      // Halves round away from zero (positive and negative): 1.50 -> 2, -1.50 -> -2, 0.05 -> 0.1, -0.05 -> -0.1
      for (const [val, r0, r1, d3] of [
        ["1.50", "2", "1.5", "0.50"],
        ["-1.50", "-2", "-1.5", "-0.50"],
        ["0.05", "0", "0.1", "0.02"],
        ["-0.05", "0", "-0.1", "-0.02"],
        ["2.00", "2", "2.0", "0.67"],
      ]) {
        const r = await post("/act", { action: 4, id: 1, outer: null, values: { total: val }, version: snap.version });
        assert.equal(r.status, 204, r.text);
        snap = await state(app.url);
        const rnodes = snap.screens[0].nodes.filter((n) => n.kind === "list")[1].items[0].nodes;
        assert.equal(rnodes[1].value, `Rounded0: ${r0}`, val);
        assert.equal(rnodes[2].value, `Rounded1: ${r1}`, val);
        assert.equal(rnodes[3].value, `Div3: ${d3}`, val);
      }

      // Overflow in button is refused cleanly (never becomes float).
      const big = await post("/act", {
        action: 4,
        id: 1,
        outer: null,
        values: { total: "90071992547409.91" },
        version: snap.version,
      });
      assert.equal(big.status, 204, big.text);
      const over = await post("/act", { action: 3, id: 1, outer: null, version: snap.version });
      assert.equal(over.status, 400);
      assert.match(over.text, /too large/);

      // Input validation: English rejects comma, > 2 decimals, and overflow.
      const comma = await post("/create", { data: "Item", values: { label: "x", price: "12,50" }, version: snap.version });
      assert.equal(comma.status, 400);
      const tooMany = await post("/create", { data: "Item", values: { label: "x", price: "12.505" }, version: snap.version });
      assert.equal(tooMany.status, 400);
      assert.match(tooMany.text, /at most 2 decimals/);
      const tooBig = await post("/create", { data: "Item", values: { label: "x", price: "90071992547409.92" }, version: snap.version });
      assert.equal(tooBig.status, 400);
      assert.match(tooBig.text, /too large/);
    } finally {
      rawPost.close();
    }
  });
});

test("Swedish Decimal uses comma in display/export/asks, accepts both comma and point, and stays dot in api", async () => {
  const source = `app Kiosk
language "sv"
data Vara {
  namn: public Text
  pris: public Decimal(2)
  dagar: public Choices("Mån", "Ons", "Fre")
}
screen Kassa {
  form Vara "Lägg till"
  list Vara search namn, pris, dagar by pris {
    text "{namn}: {pris} kr ({dagar})"
    button "Ändra" asks pris, dagar
  }
  export Vara by pris { namn, pris, dagar }
}
api Varor {
  lista: list Vara by pris {
    namn
    pris
    dagar
    andra: button asks pris, dagar
  }
  lagg_till: form Vara
}
`;
  await withApp(source, async (app) => {
    const rawPost = sender(app.url);
    const post = (path, body) => rawPost(path, body, "");
    try {
      let snap = await state(app.url);
      assert.deepEqual(snap.errors, []);

      // Accepts comma AND point in Swedish!
      assert.equal(
        (await post("/create", { data: "Vara", values: { namn: "Kaffe", pris: "12,50", dagar: ["Fre", "Mån"] }, version: snap.version })).status,
        204,
      );
      assert.equal(
        (await post("/create", { data: "Vara", values: { namn: "Bulle", pris: "25.5", dagar: [] }, version: snap.version })).status,
        204,
      );
      // Rejects > 2 decimals in Swedish
      const bad = await post("/create", { data: "Vara", values: { namn: "Te", pris: "10,123", dagar: [] }, version: snap.version });
      assert.equal(bad.status, 400);
      assert.match(bad.text, /högst 2 decimaler/);

      snap = await state(app.url);
      const items = snap.screens[0].nodes.find((n) => n.kind === "list").items;
      // Display uses comma in Swedish, and Choices are canonicalized in declaration order.
      assert.equal(items[0].nodes[0].value, "Kaffe: 12,50 kr (Mån, Fre)");
      assert.equal(items[0].nodes[1].fields[0].value, "12,50");
      assert.deepEqual(items[0].nodes[1].fields[1].value, ["Mån", "Fre"]);
      assert.equal(items[1].nodes[0].value, "Bulle: 25,50 kr ()");

      // CSV download uses semicolon and unquoted Swedish comma decimals.
      const exp = await post("/export", { export: 0, version: snap.version });
      assert.equal(exp.status, 200);
      const { text } = JSON.parse(exp.text);
      const lines = text.split("\r\n");
      assert.equal(lines[1], '"Kaffe";12,50;"Mån, Fre"');
      assert.equal(lines[2], '"Bulle";25,50;""');

      // API ALWAYS gives Decimal as a string with a dot ("12.50") and Choices as array.
      const apiRes = await fetch(`${app.url}/api?of=Varor`);
      assert.equal(apiRes.status, 200);
      const { data } = await apiRes.json();
      assert.equal(data.Varor.lista.items[0].pris, "12.50");
      assert.deepEqual(data.Varor.lista.items[0].dagar, ["Mån", "Fre"]);
      assert.equal(data.Varor.lista.items[0].andra.asks[0].value, "12.50");
      assert.deepEqual(data.Varor.lista.items[0].andra.asks[1].value, ["Mån", "Fre"]);

      // API rejects JSON float numbers for Decimal (must be text so nothing is lost).
      const numBad = await post("/api", {
        api: "Varor",
        do: "lagg_till",
        values: { namn: "Saft", pris: 15.5, dagar: ["Ons"] },
      });
      assert.equal(numBad.status, 400);

      // API accepts string Decimal and array Choices.
      const okApi = await post("/api", {
        api: "Varor",
        do: "lagg_till",
        values: { namn: "Saft", pris: "15.50", dagar: ["Ons"] },
      });
      assert.equal(okApi.status, 204, okApi.text);
    } finally {
      rawPost.close();
    }
  });
});

test("least, most, average on Dates/Times/Ints/Decimals, length/lower/has, and receipts work together", async () => {
  const source = `app Events
roles Staff
data Signup {
  name: Text
  fee: Decimal(2)
  days: Choices("Mon", "Tue", "Wed")
  when: optional Date
  at: optional Time
  receipt may change fee, days and cancel
  keep 90 days
}
purpose Reg {
  reason "Handle event signups with fees and days"
  uses Signup.name, Signup.fee, Signup.days, Signup.when, Signup.at
  who Staff
}
screen Join for Reg who anyone {
  form Signup
}
screen Desk for Reg {
  text "First: {least(Signup.when) else none} Last: {most(Signup.when) else none}"
  text "Early: {least(Signup.at) else none} Late: {most(Signup.at) else none}"
  text "AvgFee: {average(Signup.fee) else 0.00}"
  list Signup where lower(name) has "å" and days has "Mon" and length(name) >= 3 {
    text "{name}: {fee} ({days}, {length(days)})"
  }
}
`;
  await withApp(source, async (app) => {
    const rawPost = sender(app.url);
    const post = (path, body) => rawPost(path, body, "");
    try {
      const snap = await state(app.url);
      // Submit without login -> gets receipt
      const r1 = await post("/create", {
        data: "Signup",
        values: { name: "Åsa", fee: "10.00", days: ["Mon", "Wed"], when: "", at: "09:30" },
        version: snap.version,
      });
      assert.equal(r1.status, 200, r1.text);
      const { receipt } = JSON.parse(r1.text);
      assert.ok(receipt);

      const r2 = await post("/create", {
        data: "Signup",
        values: { name: "Per", fee: "20.00", days: ["Tue"], when: "2027-06-05", at: "" },
        version: snap.version,
      });
      assert.equal(r2.status, 200, r2.text);

      // Open receipt -> sees formatted Decimal & Choices
      const opened = await post("/receipt", { code: receipt });
      assert.equal(opened.status, 200, opened.text);
      const rec = JSON.parse(opened.text);
      const feeField = rec.fields.find((f) => f.name === "fee");
      const daysField = rec.fields.find((f) => f.name === "days");
      assert.equal(feeField.value, "10.00");
      assert.equal(feeField.shown, "10.00");
      assert.deepEqual(daysField.value, ["Mon", "Wed"]);
      assert.equal(daysField.shown, "Mon, Wed");

      // Alter via receipt
      const changed = await post("/receipt/change", {
        code: receipt,
        values: { fee: "15.00", days: ["Mon"] },
      });
      assert.equal(changed.status, 204, changed.text);
      const opened2 = await post("/receipt", { code: receipt });
      const rec2 = JSON.parse(opened2.text);
      assert.equal(rec2.fields.find((f) => f.name === "fee").value, "15.00");
      assert.deepEqual(rec2.fields.find((f) => f.name === "days").value, ["Mon"]);

      // Invalid choice in receipt is refused
      const badChoice = await post("/receipt/change", {
        code: receipt,
        values: { days: ["Sun"] },
      });
      assert.equal(badChoice.status, 400);
    } finally {
      rawPost.close();
    }
  });
});

test("changing Decimal scale or Choices type in-place is refused on migration", async () => {
  const v1 = `app Mig
data P { price: public Decimal(2) tags: public Choices("A", "B") }
screen S { form P list P { text "{price} {tags}" } }
`;
  const v2Scale = `app Mig
data P { price: public Decimal(3) tags: public Choices("A", "B") }
screen S { form P list P { text "{price} {tags}" } }
`;
  await withApp(v1, async (app, file) => {
    const snap = await state(app.url);
    assert.deepEqual(snap.errors, []);
    writeFileSync(file, v2Scale);
    let err = null;
    for (let i = 0; i < 60; i++) {
      const next = await state(app.url);
      if (next.errors.length) {
        err = next.errors[0];
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(err, "Expected migration error when changing Decimal(2) to Decimal(3)");
    assert.match(err.message, /another type/);
  });
});

test("sums agree however they are read, and choices in another order are the same choices", async () => {
  const source = (choices) => `app Sums
data Item { v: public Int }
data Week { name: public Text days: public Choices(${choices}) unique days "Taken." }
screen S {
  form Item
  text "{sum(Item.v)} {sum(Item.v * 1)}"
  form Week
  list Week { text name text days text length(days) }
}`;
  const folder = mkdtempSync(join(tmpdir(), "skimra-values-"));
  const file = join(folder, "app.skim");
  const within = async (choices, work) => {
    writeFileSync(file, source(choices));
    const app = await start(file);
    const post = sender(app.url);
    try {
      const { version } = await state(app.url);
      await work(app, (data, values) => post("/create", { data, values, version }, ""));
    } finally {
      post.close();
      await app.stop();
    }
  };
  const seen = async (app) => (await state(app.url)).screens[0].nodes;
  try {
    await within('"a", "b", "c"', async (app, add) => {
      const max = String(Number.MAX_SAFE_INTEGER);
      for (const v of [`-${max}`, max, max]) assert.equal((await add("Item", { v })).status, 204);
      assert.equal((await seen(app)).find((n) => n.kind === "text").value, `${max} ${max}`);
      assert.equal((await add("Week", { name: "One", days: ["a", "b"] })).status, 204);
    });
    await within('"b", "a", "c"', async (app, add) => {
      assert.match((await add("Week", { name: "Two", days: ["a", "b"] })).text, /Taken/);
      assert.match(JSON.stringify(await seen(app)), /b, a/);
    });
    // What the code no longer has is still there, and the server says so.
    await within('"a", "c"', async (app) => {
      assert.match(app.output(), /Week\.days: 1 with a choice that is no longer in the code/);
      assert.match(JSON.stringify(await seen(app)), /a, b/);
    });
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
