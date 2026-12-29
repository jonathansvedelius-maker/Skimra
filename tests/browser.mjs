// Starts an app and a real browser for the browser tests.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
export const binary = join(root, "target", "release", process.platform === "win32" ? "skimra.exe" : "skimra");
export const readExample = (name) => readFileSync(join(root, "examples", name), "utf8");
const browserPath = [
  process.env.BROWSER_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((path) => path && existsSync(path));
const folder = mkdtempSync(join(tmpdir(), "skimra-"));
export const file = join(folder, "app.skim");
export const pause = (ms) => new Promise((done) => setTimeout(done, ms));
export let page, url;
export let output = "";
let app, browser;

function start(flags = []) {
  return new Promise((resolve, reject) => {
    app = spawn(binary, ["dev", file, "--port", "0", "--no-open", ...flags]);
    const read = (chunk) => {
      output += chunk;
      const found = String(chunk).match(/http:\/\/localhost:\d+/);
      if (found) resolve(found[0]);
    };
    app.stdout.on("data", read);
    app.stderr.on("data", read);
    app.on("exit", () => reject(new Error(output)));
  });
}

async function connect() {
  browser = spawn(browserPath, ["--headless=new", "--remote-debugging-port=0", "--no-first-run", `--user-data-dir=${join(folder, "browser")}`, "about:blank"]);
  const address = await new Promise((resolve, reject) => {
    let text = "";
    browser.stderr.on("data", (chunk) => {
      text += chunk;
      const found = text.match(/ws:\/\/([^/\s]+)\/devtools\S+/);
      if (found) resolve(found[1]);
    });
    // Without this the tests wait for ever for a browser that could not start.
    browser.on("exit", () => reject(new Error(`The browser stopped: ${text}`)));
  });
  const targets = await (await fetch(`http://${address}/json`)).json();
  const socket = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((done) => socket.addEventListener("open", done));
  const waiting = new Map();
  let id = 0;
  // Each address that was gone to, which is what a browser keeps in its history.
  const visited = [];
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    const frame = message.method === "Page.frameNavigated" && message.params.frame;
    if (frame) visited.push(frame.url + (frame.urlFragment ?? ""));
    waiting.get(message.id)?.(message);
  });
  const send = (method, params = {}) =>
    new Promise((done) => {
      waiting.set(++id, done);
      socket.send(JSON.stringify({ id, method, params }));
    });
  return {
    visited,
    send,
    async run(expression) {
      const { result } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
      return result.result.value;
    },
    async until(expression) {
      // Between two pages there is nothing to look at yet.
      const there = `document.readyState !== "loading" && document.querySelector("main") !== null`;
      for (let i = 0; i < 200; i++) {
        if (await this.run(`${there} && (${expression})`)) return;
        await pause(25);
      }
      throw new Error(`Never happened: ${expression}\n${await this.run("document.body.innerText")}\n${output.slice(-2000)}`);
    },
    async shot(name, width, dark = false, media = "") {
      if (!process.env.SHOTS) return;
      await send("Emulation.setDeviceMetricsOverride", { width, height: 760, deviceScaleFactor: 1, mobile: false });
      await send("Emulation.setEmulatedMedia", { media, features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }] });
      const { result } = await send("Page.captureScreenshot");
      writeFileSync(join(process.env.SHOTS, `${name}.png`), Buffer.from(result.data, "base64"));
    },
  };
}

export const type = (name, value) => page.run(`document.querySelector('[data-field="${name}"], input[name="${name}"]').value = ${JSON.stringify(value)}`);
export const click = (label) => page.run(`[...document.querySelectorAll("button")].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
export const has = (text) => `document.querySelector("main").innerText.includes(${JSON.stringify(text)})`;

export async function open(source, ready, ...flags) {
  assert.ok(browserPath, "Found neither Chrome nor Edge. Set BROWSER_PATH.");
  writeFileSync(file, source);
  url = await start(flags);
  page = await connect();
  await page.send("Page.enable");
  await page.send("Page.navigate", { url });
  await page.until(has(ready));
}

export async function restart() {
  const closed = new Promise((done) => app.once("close", done));
  app.kill();
  await closed;
  url = await start();
}

export async function close() {
  app?.kill();
  if (browser?.pid && process.platform === "win32") spawnSync("taskkill", ["/pid", String(browser.pid), "/t", "/f"]);
  else browser?.kill();
  // Windows lets go of the files a moment after the processes have ended.
  for (let left = 150; ; left--) {
    await pause(200);
    try {
      return rmSync(folder, { recursive: true, force: true });
    } catch (error) {
      if (!left) throw error;
    }
  }
}

// Direct calls to the server, without the page.
export function post(path, body, { cookie = "", origin = url } = {}) {
  return fetch(url + path, { method: "POST", headers: { origin, cookie }, body: JSON.stringify(body) });
}

export async function view(cookie = "", space = "") {
  const stop = new AbortController();
  const response = await fetch(`${url}${space}/events`, { headers: { cookie }, signal: stop.signal });
  let text = "";
  for await (const chunk of response.body) {
    text += Buffer.from(chunk).toString("utf8");
    if (/data: .*\n\n/.test(text)) break;
  }
  stop.abort();
  return JSON.parse(text.match(/data: (.*)\n\n/)[1]);
}
