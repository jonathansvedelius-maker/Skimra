// Builds the WebAssembly compiler for try/: node try/build.mjs
import { spawnSync } from "node:child_process";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const target = "wasm32-unknown-unknown";
const built = join(root, "target", target, "release", "skimra.wasm");
const outWasm = join(root, "try", "skimra.wasm");
const outData = join(root, "try", "wasm-data.js");

const env = { ...process.env, CARGO_PROFILE_RELEASE_LTO: "fat" };
const args = [
  "rustc",
  "--lib",
  "--target",
  target,
  "--release",
  "--crate-type",
  "cdylib",
  "--",
  "-C",
  "link-arg=-zstack-size=4194304",
  "-C",
  "opt-level=z",
  "-C",
  "strip=symbols",
];

const result = spawnSync("cargo", args, { cwd: root, env, stdio: "inherit" });
if (result.status !== 0) {
  console.error(
    `\nCould not build WebAssembly. Install the target first with:\n  rustup target add ${target}`,
  );
  process.exit(result.status ?? 1);
}

copyFileSync(built, outWasm);
const bytes = readFileSync(outWasm);
// Embedded as base64 so try/index.html can enforce connect-src 'none' and open from file://.
writeFileSync(
  outData,
  `"use strict";\nwindow.__SKIMRA_WASM__ = "${bytes.toString("base64")}";\n`,
);
console.log(`Built try/skimra.wasm (${bytes.length} bytes) and try/wasm-data.js.`);
