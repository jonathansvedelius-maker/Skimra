// The database and JavaScript must give the same answer to every filter.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { start, state } from "./server.mjs";

const symbols = ["==", "!=", "<", "<=", ">", ">="];
const filters = [
  ...["day", "late", "row.day", "row.late", "today", "2026-12-24", "row.day - 7", "row.late + 1"].flatMap((right) =>
    symbols.flatMap((symbol) => [`day ${symbol} ${right}`, `late ${symbol} ${right}`]),
  ),
  ...["n", "row.n", "2", "row.n - 1", "-1"].flatMap((right) => symbols.map((symbol) => `n ${symbol} ${right}`)),
  ...["late == none", "late != none", "link == none", "link != none", "link == row", "link != row", "link == row.link"],
  ...["it == row", "it != row", "done", "not done", "done == row.done", "title == row.title", "title != row.title"],
  ...["title == \"it's\"", "day <= row.day and n > row.n", "day <= row.day or late < row.late and not done"],
  // The right side is worked out once and compared in the database. The left side only JavaScript can work out.
  ...["day", "late", "row.day", "row.late"].flatMap((value) => [`day >= week(${value})`, `week(${value}) == week(row.late)`]),
  ...["day == week(row.day)", "week(late) == none", "year(day) == year(row.day)", "month(late) == month(row.late)"],
  ...["n == month(row.late) % 5", "n <= weekday(row.day)", "weekday(day) % 2 == 0", "n % 2 == row.n % 2", "n % row.n else 7 == 0"],
  ...["not (day <= row.day)", "not (late >= row.late)", "day > row.day - 7 and day <= row.day and title == row.title"],
  ...["price == row.price", "price != row.price", "price < row.price", "price <= 12.50", "price >= -1.00", "price > row.price"],
  ...["days has \"Mon\"", "days has \"Wed\"", "not days has \"Tue\"", "length(days) == 2", "length(days) > length(row.days)"],
  ...["title has \"it\"", "title has \"\"", "title has row.title", "lower(title) == lower(row.title)", "lower(title) has \"b\"", "lower(title) has \"å\""],
  ...["length(title) == length(row.title)", "length(title) >= 2"],
];
const source = `app Query
fn slow(answer: Bool) -> Bool { return answer }
data P {
  title: public Text day: public Date late: public optional Date
  n: public Int price: public Decimal(2) done: public Bool
  days: public Choices("Mon", "Tue", "Wed") link: public optional P
}
screen S {
  form P
  list P as row {
    text "{title} {day} {late} {n} {price} {done} {days}" if link != none { text link.title }
    ${filters.map((f) => `text "{count(P where ${f})} {count(P where slow(${f}))} {count(P where slow(true) and ${f})}"`).join("\n    ")}
    text "{least(P.price where price >= row.price) else 0.00} {least(P.price where slow(price >= row.price)) else 0.00}"
    text "{most(P.price where days has \"Mon\") else 0.00} {most(P.price where slow(days has \"Mon\")) else 0.00}"
    text "{average(P.price where length(title) >= 2) else 0.00} {average(P.price where slow(length(title) >= 2)) else 0.00}"
  }
}
`;

const orders = ["day, n", "day down, n", "late, n down", "late down, title, n", "title, late", "title down, day down", "done, late, n", "done down, title"];
const sorting = `app Sorting
fn slow(answer: Bool) -> Bool { return answer }
data P { title: public Text day: public Date late: public optional Date n: public Int done: public Bool secret: Text keep 90 days }
purpose W { reason "Needed for testing" uses P.secret }
screen S for W {
  form P
  ${orders.map((o) => `list P by ${o} { text n text title } list P where slow(true) by ${o} { text n text title }`).join("\n  ")}
  list P by secret, n down { text n } list P where slow(true) by secret, n down { text n }
}
`;

