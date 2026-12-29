// Type-checks the generated Skimra TypeScript client under `tsc --strict`
// with pages that must build and pages that must not. tests/client.test.mjs runs the client against an app.
// Runs tsc from examples/angular/node_modules when installed, and says plainly when skipped.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const tsc = join(root, "examples", "angular", "node_modules", "typescript", "bin", "tsc");
const apiSource = join(root, "examples", "angular", "src", "app", "courses.api.ts");

if (!existsSync(tsc)) {
  console.log(
    "SKIPPED: tests/typescript.mjs needs tsc in examples/angular/node_modules (run `npm install` in examples/angular).",
  );
  process.exit(0);
}

const folder = mkdtempSync(join(tmpdir(), "skimra-ts-"));
copyFileSync(apiSource, join(folder, "courses.api.ts"));

function runTsc(files, extraArgs = []) {
  const result = spawnSync(
    process.execPath,
    [
      tsc,
      "--strict",
      "--noEmit",
      "--target",
      "ES2022",
      "--module",
      "ES2022",
      "--moduleResolution",
      "bundler",
      "--skipLibCheck",
      ...extraArgs,
      ...files,
    ],
    { cwd: folder, encoding: "utf8" },
  );
  return { ok: result.status === 0, output: `${result.stdout}${result.stderr}`.trim() };
}

function checkFile(name, code, extraArgs = []) {
  const path = join(folder, name);
  writeFileSync(path, code);
  return runTsc([path], extraArgs);
}

let passed = 0;
let failed = 0;

function check(label, fn) {
  try {
    fn();
    console.log(`ok     ${label}`);
    passed++;
  } catch (err) {
    console.error(`FAILED ${label}\n  ${err.message}`);
    failed++;
  }
}

