// Starts an app without a browser. The page itself is read as `skimra test` reads it.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, read } from "../runtime/trial.mjs";

export { page, read, sender } from "../runtime/trial.mjs";

export const root = fileURLToPath(new URL("..", import.meta.url));
export const binary = join(root, "target", "release", process.platform === "win32" ? "skimra.exe" : "skimra");

export async function start(file, ...flags) {
  return arrived(launch(binary, file, ...flags));
}

export async function arrived(app) {
  await app.ready;
  await loaded(app.url);
  return app;
}

// The address is told before the app has arrived, and until then the answer is 503. One that is stopped by the
// check never arrives, so this does not wait for ever.
export async function loaded(url) {
  const starting = () => fetch(`${url}/api?of=None`).then((answer) => answer.status === 503, () => false);
  for (let left = 100; left && (await starting()); left--) await new Promise((next) => setTimeout(next, 20));
}

// What a page shows right now, read from the first message.
export async function state(url, cookie = "") {
  const stop = new AbortController();
  const response = await fetch(`${url}/events`, { headers: { cookie }, signal: stop.signal });
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of response.body) {
    text += decoder.decode(chunk, { stream: true });
    // The page can open before the app has arrived.
    text = text.replace(/data: \{"version":"[^"]*","name":null.*\n\n/, "");
    if (/data: \{.*\n\n/.test(text)) break;
  }
  stop.abort();
  return read(text.match(/data: (\{.*)\n\n/)[1]);
}

// The other name that Windows can have for a folder or a file, such as RUNNER~1. Null where there is none.
export function shortName(path) {
  if (process.platform !== "win32") return null;
  const { stdout } = spawnSync("cmd.exe", ["/d", "/c", `for %I in ("${path}") do @echo %~sI`], { encoding: "utf8", windowsVerbatimArguments: true });
  const short = stdout.trim();
  return short && short.toLowerCase() !== path.toLowerCase() ? short : null;
}
