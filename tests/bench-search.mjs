// How long a search and a download take: node tests/bench-search.mjs [records]
// The time is from the page sending the search until it has the rows, with accounts, a purpose and encryption.
import { DatabaseSync } from "node:sqlite";
import { openSecret } from "../runtime/secret.mjs";
import { running } from "./everyday.mjs";

const count = Number(process.argv[2] ?? 5000);
const RUNS = 25;
const app = (mark, more) => `app Bench
roles Staff
data Member { name: ${mark}Text phone: ${mark}Text email: ${mark}Text note: ${mark}Text keep 90 days }
${mark ? "" : 'purpose Contact { reason "Reach the members" uses Member.name, Member.phone, Member.email, Member.note who Staff }'}
screen Members ${mark ? "who Staff" : "for Contact"} { form Member ${more} export Member { name, phone, email, note } }`;
const list = (order) => `list Member search name, phone ${order} { text name text phone text email text note }`;

const spread = (times) => {
  const sorted = times.toSorted((a, b) => a - b);
  return `median ${sorted[sorted.length >> 1].toFixed(0)} ms, slowest ${sorted.at(-1).toFixed(0)} ms`;
};

console.log(`${count} records, ${RUNS} runs each`);
for (const [kind, mark] of [["open", "public "], ["protected", ""]]) {
  for (const order of ["", "by name"]) {
    await running(app(mark, list(order)), async ({ open, signIn, file }) => {
      const page = await open(await signIn("anna", "Staff"));
      const values = (i) => ({ name: `Member ${i}`, phone: `070-${100000 + i}`, email: `m${i}@example.org`, note: "x".repeat(40) });
      await page.send("/create", { data: "Member", values: values(0) });
      // The rest are put in directly. Each value is sealed for itself, because the server remembers those it
      // has opened, and copies of one would all be found there.
      const path = file.replace(/\.skim$/, ".db");
      const db = new DatabaseSync(path);
      const vault = openSecret(db, path).vault("");
      const fields = ["name", "phone", "email", "note"];
      const kept = (each) => fields.map((name) => (mark ? each[name] : vault.seal(each[name], `member.${name}`)));
      db.exec("BEGIN");
      const add = db.prepare("INSERT INTO data_Member (name, phone, email, note) VALUES (?, ?, ?, ?)");
      for (let i = 1; i < count - 1; i++) add.run(...kept(values(i)));
      db.exec("COMMIT");
      db.close();
      await page.send("/create", { data: "Member", values: { ...values(0), name: "Zelda", phone: "1" } });
      await page.until(() => page.list().items.some((item) => item.nodes[0].value === "Zelda") || order);
      const begun = performance.now();
      await page.search("1");
      console.log(`${kind}, ${order || "newest first"}, the first search: ${(performance.now() - begun).toFixed(0)} ms`);
      for (const [what, texts] of [["few hits", ["zelda", "zeld"]], ["all hit", ["member", "membe"]]]) {
        const times = [];
        for (let run = 0; run < RUNS; run++) {
          const started = performance.now();
          await page.search(texts[run % 2]);
          times.push(performance.now() - started);
        }
        const { found, stopped } = page.list().search;
        console.log(`${kind}, ${order || "newest first"}, ${what} (${found}${stopped ? ", stopped" : ""}): ${spread(times)}`);
      }
      if (order) return;
      const times = [];
      for (let run = 0; run < 5; run++) {
        const started = performance.now();
        await page.send("/export", { export: 0 });
        times.push(performance.now() - started);
      }
      console.log(`${kind}, download: ${spread(times)}`);
    });
  }
}
