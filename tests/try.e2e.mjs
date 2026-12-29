// Headless browser test for try/index.html: types a mistake and sees the error and the contract.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const browserPath = [
  process.env.BROWSER_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((path) => path && existsSync(path));

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
};

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

let server, baseUrl, browser, page, folder;

async function startStatic() {
  server = createServer((req, res) => {
    const clean = (req.url ?? "/").split("?")[0];
    const target = resolve(root, clean.replace(/^\/+/, ""));
    if (!target.startsWith(root) || !existsSync(target)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.writeHead(200, { "content-type": MIME[extname(target)] ?? "application/octet-stream" });
    res.end(readFileSync(target));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
}

async function connectBrowser() {
  folder = mkdtempSync(join(tmpdir(), "skimra-try-"));
  browser = spawn(browserPath, [
    "--headless=new",
    "--remote-debugging-port=0",
    "--no-first-run",
    `--user-data-dir=${join(folder, "browser")}`,
    "about:blank",
  ]);
  const address = await new Promise((resolveAddr, reject) => {
    let text = "";
    browser.stderr.on("data", (chunk) => {
      text += chunk;
      const found = text.match(/ws:\/\/([^/\s]+)\/devtools\S+/);
      if (found) resolveAddr(found[1]);
    });
    browser.on("exit", () => reject(new Error(`Browser exited early: ${text}`)));
  });
  const targets = await (await fetch(`http://${address}/json`)).json();
  const socket = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((done) => socket.addEventListener("open", done));
  const waiting = new Map();
  let id = 0;
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    waiting.get(message.id)?.(message);
  });
  const send = (method, params = {}) =>
    new Promise((done) => {
      waiting.set(++id, done);
      socket.send(JSON.stringify({ id, method, params }));
    });
  return {
    send,
    closeSocket() {
      socket.close();
    },
    async run(expression) {
      const { result } = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
      return result.result.value;
    },
    async until(expression) {
      for (let i = 0; i < 200; i++) {
        if (await this.run(expression)) return;
        await pause(25);
      }
      throw new Error(`Never happened: ${expression}\n${await this.run("document.body.innerText")}`);
    },
    async shot(name, width, height = 900) {
      if (!process.env.SHOTS) return;
      mkdirSync(process.env.SHOTS, { recursive: true });
      await send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: width <= 500,
      });
      await pause(100);
      const { result } = await send("Page.captureScreenshot", { captureBeyondViewport: true });
      writeFileSync(join(process.env.SHOTS, `${name}.png`), Buffer.from(result.data, "base64"));
    },
  };
}

before(async () => {
  assert.ok(browserPath, "Found neither Chrome nor Edge. Set BROWSER_PATH.");
  if (!existsSync(join(root, "try", "wasm-data.js"))) {
    const built = spawnSync(process.execPath, [join(root, "try", "build.mjs")], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(built.status, 0, built.stderr || built.stdout);
  }
  await startStatic();
  page = await connectBrowser();
  await page.send("Page.enable");
  await page.send("Page.navigate", { url: `${baseUrl}/try/index.html` });
  await page.until('document.getElementById("status")?.textContent === "Accepted"');
});

after(async () => {
  server?.close();
  try {
    await page?.send("Browser.close");
  } catch {}
  page?.closeSocket();
  if (browser?.pid && process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(browser.pid), "/t", "/f"]);
  } else {
    browser?.kill();
  }
  for (let left = 50; ; left--) {
    await pause(200);
    try {
      if (folder) rmSync(folder, { recursive: true, force: true });
      return;
    } catch {
      if (!left) return;
    }
  }
});

test("shows the default example contract and says it does not run the app", async () => {
  const text = await page.run("document.body.innerText");
  assert.ok(text.includes("It does not run the app."));
  assert.ok(text.includes("nothing you type is sent anywhere"));
  const contract = await page.run('document.getElementById("contract-body").innerText');
  assert.ok(contract.includes("DayTrip"));
  assert.ok(contract.includes("Call if the bus is late"));
  assert.ok(contract.includes("Organiser, Driver"));
  assert.ok(contract.includes("Guest.number"));
  await page.shot("try-1440-ok", 1440, 960);
  await page.shot("try-390-ok", 390, 900);
});

test("CSP blocks network requests after the page loads", async () => {
  const blocked = await page.run(`
    fetch(${JSON.stringify(`${baseUrl}/try/index.html`)})
      .then(() => false)
      .catch(() => true)
  `);
  assert.equal(blocked, true, "Expected connect-src 'none' to block fetch");
});

test("typing a mistake shows the error and keeps the last accepted contract", async () => {
  await page.run(`
    const editor = document.getElementById("editor");
    editor.value += "\\nscreen Seats who anyone {\\n  list Guest { text number }\\n}\\n";
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  `);
  await page.until('document.getElementById("errors").innerText.includes("P006")');
  const errors = await page.run('document.getElementById("errors").innerText');
  const contract = await page.run('document.getElementById("contract-body").innerText');
  assert.ok(errors.includes("P006"));
  assert.ok(errors.includes("protected"));
  assert.ok(contract.includes("Last accepted version") || contract.includes("last accepted version"));
  assert.ok(contract.includes("Call if the bus is late"));
  await page.shot("try-1440-error", 1440, 960);
  await page.shot("try-390-error", 390, 900);
});

test("an api is told apart from the screens in the contract", async () => {
  await page.run('document.getElementById("reset").click()');
  await page.until('document.getElementById("status").textContent === "Accepted"');
  await page.run(`
    document.getElementById("editor").value += "\\napi Names who anyone {\\n  today\\n}\\n";
    document.getElementById("editor").dispatchEvent(new Event("input", { bubbles: true }));
  `);
  await page.until('document.querySelector("[data-screen=Names]") !== null');
  const box = await page.run('document.querySelector("[data-screen=Names]").closest(".block-list").parentElement.innerText');
  assert.match(box, /Given to a page of your own/i);
  assert.match(box, /Anyone \(no login\)/);
  await page.shot("try-1440-api", 1440, 960);
  await page.shot("try-390-api", 390, 900);
});

test("reset and switching examples update editor and contract", async () => {
  await page.run('document.getElementById("reset").click()');
  await page.until('document.getElementById("status").textContent === "Accepted"');

  await page.run(`
    const picker = document.getElementById("example");
    picker.value = "trips";
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  `);
  await page.until('document.getElementById("contract-body").innerText.includes("Trips")');
  const contract = await page.run('document.getElementById("contract-body").innerText');
  assert.ok(contract.includes("Signup.phone"));
  assert.ok(contract.includes("Trip.title"));

  await page.run('document.getElementById("mistake").click()');
  await page.until('document.getElementById("errors").innerText.includes("P006")');
});
