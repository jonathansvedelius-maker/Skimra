// Verifies that the WebAssembly compiler matches the native binary for all apps and examples.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const binary = join(root, "target", "release", process.platform === "win32" ? "skimra.exe" : "skimra");
const wasmPath = join(root, "try", "skimra.wasm");

if (!existsSync(wasmPath)) {
  const built = spawnSync(process.execPath, [join(root, "try", "build.mjs")], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(built.status, 0, built.stderr || built.stdout);
}

const { instance } = await WebAssembly.instantiate(readFileSync(wasmPath), {});
const wasm = instance.exports;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function wasmCheck(source) {
  const bytes = encoder.encode(source);
  const ptr = wasm.input_ptr(bytes.length);
  new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
  const outLen = wasm.check();
  const outPtr = wasm.output_ptr();
  return JSON.parse(decoder.decode(new Uint8Array(wasm.memory.buffer, outPtr, outLen)));
}

function nativeCheck(file) {
  const res = spawnSync(binary, ["check", file, "--json"], { encoding: "utf8" });
  const errors = JSON.parse(res.stdout);
  if (res.status === 0) {
    const contract = spawnSync(binary, ["contract", file], { encoding: "utf8" });
    assert.equal(contract.status, 0, contract.stderr);
    return { ok: true, errors, contractText: contract.stdout };
  }
  return { ok: false, errors, contractText: null };
}

function listSkimFiles(folder) {
  const dir = join(root, folder);
  return readdirSync(dir)
    .filter((name) => name.endsWith(".skim"))
    .sort()
    .map((name) => join(dir, name));
}

const files = [...listSkimFiles("apps"), ...listSkimFiles("examples")];

test("wasm compiler matches native binary on all apps and examples", () => {
  assert.ok(files.length > 0, "Expected .skim files in apps/ and examples/");
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    const native = nativeCheck(file);
    const browser = wasmCheck(source);
    assert.equal(browser.ok, native.ok, `Status mismatch for ${file}`);
    assert.deepEqual(browser.errors, native.errors, `Error mismatch for ${file}`);
    if (native.ok) {
      assert.equal(browser.contract.text, native.contractText, `Contract mismatch for ${file}`);
    }
  }
});

test("wasm compiler matches native errors when apps and examples have mistakes", () => {
  const temp = mkdtempSync(join(tmpdir(), "skimra-wasm-"));
  try {
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      const broken = `${source}\nscreen BrokenWho who anyone {\n  text missing_name\n}\n`;
      const tmpFile = join(temp, "broken.skim");
      writeFileSync(tmpFile, broken);
      const native = nativeCheck(tmpFile);
      const browser = wasmCheck(broken);
      assert.equal(native.ok, false, `Expected error for broken ${file}`);
      assert.equal(browser.ok, false, `Expected wasm error for broken ${file}`);
      assert.deepEqual(browser.errors, native.errors, `Broken error mismatch for ${file}`);
    }

    // Check protection, slop, and syntax errors specifically.
    const cases = [
      `app DayTrip
roles Organiser

data Guest {
  number: Text
  keep 90 days
}

purpose Contact {
  reason "Call if the bus is late"
  uses Guest.number
  who Organiser
}

screen Contacts for Contact {
  form Guest "Add"
  list Guest { phone number }
}

screen Seats who anyone {
  list Guest { text number }
}
`,
      `app Bad
data Item {
  secret: Text
  unused: Text
  keep 90 days
}
purpose Show {
  reason "Show secret"
  uses Item.secret
}
screen Main for Show {
  form Item "Add"
  list Item {
    text secret
    button "Log" { log(secret) }
  }
}
`,
      `app Broken {`,
    ];

    for (const [index, source] of cases.entries()) {
      const tmpFile = join(temp, `case-${index}.skim`);
      writeFileSync(tmpFile, source);
      const native = nativeCheck(tmpFile);
      const browser = wasmCheck(source);
      assert.equal(browser.ok, native.ok);
      assert.deepEqual(browser.errors, native.errors);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
