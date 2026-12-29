// Benchmark: node tests/bench-links.mjs
// Seeds 1,000 products, 10,000 orders and 50,000 lines and reports median/p95 (ms).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const binary = join(root, "target", "release", process.platform === "win32" ? "skimra.exe" : "skimra");
const PASSWORD = "correct horse battery";

const PRODUCTS = 1_000;
const ORDERS = 10_000;
const OPEN_ORDERS = 200;
const LINES_PER_ORDER = 5; // 50,000 lines total

const PREFIXES = ["Bolt", "Cable", "Gear", "Valve", "Pump", "Sensor", "Clamp", "Bracket", "Relay", "Switch"];

const APP_SOURCE = `app BenchLinks

roles Staff, Admin, CountsOnly, NestedOnly, FormOnly, SortedOnly, BulkOnly

data Product {
  name: public Text
  price: public Int
  stock: public Int
  unique name "That product already exists."
  check price > 0 and stock >= 0 "Price must be above 0, and stock cannot be negative."
}

data Order {
  reference: public Text
  status: Choice("Open", "Sent") = "Open"
  priority: Int = 0
  unique reference "That reference already exists."
  check priority >= 0 "Priority cannot be negative."
  check count(Order where status == "Open") <= 5000 "Too many open orders."
}

data Line as line {
  order: public Order where status == "Open"
  product: public Product
  amount: public Int
  unique order, product "The product is already in this order."
  check amount > 0 "Enter at least 1."
  check count(Line where order == line.order) <= 20 "Too many lines in one order."
}

screen Counts who CountsOnly, Admin {
  heading "Products"
  list Product as item empty "No products." {
    text "{name}: {count(Line where product == item)} lines, {sum(Line.amount where product == item)} sold ({stock} in stock, {price} kr)"
  }
}

screen Nested who NestedOnly, Staff {
  heading "Open orders"
  list Order as basket where status == "Open" empty "No open orders." {
    let lines = count(Line where order == basket)
    text "{reference} ({lines} lines)"
    button "Send" { status = "Sent" }
    list Line where order == basket empty "Nothing added." {
      text "{amount} x {product.name}"
      button "More" { amount = amount + 1 }
    }
  }
}

screen AddLine who FormOnly, Staff {
  heading "Add line"
  form Order "New order"
  form Line "Add product"
}

screen Sorted who SortedOnly, Admin {
  heading "All orders"
  list Order by reference empty "No orders." {
    text "{reference} ({status}, {priority})"
  }
}

screen Bulk who BulkOnly, Admin {
  heading "Bulk actions"
  form Product "Add product"
  button "Bump all" {
    change Order { priority = priority + 1 }
  }
}
`;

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

const agent = new http.Agent({ keepAlive: true });

function post(port, token, path, body) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    const headers = {
      host: `localhost:${port}`,
      origin: `http://localhost:${port}`,
      "content-type": "application/json",
      "content-length": payload.length,
    };
    if (token) headers.cookie = `skimra_${port}=${token}`;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: "POST",
        agent,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(res.headers);
          } else {
            reject(new Error(`POST ${path} failed: ${res.statusCode} ${Buffer.concat(chunks).toString("utf8")}`));
          }
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

async function setupToken(port, code) {
  const headers = await post(port, null, "/setup", { code, password: PASSWORD });
  const header = headers["set-cookie"]?.[0] ?? "";
  return header.split(";")[0].split("=")[1];
}