try {
  // 1. The generated module itself must pass the strictest TS flags.
  check("generated module compiles under strict + isolatedModules + erasableSyntaxOnly", () => {
    const res = runTsc(
      [join(folder, "courses.api.ts")],
      [
        "--isolatedModules",
        "--erasableSyntaxOnly",
        "--noUncheckedIndexedAccess",
        "--exactOptionalPropertyTypes",
        "--noUnusedLocals",
        "--noUnusedParameters",
      ],
    );
    assert.ok(res.ok, res.output);
  });

  // 2. Programs that MUST build.
  check("valid participant program compiles under tsc --strict", () => {
    const res = checkFile(
      "valid-participant.ts",
      `import { SkimraClient, type Offers, type MyCourses } from "./courses.api";

export async function run(client: SkimraClient): Promise<void> {
  const me = await client.me();
  if (!me.user) {
    await client.login("anna", "password1234");
  }
  const snap = await client.read(["Offers", "MyCourses"], { show: 100 });
  if (snap.contractMismatch) return;
  const open: Offers | undefined = snap.data.Offers;
  const mine: MyCourses | undefined = snap.data.MyCourses;
  if (open) {
    for (const c of open.courses.items) {
      const seatsLeft: number = c.seats - c.taken;
      const q: number = c.waiting ?? 0;
      void (seatsLeft + q);
    }
    await client.send(open.add, { course: "1" });
    await client.send(open.add, { course: "1", wish: null });
    await client.send(open.add, { course: "1", wish: "Near window" });
  }
  if (mine) {
    for (const e of mine.entries.items) {
      const wish: string = e.wish ?? "";
      const st: "Anmäld" | "Genomförd" | "Utebliven" = e.status;
      const cs: "Öppen" | "Pågår" | "Avslutad" | "Inställd" = e.courseStatus;
      void (wish + st + cs);
      if (e.cancel) {
        const removes: true = e.cancel.removes;
        void removes;
        await client.press(e.cancel);
      }
    }
  }
  const sub = client.listen(["Offers", "MyCourses"], {
    onData: (next) => { void next.data.Offers; },
    onContractMismatch: (_exp, _act) => {},
  });
  sub.close();
  await client.logout();
}
`,
    );
    assert.ok(res.ok, res.output);
  });

  check("valid leader program compiles under tsc --strict", () => {
    const res = checkFile(
      "valid-leader.ts",
      `import { SkimraClient } from "./courses.api";

export async function run(client: SkimraClient): Promise<void> {
  const snap = await client.read(["MyGroups"]);
  const group = snap.data.MyGroups;
  if (!group) return;
  for (const course of group.courses.items) {
    for (const entry of course.entries.items) {
      if (entry.absent) await client.press(entry.absent);
      if (entry.done) await client.press(entry.done);
    }
  }
}
`,
    );
    assert.ok(res.ok, res.output);
  });

  check("valid button asks program compiles under tsc --strict", () => {
    const res = checkFile(
      "valid-asks.ts",
      `import { SkimraClient, type SkimraButton } from "./courses.api";

export async function run(
  client: SkimraClient,
  resize: SkimraButton<{ seats: number; status: "Öppen" | "Pågår"; note?: string | null }, false>,
): Promise<void> {
  const count: number = resize.asks.length;
  void count;
  await client.press(resize, { seats: 12, status: "Pågår" });
  await client.press(resize, { seats: 12, status: "Öppen", note: null });
}
`,
    );
    assert.ok(res.ok, res.output);
  });

  // 3. Programs that MUST FAIL under tsc --strict.
  const mustFail = [
    [
      "renamed field fails tsc --strict",
      "fail-renamed-field.ts",
      `import { type MyCourses } from "./courses.api";
export function f(mine: MyCourses): string {
  return mine.entries.items[0]!.courseTitle;
}
`,
    ],
    [
      "removed choice value fails tsc --strict",
      "fail-removed-choice.ts",
      `import { type MyCourses } from "./courses.api";
export function f(mine: MyCourses): boolean {
  return mine.entries.items[0]!.status === "Borttagen";
}
`,
    ],
    [
      "removed courseStatus choice value fails tsc --strict",
      "fail-removed-course-choice.ts",
      `import { type MyCourses } from "./courses.api";
export function f(mine: MyCourses): boolean {
  return mine.entries.items[0]!.courseStatus === "Stängd";
}
`,
    ],
    [
      "button that is gone fails tsc --strict",
      "fail-removed-button.ts",
      `import { SkimraClient, type MyCourses } from "./courses.api";
export async function f(client: SkimraClient, mine: MyCourses): Promise<void> {
  await client.press(mine.entries.items[0]!.archive);
}
`,
    ],
    [
      "pressing optional (if) button without checking fails tsc --strict",
      "fail-unchecked-button.ts",
      `import { SkimraClient, type MyCourses } from "./courses.api";
export async function f(client: SkimraClient, mine: MyCourses): Promise<void> {
  await client.press(mine.entries.items[0]!.cancel);
}
`,
    ],
    [
      "wrong value type in form fails tsc --strict",
      "fail-wrong-form-type.ts",
      `import { SkimraClient, type Offers } from "./courses.api";
export async function f(client: SkimraClient, open: Offers): Promise<void> {
  await client.send(open.add, { course: 42 });
}
`,
    ],
    [
      "missing required field in form fails tsc --strict",
      "fail-missing-form-field.ts",
      `import { SkimraClient, type Offers } from "./courses.api";
export async function f(client: SkimraClient, open: Offers): Promise<void> {
  await client.send(open.add, { wish: "Window" });
}
`,
    ],
    [
      "passing values to button with no asks fails tsc --strict",
      "fail-values-on-no-asks.ts",
      `import { SkimraClient, type MyCourses } from "./courses.api";
export async function f(client: SkimraClient, mine: MyCourses): Promise<void> {
  const btn = mine.entries.items[0]!.cancel;
  if (btn) await client.press(btn, { reason: "busy" });
}
`,
    ],
    [
      "passing a form to client.press fails tsc --strict",
      "fail-form-to-press.ts",
      `import { SkimraClient, type Offers } from "./courses.api";
export async function f(client: SkimraClient, open: Offers): Promise<void> {
  await client.press(open.add);
}
`,
    ],
    [
      "passing a button to client.send fails tsc --strict",
      "fail-button-to-send.ts",
      `import { SkimraClient, type MyCourses } from "./courses.api";
export async function f(client: SkimraClient, mine: MyCourses): Promise<void> {
  const btn = mine.entries.items[0]!.cancel;
  if (btn) await client.send(btn);
}
`,
    ],
    [
      "unknown api name in read fails tsc --strict",
      "fail-unknown-api.ts",
      `import { SkimraClient } from "./courses.api";
export async function f(client: SkimraClient): Promise<void> {
  await client.read(["Nonexistent"]);
}
`,
    ],
    [
      "accessing api not requested in read fails tsc --strict",
      "fail-unrequested-api.ts",
      `import { SkimraClient } from "./courses.api";
export async function f(client: SkimraClient): Promise<void> {
  const snap = await client.read(["Offers"]);
  void snap.data.MyCourses;
}
`,
    ],
    [
      "using optional value (string | null) without null check fails tsc --strict",
      "fail-nullable-wish.ts",
      `import { type MyCourses } from "./courses.api";
export function f(mine: MyCourses): string {
  return mine.entries.items[0]!.wish;
}
`,
    ],
    [
      "wrong value type in button asks fails tsc --strict",
      "fail-asks-wrong-type.ts",
      `import { SkimraClient, type SkimraButton } from "./courses.api";
export async function f(
  client: SkimraClient,
  resize: SkimraButton<{ seats: number }, false>,
): Promise<void> {
  await client.press(resize, { seats: "twenty" });
}
`,
    ],
    [
      "missing values on button with asks fails tsc --strict",
      "fail-asks-missing-values.ts",
      `import { SkimraClient, type SkimraButton } from "./courses.api";
export async function f(
  client: SkimraClient,
  resize: SkimraButton<{ seats: number }, false>,
): Promise<void> {
  await client.press(resize);
}
`,
    ],
    [
      "removed choice in button asks fails tsc --strict",
      "fail-asks-wrong-choice.ts",
      `import { SkimraClient, type SkimraButton } from "./courses.api";
export async function f(
  client: SkimraClient,
  change: SkimraButton<{ status: "Öppen" | "Pågår" }, false>,
): Promise<void> {
  await client.press(change, { status: "Stängd" });
}
`,
    ],
  ];

  for (const [label, file, code] of mustFail) {
    check(label, () => {
      const res = checkFile(file, code);
      assert.ok(!res.ok, `expected ${file} to fail tsc --strict, but it compiled`);
    });
  }

} finally {
  rmSync(folder, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
