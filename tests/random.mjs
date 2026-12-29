// Uses apps the way a careless person would: random values and random buttons.
// node tests/random.mjs apps 125   or a folder with other .skim files
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { binary, page, sender, start } from "./server.mjs";

const [folder = "apps", count = "125", presses = "40"] = process.argv.slice(2);
const PASSWORD = "correct horse battery";

// The same numbers every time for the same app, so a failure can be repeated.
function dice(seed) {
  let value = [...seed].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 7);
  return (sides) => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return Math.floor((value / 2 ** 32) * sides);
  };
}

function guess(field, roll) {
  const pick = (values) => values[roll(values.length)];
  if (field.type === "Bool") return roll(2) === 1;
  if (field.choices.length) return pick(field.choices).value;
  if (field.optional && roll(3) === 0) return "";
  if (field.type === "Int") return pick(["0", "1", "2", "5", "20", "100", "-1", "9007199254740991"]);
  if (field.type === "Time") return pick(["09:30", "23:59", "00:00", "24:00", ""]);
  if (field.type === "Date") return pick(["2026-12-01", "2026-12-28", "2027-01-15", "2030-05-05", "0001-01-01", "9999-12-31"]);
  return pick(["Anna", "it's \"quoted\"", "<b>", "Åsa", "x".repeat(200), "'; DROP TABLE data_P; --", "${1}", "\u0000\n"]);
}

function buttons(nodes) {
  return nodes.flatMap((n) => {
    if (n.kind === "list") return n.items.flatMap((i) => buttons(i.nodes));
    return n.kind === "button" || n.kind === "ask" ? [n] : [];
  });
}

// An app with space has no users: one is started from the front page, and each other role gets a link.
// Random values rarely pass the rules, so the app's own steps say how to start one, when it has them.
async function startSpace(app, post, path, roles, roll) {
  const front = await page(app.url, "");
  const { version, front: { fields } } = front.state;
  front.close();
  const plan = join(folder, path.replace(/\.skim$/, ".json"));
  const planned = existsSync(plan) && JSON.parse(readFileSync(plan, "utf8")).find(([kind]) => kind === "start")?.[2];
  let response;
  // The server lets one visitor start only so many, so this does not try for ever.
  for (let attempt = 0; attempt < 30 && response?.status !== 200; attempt++) {
    const values = planned || Object.fromEntries(fields.map((f) => [f.name, guess(f, roll)]));
    response = await post("/new", { values, accept: true, version }, "");
  }
  assert.equal(response.status, 200, `Nothing could be started: ${response.text}`);
  const base = `/s/${JSON.parse(response.text).id}`;
  const entered = (answer) => answer.headers["set-cookie"][0].split(";")[0];
  const owner = entered(response);
  const cookies = [owner];
  for (const role of roles) {
    const made = await post(`${base}/code`, { role, version }, owner);
    assert.equal(made.status, 200, made.text);
    cookies.push(entered(await post(`${base}/enter`, { code: JSON.parse(made.text).code }, "")));
  }
  return { base, cookies };
}

async function use(path) {
  const roll = dice(path);
  const temp = mkdtempSync(join(tmpdir(), "skimra-random-"));
  const answers = new Map();
  try {
    const file = join(temp, "app.skim");
    copyFileSync(join(folder, path), file);
    const app = await start(file);
    try {
      const post = sender(app.url);
      const source = readFileSync(file, "utf8");
      const roles = source.match(/^roles (.+)$/m)?.[1].split(",").map((role) => role.trim().split(" ")[0]) ?? [];
      const owner = source.match(/^space \S+ who anyone as (\S+)/m)?.[1];
      let base = "";
      let cookies = [];
      if (owner) {
        ({ base, cookies } = await startSpace(app, post, path, roles.filter((role) => role !== owner), roll));
      } else {
        for (const [index, role] of roles.entries()) {
          const added = spawnSync(binary, ["user", file, "add", `user${index}`, role], { encoding: "utf8" });
          const code = added.stdout.match(/#setup=(\S+)/)?.[1];
          if (code) cookies.push((await post("/setup", { code, password: PASSWORD }, "")).headers["set-cookie"][0].split(";")[0]);
        }
      }
      if (!cookies.length) cookies.push("");
      const pages = await Promise.all(cookies.map((cookie) => page(app.url + base, cookie)));
      for (let turn = 0; turn < Number(presses); turn++) {
        const cookie = cookies[turn % cookies.length];
        const { version, screens } = pages[turn % cookies.length].state;
        const nodes = screens.flatMap((s) => s.nodes);
        const forms = nodes.filter((n) => n.kind === "form");
        const pressable = buttons(nodes);
        const values = (fields) => Object.fromEntries(fields.map((f) => [f.name, guess(f, roll)]));
        let response;
        if (forms.length && (turn < 20 || !pressable.length)) {
          const form = forms[roll(forms.length)];
          response = await post(`${base}/create`, { data: form.data, values: values(form.fields), version }, cookie);
        } else if (pressable.length) {
          const { action, id, outer, fields } = pressable[roll(pressable.length)];
          response = await post(`${base}/act`, { action, id, outer, values: values(fields), version }, cookie);
        } else continue;
        answers.set(response.status, (answers.get(response.status) ?? 0) + 1);
        if (response.status >= 500) throw new Error(response.text);
      }
      assert.ok(answers.size, "Nothing could be tried");
      // An app that ends up unable to draw says so in its state.
      for (const seen of pages) {
        assert.deepEqual(seen.state.errors, []);
        seen.close();
      }
      post.close();
      assert.ok(!app.output().includes("Internal error"), app.output());
    } catch (error) {
      error.message += ` ${error.cause?.code ?? ""}\n${app.output().split("\n").slice(-4).join("\n")}`;
      throw error;
    } finally {
      await app.stop();
    }
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  return answers;
}

const all = readdirSync(folder).filter((name) => name.endsWith(".skim"));
const step = Math.max(1, Math.floor(all.length / Number(count)));
const queue = all.filter((_, index) => index % step === 0).slice(0, Number(count));
const total = queue.length;
const sums = new Map();
let failed = 0;
async function work() {
  for (let path = queue.pop(); path; path = queue.pop()) {
    try {
      for (const [status, times] of await use(path)) sums.set(status, (sums.get(status) ?? 0) + times);
    } catch (error) {
      failed += 1;
      console.log(`${path}: ${error.message.slice(0, 400)}`);
    }
  }
}
await Promise.all(Array.from({ length: 6 }, work));
console.log(`${total} apps, ${failed} failed, answers: ${[...sums].map(([s, n]) => `${s}: ${n}`).join(", ")}`);
process.exitCode = failed ? 1 : 0;