function connectSSE(port, token) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const req = http.get(
      {
        hostname: "127.0.0.1",
        port,
        path: "/events",
        agent: false,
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
              if (waiter) waiter({ payload, bytes: Buffer.byteLength(payload, "utf8"), at, elapsed: at - start });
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

function seedDatabase(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec('DELETE FROM "data_Line"');
  db.exec('DELETE FROM "data_Order"');
  db.exec('DELETE FROM "data_Product"');
  db.exec("BEGIN IMMEDIATE");

  const insertProduct = db.prepare('INSERT INTO "data_Product" ("name", "price", "stock") VALUES (?, ?, ?)');
  for (let i = 1; i <= PRODUCTS; i++) {
    const k = ((i * 397) % PRODUCTS) + 1;
    insertProduct.run(`${PREFIXES[k % PREFIXES.length]} ${k}`, 10 + (i % 500), 100 + (i % 50));
  }

  const insertOrder = db.prepare('INSERT INTO "data_Order" ("reference", "status", "priority") VALUES (?, ?, ?)');
  const sentCount = ORDERS - OPEN_ORDERS;
  for (let i = 1; i <= ORDERS; i++) {
    const k = ((i * 3979) % ORDERS) + 1;
    const status = i > sentCount ? "Open" : "Sent";
    insertOrder.run(`ORD-${PREFIXES[k % PREFIXES.length]}-${k}`, status, 0);
  }

  const insertLine = db.prepare('INSERT INTO "data_Line" ("order", "product", "amount") VALUES (?, ?, ?)');
  for (let orderId = 1; orderId <= ORDERS; orderId++) {
    for (let j = 0; j < LINES_PER_ORDER; j++) {
      const productId = ((orderId * LINES_PER_ORDER + j) % PRODUCTS) + 1;
      insertLine.run(orderId, productId, (j % 4) + 1);
    }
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

async function measureScreen(port, token, warmup, runs, check) {
  let bytes = 0;
  const result = await measure(warmup, runs, async (_, isWarmup) => {
    const { client, first } = await connectSSE(port, token);
    client.close();
    if (!isWarmup && bytes === 0) {
      bytes = first.bytes;
      const parsed = JSON.parse(first.payload);
      assert.deepEqual(parsed.errors, []);
      if (check) check(parsed);
    }
    return first.elapsed;
  });
  return { ...result, bytes };
}

const totalStart = performance.now();
const folder = mkdtempSync(join(tmpdir(), "skimra-bench-links-"));
const file = join(folder, "bench-links.skim");
const dbPath = join(folder, "bench-links.db");
let proc = null;
const openClients = [];

try {
  writeFileSync(file, APP_SOURCE);

  const checkRes = spawnSync(binary, ["check", file], { encoding: "utf8" });
  if (checkRes.status !== 0) throw new Error(`skimra check failed:\n${checkRes.stdout}\n${checkRes.stderr}`);

  // Boot once on empty DB to create tables and user accounts.
  proc = await startServer(file);
  const tokens = {
    anna: await setupToken(proc.port, addUser(file, "anna", "Staff")),
    carl: await setupToken(proc.port, addUser(file, "carl", "Staff")),
    bo: await setupToken(proc.port, addUser(file, "bo", "Admin")),
    dana: await setupToken(proc.port, addUser(file, "dana", "Admin")),
    counts: await setupToken(proc.port, addUser(file, "u_counts", "CountsOnly")),
    nested: await setupToken(proc.port, addUser(file, "u_nested", "NestedOnly")),
    form: await setupToken(proc.port, addUser(file, "u_form", "FormOnly")),
    sorted: await setupToken(proc.port, addUser(file, "u_sorted", "SortedOnly")),
    bulk: await setupToken(proc.port, addUser(file, "u_bulk", "BulkOnly")),
  };
  await stopServer(proc);
  proc = null;

  seedDatabase(dbPath);
  const bootStart = performance.now();
  proc = await startServer(file);
  const bootMs = performance.now() - bootStart;
  const { port } = proc;

  // Fetch version and button metadata once, then close before isolated measurements.
  const { client: initClient, first: initFirst } = await connectSSE(port, tokens.nested);
  const initState = JSON.parse(initFirst.payload);
  assert.deepEqual(initState.errors, []);
  const version = initState.version;
  const openOrdersList = initState.screens[0].nodes.find((n) => n.kind === "list");
  assert.equal(openOrdersList.items.length, 100);
  const firstOrder = openOrdersList.items[0];
  const innerList = firstOrder.nodes.find((n) => n.kind === "list");
  assert.equal(innerList.items.length, LINES_PER_ORDER);
  const moreBtn = innerList.items[0].nodes.find((n) => n.kind === "button" && n.value === "More");
  initClient.close();

  const { client: bulkInit, first: bulkFirst } = await connectSSE(port, tokens.bulk);
  const bulkBtn = JSON.parse(bulkFirst.payload).screens[0].nodes.find((n) => n.kind === "button");
  bulkInit.close();

  const results = [];

  // 1. List with a count and sum per row (100 of 1,000 products over 50,000 lines).
  const listCount = await measureScreen(port, tokens.counts, 3, 15, (s) => {
    const list = s.screens[0].nodes.find((n) => n.kind === "list");
    assert.equal(list.items.length, 100);
    assert.match(list.items[0].nodes[0].value, /: 50 lines, \d+ sold/);
  });
  results.push(["list-count (100 rows x count+sum)", listCount]);

  // 2. List inside a list (100 open orders x 5 lines + product.name lookup).
  const nestedList = await measureScreen(port, tokens.nested, 3, 15, (s) => {
    const list = s.screens[0].nodes.find((n) => n.kind === "list");
    assert.equal(list.items.length, 100);
    assert.equal(list.items[0].nodes.find((n) => n.kind === "list").items.length, LINES_PER_ORDER);
  });
  results.push(["nested-list (100 orders x 5 lines)", nestedList]);

  // 3. Form with a link to 1,000 records.
  const formLink = await measureScreen(port, tokens.form, 3, 15, (s) => {
    const form = s.screens[0].nodes.find((n) => n.kind === "form" && n.data === "Line");
    const prodField = form.fields.find((f) => f.name === "product");
    assert.equal(prodField.choices.length, PRODUCTS);
  });
  results.push(["form-link (1,000 product choices)", formLink]);

  // 4a. Save Line: link validation + composite unique (order, product) + check count over 50,000 lines.
  let lineSeq = 0;
  const saveLine = await measure(3, 15, async () => {
    const seq = lineSeq++;
    const orderId = ORDERS - OPEN_ORDERS + 1 + (seq % OPEN_ORDERS);
    const productId = ((orderId * LINES_PER_ORDER + LINES_PER_ORDER + Math.floor(seq / OPEN_ORDERS)) % PRODUCTS) + 1;
    const start = performance.now();
    await post(port, tokens.form, "/create", {
      version,
      data: "Line",
      values: { order: String(orderId), product: String(productId), amount: "2" },
    });
    return performance.now() - start;
  });
  results.push(["save-line (unique+count+links/50k)", saveLine]);

  // 4b. Save Order: text unique (COLLATE NOCASE) + check count over 10,000 orders.
  let orderSeq = 0;
  const saveOrder = await measure(3, 15, async () => {
    const seq = ++orderSeq;
    const start = performance.now();
    await post(port, tokens.form, "/create", {
      version,
      data: "Order",
      values: { reference: `ORD-New-${seq}` },
    });
    return performance.now() - start;
  });
  results.push(["save-order (text unique+count/10k)", saveOrder]);

  // 5. Text-sorted list (10,000 orders sorted by reference, showing 100).
  const textSort = await measureScreen(port, tokens.sorted, 3, 15, (s) => {
    const list = s.screens[0].nodes.find((n) => n.kind === "list");
    assert.equal(list.items.length, 100);
  });
  results.push(["text-sort (10,000 orders by text)", textSort]);

  // 6. Button that changes 10,000 records (change Order { priority = priority + 1 }).
  const bulkChange = await measure(2, 7, async () => {
    const start = performance.now();
    await post(port, tokens.bulk, "/act", { version, action: bulkBtn.action });
    return performance.now() - start;
  });
  results.push(["bulk-change (change 10,000 orders)", bulkChange]);

  // 7. Broadcast to 6 pages with 2 roles (4 Staff + 2 Admin).
  const staffGroup = [];
  for (const token of [tokens.anna, tokens.anna, tokens.carl, tokens.carl]) {
    const { client } = await connectSSE(port, token);
    staffGroup.push(client);
    openClients.push(client);
  }
  const adminGroup = [];
  for (const token of [tokens.bo, tokens.dana]) {
    const { client } = await connectSSE(port, token);
    adminGroup.push(client);
    openClients.push(client);
  }
  const allSix = [...staffGroup, ...adminGroup];
  const staffBytes = Buffer.byteLength(staffGroup[0].lastPayload, "utf8");
  const adminBytes = Buffer.byteLength(adminGroup[0].lastPayload, "utf8");

  const bcast6 = await measure(3, 15, async () => {
    const waiters = allSix.map((c) => c.next());
    const start = performance.now();
    await post(port, tokens.anna, "/act", {
      version,
      action: moreBtn.action,
      id: moreBtn.id,
      outer: moreBtn.outer,
    });
    const received = await Promise.all(waiters);
    return Math.max(...received.map((r) => r.at)) - start;
  });
  results.push(["bcast-6 (4 Staff + 2 Admin)", bcast6]);

  const kb = (b) => (b >= 1024 * 1024 ? `${(b / (1024 * 1024)).toFixed(1)}M` : `${(b / 1024).toFixed(1)}K`);
  console.log(
    `Links benchmark (${PRODUCTS} products, ${ORDERS} orders, ${ORDERS * LINES_PER_ORDER} lines; boot ${fmt(bootMs)} ms)`,
  );
  console.log(`${"case".padEnd(36)} | ${"median ms".padStart(10)} | ${"p95 ms".padStart(10)}`);
  console.log("-".repeat(62));
  for (const [label, { median, p95 }] of results) {
    console.log(`${label.padEnd(36)} | ${fmt(median).padStart(10)} | ${fmt(p95).padStart(10)}`);
  }
  console.log(
    `payloads: Staff=${kb(staffBytes)}, Admin=${kb(adminBytes)}; total=${((performance.now() - totalStart) / 1000).toFixed(1)}s`,
  );
} finally {
  agent.destroy();
  for (const c of openClients) c.close();
  await stopServer(proc);
  await pause(100);
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
