// Benchmark: node tests/bench.mjs
// Seeds a temp database and reports median/p95 (ms) at 100, 10_000 and 100_000 records.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const binary = join(root, "target", "release", process.platform === "win32" ? "skimra.exe" : "skimra");
const template = readFileSync(join(root, "examples", "helpdesk.skim"), "utf8");
const PASSWORD = "correct horse battery";
const OPEN_COUNT = 50;

const SIZES = [
  { total: 100, warmup: 3, runs: 15 },
  { total: 10_000, warmup: 2, runs: 9 },
  { total: 100_000, warmup: 1, runs: 5 },
];

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
  return { median, p95 };
}

function fmt(n) {
  return n >= 100 ? n.toFixed(0) : n.toFixed(1);
}

function pair({ median, p95 }) {
  return `${fmt(median)}/${fmt(p95)}`.padStart(13);
}

function startServer(file) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ["dev", file, "--port", "0", "--no-open"]);
    let output = "";
    const onData = (chunk) => {
      output += chunk;
      const match = output.match(/http:\/\/localhost:(\d+)/);
      if (match) {
        child.stdout.off("data", onData);
        child.stderr.off("data", onData);
        resolve({ child, port: Number(match[1]) });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => reject(new Error(`skimra exited (${code}): ${output}`)));
  });
}

async function stopServer(proc) {
  if (!proc) return;
  const closed = new Promise((done) => proc.child.once("close", done));
  proc.child.kill();
  await closed;
}

function addUser(file, name, role) {
  const result = spawnSync(binary, ["user", file, "add", name, role], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stdout + result.stderr);
  return (result.stdout + result.stderr).match(/#setup=(\S+)/)[1];
}

async function setupToken(port, code) {
  const origin = `http://localhost:${port}`;
  const res = await fetch(`${origin}/setup`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ code, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`setup failed: ${res.status} ${await res.text()}`);
  const header = res.headers.get("set-cookie") ?? "";
  return header.split(";")[0].split("=")[1];
}

function connectSSE(port, token) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        hostname: "127.0.0.1",
        port,
        path: "/events",
        headers: {
          host: `localhost:${port}`,
          cookie: `skimra_${port}=${token}`,
        },
      },
      (res) => {
        res.setEncoding("utf8");
        let chunks = [];
        let tail = "";
        let lastPayload = "";
        const waiters = [];

        const client = {
          get lastPayload() {
            return lastPayload;
          },
          next() {
            return new Promise((done) => waiters.push(done));
          },
          close() {
            req.destroy();
            res.destroy();
          },
        };

        res.on("data", (chunk) => {
          const check = tail + chunk;
          if (!check.includes("\n\n")) {
            chunks.push(chunk);
            tail = chunk.slice(-1);
            return;
          }
          chunks.push(chunk);
          const buf = chunks.join("");
          chunks = [];
          let pos = 0;
          let end;
          while ((end = buf.indexOf("\n\n", pos)) !== -1) {
            const frame = buf.slice(pos, end);
            pos = end + 2;
            const dataIdx = frame.indexOf("data: ");
            if (dataIdx !== -1) {
              const lineEnd = frame.indexOf("\n", dataIdx);
              const payload = lineEnd === -1 ? frame.slice(dataIdx + 6) : frame.slice(dataIdx + 6, lineEnd);
              const at = performance.now();
              lastPayload = payload;
              const waiter = waiters.shift();
              if (waiter) waiter({ payload, bytes: Buffer.byteLength(payload, "utf8"), at });
            }
          }
          const rest = buf.slice(pos);
          if (rest) {
            chunks.push(rest);
            tail = rest.slice(-1);
          } else {
            tail = "";
          }
        });

        client.next().then((first) => resolve({ client, first }));
      },
    );
    req.on("error", reject);
  });
}

const agent = new http.Agent({ keepAlive: true });

