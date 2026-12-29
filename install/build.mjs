// Builds the release archive for this computer and writes SHA256SUMS.txt.
// Usage: node install/build.mjs [--out <dir>] [--skip-build]
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

function parseArgs(argv) {
  let out = join(root, "dist");
  let skipBuild = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out") {
      out = resolve(argv[++i] ?? "");
      if (!argv[i]) throw new Error("--out needs a folder.");
    } else if (arg === "--skip-build") {
      skipBuild = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return { out, skipBuild };
}

function readVersion() {
  const cargo = readFileSync(join(root, "Cargo.toml"), "utf8");
  const match = cargo.match(/^version\s*=\s*"([^"]+)"/m);
  if (!match) throw new Error("Could not read version from Cargo.toml.");
  return match[1];
}

function platformTag() {
  const osMap = { win32: "windows", darwin: "macos", linux: "linux" };
  const archMap = { x64: "x64", arm64: "arm64" };
  const os = osMap[process.platform];
  const arch = archMap[process.arch];
  if (!os || !arch) {
    throw new Error(`Unsupported platform: ${process.platform} ${process.arch}`);
  }
  return { os, arch };
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function run(command, args, cwd = root) {
  const res = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (res.status !== 0) {
    throw new Error(`Command failed: ${command} ${args.join(" ")}`);
  }
}

const { out, skipBuild } = parseArgs(process.argv.slice(2));
const version = readVersion();
const { os, arch } = platformTag();
const isWindows = os === "windows";
const exeName = isWindows ? "skimra.exe" : "skimra";

if (!skipBuild) {
  run("cargo", ["build", "--release"]);
}

const builtBinary = join(root, "target", "release", exeName);
if (!existsSync(builtBinary)) {
  throw new Error(`Missing release binary: ${builtBinary}. Run cargo build --release first.`);
}

mkdirSync(out, { recursive: true });
const stage = join(out, `.stage-${process.pid}`);
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

try {
  const stagedBin = join(stage, exeName);
  copyFileSync(builtBinary, stagedBin);
  if (!isWindows) chmodSync(stagedBin, 0o755);

  // The licences ask to be passed on with every copy. The names say whose they are in a shared folder.
  copyFileSync(join(root, "runtime", "geist-OFL.txt"), join(stage, "geist-OFL.txt"));
  copyFileSync(join(root, "LICENSE"), join(stage, "skimra-LICENSE.txt"));
  copyFileSync(join(root, "NOTICE"), join(stage, "skimra-NOTICE.txt"));

  const ext = isWindows ? "zip" : "tar.gz";
  const archiveName = `skimra-${version}-${os}-${arch}.${ext}`;
  const archivePath = join(out, archiveName);
  rmSync(archivePath, { force: true });

  if (isWindows) {
    const shell = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0 ? "pwsh" : "powershell";
    const items = readdirSync(stage).map((name) => join(stage, name));
    const list = items.map((p) => `'${p.replace(/'/g, "''")}'`).join(", ");
    const dest = archivePath.replace(/'/g, "''");
    run(shell, [
      "-NoProfile",
      "-Command",
      `Compress-Archive -LiteralPath @(${list}) -DestinationPath '${dest}' -Force`,
    ]);
  } else {
    const items = readdirSync(stage).sort();
    run("tar", ["-czf", archivePath, "-C", stage, ...items]);
  }

  const archives = readdirSync(out)
    .filter((name) => /^skimra-.*\.(zip|tar\.gz)$/.test(name))
    .sort();
  const lines = archives.map((name) => `${sha256(join(out, name))}  ${name}`);
  const sumsPath = join(out, "SHA256SUMS.txt");
  writeFileSync(sumsPath, `${lines.join("\n")}\n`);

  console.log(`Built ${archivePath}`);
  console.log(`SHA-256: ${sha256(archivePath)}`);
  console.log(`Wrote ${sumsPath}`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
