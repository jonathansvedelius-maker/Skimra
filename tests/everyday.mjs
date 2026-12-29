// Apps with accounts or spaces for the tests of search and export, and what a user of them can do.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { binary, page, sender, start } from "./server.mjs";

const PASSWORD = "correct horse battery";

export async function running(source, work) {
  const folder = mkdtempSync(join(tmpdir(), "skimra-everyday-"));
  const file = join(folder, "app.skim");
  writeFileSync(file, source);
  const app = await start(file);
  const post = sender(app.url);
  const pages = [];
  const entered = (response) => response.headers["set-cookie"][0].split(";")[0];
  // An open page, which can send things as whoever it belongs to.
  async function open(cookie = "", base = "") {
    const seen = await page(app.url + base, cookie);
    pages.push(seen);
    seen.cookie = cookie;
    seen.list = (index = 0) => seen.state.screens.flatMap((s) => s.nodes).filter((n) => n.kind === "list")[index];
    seen.send = async (path, body) => {
      const { status, text } = await post(base + path, { version: seen.state.version, ...body }, cookie);
      return { status, text, message: status === 204 ? null : JSON.parse(text).message };
    };
    // Waits until the page shows it, as many messages as that takes.
    seen.until = async (check) => {
      while (!check()) await seen.reach(seen.count + 1);
    };
    seen.search = async (text, list = 0, at = list) => {
      const answer = await seen.send("/search", { page: seen.id, list, text });
      if (!answer.message) await seen.until(() => seen.list(at).search.text === text);
      return answer.message;
    };
    return seen;
  }
  try {
    await work({
      app,
      file,
      post,
      open,
      entered,
      signIn(name, role) {
        const added = spawnSync(binary, ["user", file, "add", name, role], { encoding: "utf8" });
        const code = added.stdout.match(/#setup=(\S+)/)?.[1];
        assert.ok(code, added.stdout + added.stderr);
        return post("/setup", { code, password: PASSWORD }, "").then(entered);
      },
    });
  } finally {
    for (const seen of pages) seen.close();
    post.close();
    await app.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