function post(port, token, path, body) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: "POST",
        agent,
        headers: {
          host: `localhost:${port}`,
          origin: `http://localhost:${port}`,
          cookie: `skimra_${port}=${token}`,
          "content-type": "application/json",
          "content-length": payload.length,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          if (res.statusCode >= 200 && res.statusCode < 300) resolve();
          else reject(new Error(`POST ${path} failed: ${res.statusCode} ${Buffer.concat(chunks).toString("utf8")}`));
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

function seedDatabase(dbPath, total) {
  const db = new DatabaseSync(dbPath);
  db.exec('DELETE FROM "data_Ticket"');
  db.exec("BEGIN IMMEDIATE");
  const insert = db.prepare('INSERT INTO "data_Ticket" ("title", "name", "done") VALUES (?, ?, ?)');
  const openCount = Math.min(OPEN_COUNT, Math.floor(total / 2));
  const doneCount = total - openCount;
  for (let i = 1; i <= doneCount; i++) {
    insert.run(`Closed ticket ${i}`, `Customer ${i}`, 1);
  }
  for (let i = 1; i <= openCount; i++) {
    insert.run(`Open ticket ${i}`, `Caller ${i}`, 0);
  }
  db.exec("COMMIT");
  db.close();
}

async function measure(warmup, runs, fn) {
  for (let i = 0; i < warmup; i++) await fn(i, true);
  const samples = [];
  for (let i = 0; i < runs; i++) samples.push(await fn(i, false));
  return stats(samples);
}

const folder = mkdtempSync(join(tmpdir(), "skimra-bench-"));
const file = join(folder, "helpdesk.skim");
const dbPath = join(folder, "helpdesk.db");
let proc = null;
const openClients = [];

try {
  writeFileSync(file, template);
  proc = await startServer(file);
  const anna = await setupToken(proc.port, addUser(file, "anna", "Staff"));
  const carl = await setupToken(proc.port, addUser(file, "carl", "Staff"));
  const bo = await setupToken(proc.port, addUser(file, "bo", "Admin"));
  const dana = await setupToken(proc.port, addUser(file, "dana", "Admin"));
  await stopServer(proc);
  proc = null;

  console.log(`Helpdesk benchmark (${OPEN_COUNT} open, rest done; ms median/p95)`);
  console.log(
    `${"records".padStart(8)} | ${"save".padStart(13)} | ${"create".padStart(13)} | ${"act".padStart(13)} | ${"bcast 6S".padStart(13)} | ${"bcast 4S+2A".padStart(13)} | payload (S/A)`,
  );
  console.log("-".repeat(104));

  for (const { total, warmup, runs } of SIZES) {
    seedDatabase(dbPath, total);
    writeFileSync(file, template);
    proc = await startServer(file);
    const { port } = proc;

    const { client: staff, first } = await connectSSE(port, anna);
    openClients.push(staff);
    let version = JSON.parse(first.payload).version;

    // 1. File save to SSE message (1 Staff client connected; server validates all screens).
    let saveSeq = 0;
    const save = await measure(warmup, runs, async () => {
      await pause(15);
      saveSeq += 1;
      const next = staff.next();
      const start = performance.now();
      writeFileSync(file, template.replace('heading "Open tickets"', `heading "Open tickets #${saveSeq}"`));
      const msg = await next;
      version = JSON.parse(msg.payload).version;
      return msg.at - start;
    });

    // 2. Create (1 Staff client connected).
    let createSeq = 0;
    const create = await measure(warmup, runs, async () => {
      createSeq += 1;
      const next = staff.next();
      const start = performance.now();
      await post(port, anna, "/create", {
        version,
        data: "Ticket",
        values: { title: `New ticket ${createSeq}`, name: `Person ${createSeq}` },
      });
      const msg = await next;
      return msg.at - start;
    });

    const openIds = JSON.parse(staff.lastPayload)
      .screens[0].nodes.find((n) => n.kind === "list")
      .items.map((item) => item.id);
    let idCursor = 0;

    // 3. Act (1 Staff client connected).
    const act = await measure(warmup, runs, async () => {
      const id = openIds[idCursor++];
      const next = staff.next();
      const start = performance.now();
      await post(port, anna, "/act", { version, action: 0, id });
      const msg = await next;
      return msg.at - start;
    });

    // 4a. Broadcast to 6 Staff clients (3 anna + 3 carl, same role).
    const staffTokens = [anna, anna, carl, carl, carl];
    const staffGroup = [staff];
    for (const token of staffTokens) {
      const { client } = await connectSSE(port, token);
      staffGroup.push(client);
      openClients.push(client);
    }

    const bcastStaff = await measure(warmup, runs, async () => {
      const id = openIds[idCursor++];
      const waiters = staffGroup.map((c) => c.next());
      const start = performance.now();
      await post(port, anna, "/act", { version, action: 0, id });
      const received = await Promise.all(waiters);
      return Math.max(...received.map((r) => r.at)) - start;
    });
    assert.equal(JSON.parse(staffGroup[0].lastPayload).user.name, "anna");
    assert.equal(JSON.parse(staffGroup[3].lastPayload).user.name, "carl");

    // 4b. Broadcast to 4 Staff + 2 Admin clients (2 roles, Admin has the long list).
    staffGroup.pop().close();
    staffGroup.pop().close();
    const mixedGroup = [...staffGroup];
    let adminBytes = 0;
    for (const [token, expectedName] of [
      [bo, "bo"],
      [dana, "dana"],
    ]) {
      const { client, first: adminFirst } = await connectSSE(port, token);
      const parsed = JSON.parse(adminFirst.payload);
      assert.equal(parsed.user.name, expectedName);
      assert.deepEqual(
        parsed.screens.map((s) => s.name),
        ["Cleanup"],
      );
      adminBytes = adminFirst.bytes;
      mixedGroup.push(client);
      openClients.push(client);
    }
    const staffBytes = Buffer.byteLength(staff.lastPayload, "utf8");

    const bcastMixed = await measure(warmup, runs, async () => {
      const id = openIds[idCursor++];
      const waiters = mixedGroup.map((c) => c.next());
      const start = performance.now();
      await post(port, anna, "/act", { version, action: 0, id });
      const received = await Promise.all(waiters);
      return Math.max(...received.map((r) => r.at)) - start;
    });
    assert.equal(JSON.parse(mixedGroup[4].lastPayload).user.name, "bo");
    assert.equal(JSON.parse(mixedGroup[5].lastPayload).user.name, "dana");

    for (const c of openClients.splice(0)) c.close();
    await stopServer(proc);
    proc = null;

    const kb = (b) => (b >= 1024 * 1024 ? `${(b / (1024 * 1024)).toFixed(1)}M` : `${(b / 1024).toFixed(1)}K`);
    console.log(
      `${String(total).padStart(8)} | ${pair(save)} | ${pair(create)} | ${pair(act)} | ${pair(bcastStaff)} | ${pair(bcastMixed)} | ${kb(staffBytes)} / ${kb(adminBytes)}`,
    );
  }
} finally {
  agent.destroy();
  for (const c of openClients) c.close();
  await stopServer(proc);
  await pause(100);
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
