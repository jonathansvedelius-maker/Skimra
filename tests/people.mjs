// Runs an app with people who log in, and can give the server code that never passed the compiler.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { binary, loaded, page, root, start, state } from "./server.mjs";

// The same server, given code that did not have to pass the compiler.
async function startWith(code, file) {
  const child = spawn(process.execPath, [join(root, "runtime", "server.mjs"), file.replace(/skim$/, "db"), "0", "quiet"]);
  let output = "";
  child.stderr.on("data", (data) => (output += data));
  child.stdin.write(`${JSON.stringify({ code })}\n`);
  const url = await new Promise((resolve, reject) => {
    child.once("close", () => reject(new Error(output)));
    child.stdout.on("data", (data) => {
      output += data;
      const found = output.match(/http:\/\/localhost:\d+/);
      if (found) resolve(found[0]);
    });
  });
  await loaded(url);
  const stop = () => new Promise((done) => (child.once("close", done), child.kill()));
  return { url, stop, output: () => output };
}

const run = (...words) => {
  const { status, stdout, stderr } = spawnSync(binary, words, { encoding: "utf8" });
  assert.equal(status, 0, stderr + stdout);
  return stdout;
};

export async function running(source, work) {
  const folder = mkdtempSync(join(tmpdir(), "skimra-owners-"));
  const file = join(folder, "app.skim");
  writeFileSync(file, source);
  let app = await start(file);
  const cookies = new Map();
  const at = {
    file,
    url: () => app.url,
    user: (...words) => run("user", file, ...words),
    output: () => app.output(),
    async add(name, role) {
      const code = at.user("add", name, role).match(/#setup=(\S+)/)[1];
      const body = JSON.stringify({ code, password: "correct horse battery" });
      const answer = await fetch(`${app.url}/setup`, { method: "POST", headers: { origin: app.url }, body });
      cookies.set(name, answer.headers.get("set-cookie").split(";")[0]);
    },
    cookie: (name) => cookies.get(name)?.replace(/^[^=]+/, `skimra_${new URL(app.url).port}`) ?? "",
    // The port of a new server is part of the name of the cookie.
    view: (name) => state(app.url, cookies.get(name).replace(/^[^=]+/, `skimra_${new URL(app.url).port}`)),
    async post(name, path, body) {
      const { version } = await at.view(name);
      const cookie = cookies.get(name).replace(/^[^=]+/, `skimra_${new URL(app.url).port}`);
      const answer = await fetch(app.url + path, { method: "POST", headers: { origin: app.url, cookie }, body: JSON.stringify({ ...body, version }) });
      return answer.ok ? "" : `${answer.status} ${(await answer.json()).message}`;
    },
    // A page that stays open, which can search, and the file that a download gives.
    async open(name) {
      const cookie = cookies.get(name).replace(/^[^=]+/, `skimra_${new URL(app.url).port}`);
      const seen = await page(app.url, cookie);
      const send = (path, body) =>
        fetch(app.url + path, { method: "POST", headers: { origin: app.url, cookie }, body: JSON.stringify({ ...body, version: seen.state.version }) });
      const items = () => seen.state.screens.flatMap((s) => s.nodes).find((n) => n.kind === "list");
      return {
        seen,
        close: seen.close,
        download: async (id) => (await send("/export", { export: id })).json(),
        async search(text) {
          assert.equal((await send("/search", { page: seen.id, list: 0, text })).status, 204);
          while (items().search.text !== text) await seen.reach(seen.count + 1);
          return items().items.length;
        },
      };
    },
    create: (name, data, values) => at.post(name, "/create", { data, values }),
    act: (name, action, id, values) => at.post(name, "/act", { action, id, values }),
    async list(name, screen, index = 0) {
      const { screens, errors } = await at.view(name);
      assert.deepEqual(errors, []);
      return screens.find((s) => s.name === screen).nodes.filter((n) => n.kind === "list")[index].items;
    },
    // Everything that is sent to the page of one person.
    page: async (name) => JSON.stringify((await at.view(name)).screens),
    async restart(source) {
      await app.stop();
      writeFileSync(file, source);
      app = await start(file);
    },
    async bypass(change) {
      const code = change(run("js", file));
      await app.stop();
      app = await startWith(code, file);
    },
  };
  try {
    await work(at);
  } finally {
    await app.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

// Changes generated code, and fails when there was nothing to change.
export function swap(code, from, to) {
  assert.ok(code.includes(from), `Not in the code: ${from}`);
  return code.replace(from, () => to);
}