test("a list sorted by several fields has the same order from the database, from JavaScript and from people", async () => {
  const folder = mkdtempSync(join(tmpdir(), "skimra-query-"));
  try {
    const file = join(folder, "app.skim");
    writeFileSync(file, sorting);
    const app = await start(file);
    try {
      // More than the page shows, so that both ways of finding the first ones are used.
      const { version } = await state(app.url);
      const pick = (values, i) => values[i % values.length];
      const records = Array.from({ length: 230 }, (_, i) => ({
        id: i + 1, title: pick(["a", "Å", "b2", "b10", "B2"], i * 7), day: pick(["2026-01-02", "2025-12-31", "2026-01-01"], i),
        late: pick(["", "2026-05-01", "2026-04-01"], i >> 1), n: (i * 37) % 11, done: i % 3 === 0, secret: pick(["z", "ö", "a"], i),
      }));
      for (const { id, n, ...rest } of records) {
        const body = JSON.stringify({ data: "P", values: { ...rest, n: String(n) }, version });
        const response = await fetch(`${app.url}/create`, { method: "POST", headers: { origin: app.url }, body });
        assert.equal(response.status, 204, `${id}: ${await response.text()}`);
      }
      const { screens, errors } = await state(app.url);
      assert.deepEqual(errors, []);
      const lists = screens[0].nodes.filter((node) => node.kind === "list").map((list) => list.items.map((item) => item.id));
      const collator = new Intl.Collator("en", { numeric: true });
      const texts = ["title", "secret"];
      for (const [index, order] of [...orders, "secret, n down"].entries()) {
        const by = order.split(", ").map((part) => part.split(" "));
        const wanted = [...records].sort((a, b) => {
          for (const [field, down] of by) {
            if (field === "late" && !a.late !== !b.late) return a.late ? -1 : 1;
            const found = texts.includes(field) ? collator.compare(a[field], b[field]) : Number(a[field] > b[field]) - Number(a[field] < b[field]);
            if (found) return down ? -found : found;
          }
          return b.id - a.id;
        });
        const first = wanted.slice(0, 100).map((record) => record.id);
        assert.deepEqual(lists[index * 2], first, `by ${order}`);
        assert.deepEqual(lists[index * 2 + 1], first, `by ${order}, in JavaScript`);
      }
    } finally {
      await app.stop();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("a filter gives the same answer in the database and in JavaScript", async () => {
  const folder = mkdtempSync(join(tmpdir(), "skimra-query-"));
  try {
    const file = join(folder, "app.skim");
    writeFileSync(file, source);
    const app = await start(file);
    try {
      const records = [
        ["it's", "2026-12-20", "", "1", "12.50", true, ["Mon", "Wed"], ""],
        ["b", "2026-12-24", "2026-12-20", "2", "0.10", false, ["Mon"], "1"],
        ["B", "2026-12-24", "2027-01-01", "2", "12.50", true, ["Tue", "Wed"], "1"],
        ["it's", "2027-01-01", "", "-1", "-1.00", false, [], "2"],
        ["Åsa", "0001-01-08", "0001-01-08", "0", "3.33", false, ["Mon", "Tue"], ""],
      ];
      for (const [title, day, late, n, price, done, days, link] of records) {
        const { version } = await state(app.url);
        const values = { title, day, late, n, price, done, days, link };
        const response = await fetch(`${app.url}/create`, {
          method: "POST",
          headers: { origin: app.url },
          body: JSON.stringify({ data: "P", values, version }),
        });
        assert.equal(response.status, 204, `${JSON.stringify(values)}: ${await response.text()}`);
      }
      const { screens, errors } = await state(app.url);
      assert.deepEqual(errors, []);
      const { items } = screens[0].nodes.find((n) => n.kind === "list");
      assert.equal(items.length, records.length);
      const hits = new Set();
      for (const { nodes } of items) {
        const aggs = nodes.slice(-3).map((n) => n.value.split(" "));
        for (const [fast, slow] of aggs) assert.equal(fast, slow, `aggregate mismatch for ${nodes[0].value}`);
        const answers = nodes.slice(-(filters.length + 3), -3).map((n) => n.value.split(" "));
        answers.forEach(([fast, slow, mixed], index) => {
          assert.equal(fast, slow, `${filters[index]} for ${nodes[0].value}`);
          assert.equal(mixed, slow, `${filters[index]} for ${nodes[0].value}`);
          if (Number(fast) > 0) hits.add(index);
        });
      }
      // Filters that never match prove little, so most of them must.
      assert.ok(hits.size > filters.length * 0.8, `Only ${hits.size} of ${filters.length} ever match`);
    } finally {
      await app.stop();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
