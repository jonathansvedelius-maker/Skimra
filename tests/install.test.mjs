// Tests release packaging and the Windows install/uninstall script in temporary folders.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const isWindows = process.platform === "win32";
// The whole path, because one of the trials runs with a PATH where it cannot be found.
const found = (name) => spawnSync("where.exe", [name], { encoding: "utf8" }).stdout?.split(/\r?\n/)[0];
const shell = isWindows ? found("pwsh") || found("powershell") : "sh";

// Not spawnSync: the server that it downloads from is in this process and has to answer meanwhile.
async function runPs(args, env = process.env, exe = shell) {
  const child = spawn(
    exe,
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(root, "install", "install.ps1"), ...args],
    { env, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 },
  );
  const said = { stdout: "", stderr: "" };
  for (const name of ["stdout", "stderr"]) child[name].setEncoding("utf8").on("data", (text) => (said[name] += text));
  const status = await new Promise((done) => {
    child.on("close", done);
    child.on("error", done);
  });
  return { status, ...said };
}

// What has to go along with every copy, and where it comes from.
const licences = [["skimra-LICENSE.txt", "LICENSE"], ["skimra-NOTICE.txt", "NOTICE"], ["geist-OFL.txt", "runtime/geist-OFL.txt"]];

test("build release archive, install, verify checksum refusal, and uninstall cleanly", { skip: !isWindows }, async () => {
  const work = mkdtempSync(join(tmpdir(), "skimra-inst-"));
  const distDir = join(work, "dist");
  const server = createServer((req, res) => {
    const clean = (req.url ?? "/").split("?")[0].replace(/^\/+/, "");
    const target = resolve(distDir, clean);
    if (!target.startsWith(distDir) || !existsSync(target)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.writeHead(200);
    res.end(readFileSync(target));
  });

  try {
    // 1. Build release archive + SHA256SUMS.txt using the already-built release binary.
    const built = spawnSync(
      process.execPath,
      [join(root, "install", "build.mjs"), "--skip-build", "--out", distDir],
      { cwd: root, encoding: "utf8" },
    );
    assert.equal(built.status, 0, built.stderr || built.stdout);
    const sumsPath = join(distDir, "SHA256SUMS.txt");
    assert.ok(existsSync(sumsPath), "Expected SHA256SUMS.txt");
    const archiveName = readdirSync(distDir).find((n) => n.endsWith(".zip"));
    assert.ok(archiveName, "Expected .zip archive");
    const archivePath = join(distDir, archiveName);

    // 2. Install from local file into a temp folder without touching user PATH.
    const installDir = join(work, "installed");
    const inst = await runPs(["-From", archivePath, "-Dir", installDir, "-NoPath"]);
    assert.equal(inst.status, 0, inst.stderr || inst.stdout);
    const exe = join(installDir, "skimra.exe");
    assert.ok(existsSync(exe), "Expected skimra.exe to be installed");
    const help = spawnSync(exe, ["help"], { encoding: "utf8" });
    assert.equal(help.status, 0, help.stderr);
    assert.ok(help.stdout.includes("skimra dev"));
    for (const [name, source] of licences) assert.equal(readFileSync(join(installDir, name), "utf8"), readFileSync(join(root, source), "utf8"), name);

    // 3. Uninstall removes only what it installed and leaves unrelated files untouched.
    const keepFile = join(installDir, "keep.txt");
    writeFileSync(keepFile, "do not delete");
    const uninst1 = await runPs(["-Uninstall", "-Dir", installDir]);
    assert.equal(uninst1.status, 0, uninst1.stderr || uninst1.stdout);
    assert.equal(existsSync(exe), false, "Expected skimra.exe to be removed");
    for (const [name] of licences) assert.ok(!existsSync(join(installDir, name)), name);
    assert.equal(existsSync(join(installDir, ".skimra-installed")), false, "Expected manifest to be removed");
    assert.equal(existsSync(keepFile), true, "Expected unrelated file to stay untouched");
    assert.equal(readFileSync(keepFile, "utf8"), "do not delete");

    // 4. Uninstall refuses a folder without a manifest.
    const uninstMissing = await runPs(["-Uninstall", "-Dir", installDir]);
    assert.notEqual(uninstMissing.status, 0);
    assert.ok(existsSync(keepFile), "Expected unrelated file to remain after refused uninstall");

    // 5. Install from an HTTP address (base URL) and uninstall removes empty folder.
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address();
    const httpDir = join(work, "from-http");
    const fromHttp = await runPs(["-From", `http://127.0.0.1:${port}`, "-Dir", httpDir, "-NoPath"]);
    assert.equal(fromHttp.status, 0, fromHttp.stderr || fromHttp.stdout);
    assert.ok(existsSync(join(httpDir, "skimra.exe")));
    const uninst2 = await runPs(["-Uninstall", "-Dir", httpDir]);
    assert.equal(uninst2.status, 0, uninst2.stderr || uninst2.stdout);
    assert.equal(existsSync(httpDir), false, "Expected empty install folder to be removed");

    // 6. Wrong SHA-256 sum is refused before anything is installed.
    const badSums = join(work, "BAD_SHA256SUMS.txt");
    writeFileSync(badSums, `${"0".repeat(64)}  ${archiveName}\n`);
    const badDir = join(work, "should-not-exist");
    const refused = await runPs(["-From", archivePath, "-Checksums", badSums, "-Dir", badDir, "-NoPath"]);
    assert.notEqual(refused.status, 0, "Expected wrong checksum to fail");
    assert.ok((refused.stderr + refused.stdout).includes("SHA-256 mismatch"));
    assert.equal(existsSync(badDir), false, "Expected nothing to be created on bad checksum");

    const plain = await runPs(["-From", "http://example.test/files", "-Dir", badDir, "-NoPath"]);
    assert.ok((plain.stderr + plain.stdout).includes("https"), plain.stderr);
    assert.equal(existsSync(badDir), false);

    // PATH, in a key of its own. What others have written there stays as they wrote it, also after two installs.
    const key = `Software\\SkimraTest-${process.pid}`;
    const reg = (...words) => spawnSync("reg", words, { encoding: "utf8" });
    const pathNow = () => reg("query", `HKCU\\${key}`, "/v", "Path").stdout.match(/Path\s+(\S+)\s+(.*?)\r?\n/).slice(1);
    const first = "%USERPROFILE%\\bin;C:\\Tools";
    const pathDir = join(work, "on-path");
    const own = { ...process.env, SKIMRA_TEST_KEY: key };
    try {
      assert.equal(reg("add", `HKCU\\${key}`, "/v", "Path", "/t", "REG_EXPAND_SZ", "/d", first, "/f").status, 0);
      for (let time = 0; time < 2; time++) {
        const added = await runPs(["-From", archivePath, "-Dir", pathDir], own);
        assert.equal(added.status, 0, added.stderr);
        assert.deepEqual(pathNow(), ["REG_EXPAND_SZ", `${first};${pathDir}`]);
      }
      assert.equal((await runPs(["-Uninstall", "-Dir", pathDir], own)).status, 0);
      assert.deepEqual(pathNow(), ["REG_EXPAND_SZ", first]);
    } finally {
      reg("delete", `HKCU\\${key}`, "/f");
    }

    // 7. Missing Node 24 is reported clearly with instructions.
    const noNodeDir = join(work, "no-node");
    const sysRoot = process.env.SystemRoot ?? "C:\\Windows";
    const minimalPath = [
      join(sysRoot, "System32"),
      join(sysRoot, "System32", "WindowsPowerShell", "v1.0"),
    ].join(";");
    // The older PowerShell, which every Windows has.
    const old = join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const noNodeEnv = { ...process.env, PATH: minimalPath, Path: minimalPath };
    const noNode = await runPs(["-From", archivePath, "-Dir", noNodeDir, "-NoPath"], noNodeEnv, old);
    assert.equal(noNode.status, 0, noNode.stderr || noNode.stdout);
    assert.ok(noNode.stdout.includes("Node 24 is not installed"), noNode.stdout);
    assert.ok(noNode.stdout.includes("https://nodejs.org/"), noNode.stdout);
    const uninst3 = await runPs(["-Uninstall", "-Dir", noNodeDir], noNodeEnv, old);
    assert.equal(uninst3.status, 0, uninst3.stderr || uninst3.stdout);
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(work, { recursive: true, force: true });
  }
});

test("the script for macOS and Linux installs, refuses a damaged archive and leaves nothing behind", { skip: isWindows }, async () => {
  const work = mkdtempSync(join(tmpdir(), "skimra-inst-"));
  try {
    const home = join(work, "home");
    const dist = join(work, "dist");
    mkdirSync(home);
    // Set to a folder of the developer, this would install over their own.
    const { XDG_BIN_HOME, ...rest } = process.env;
    const env = { ...rest, HOME: home };
    const installer = (...args) => spawnSync("sh", [join(root, "install", "install.sh"), ...args], { env, encoding: "utf8" });
    const built = spawnSync(process.execPath, [join(root, "install", "build.mjs"), "--skip-build", "--out", dist], { encoding: "utf8" });
    assert.equal(built.status, 0, built.stderr);

    const archive = join(dist, readdirSync(dist).find((name) => name.endsWith(".tar.gz")));
    const whole = readFileSync(archive);
    writeFileSync(archive, Buffer.concat([whole, Buffer.from("x")]));
    const damaged = installer("--from", dist);
    assert.equal(damaged.status, 1);
    assert.match(damaged.stderr, /mismatch/);
    assert.ok(!existsSync(join(home, ".local", "bin", "skimra")));

    writeFileSync(archive, whole);

    // A list that does not say what the archive should be is not taken for one that does.
    const sums = join(dist, "SHA256SUMS.txt");
    const right = readFileSync(sums, "utf8");
    const [sum, name] = right.trim().split(/\s+/);
    for (const [list, wanted] of [
      [`${sum.slice(0, 63)}  ${name}\n`, /No valid SHA-256 entry/],
      [`${"z".repeat(64)}  ${name}\n`, /No valid SHA-256 entry/],
      [`${name}\n`, /Could not find a unique/],
      [`${sum}  other.tar.gz\n`, /Could not find a unique/],
      ["", /Could not find a unique/],
    ]) {
      writeFileSync(sums, list);
      const unsure = installer("--from", dist);
      assert.equal(unsure.status, 1, list);
      assert.match(unsure.stderr, wanted, list);
      assert.ok(!existsSync(join(home, ".local", "bin", "skimra")), list);
    }
    writeFileSync(sums, right);

    // Nor is one that came by an address without https on the way, with either of the programs that can download.
    const server = createServer((req, res) => {
      const [, way, file] = req.url.split("/");
      if (way === "moved") res.writeHead(302, { location: `http://127.0.0.1:${server.address().port}/straight/${file}` }).end();
      else if (existsSync(join(dist, file))) res.end(readFileSync(join(dist, file)));
      else res.writeHead(404).end();
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    try {
      for (const [program, other] of [["curl", "wget"], ["wget", "curl"]]) {
        if (spawnSync(program, ["--version"]).error) continue;
        const bin = join(work, `only-${program}`);
        mkdirSync(bin);
        // The first of each name, as the shell finds it. One can be a link that leads nowhere.
        const linked = new Set([other]);
        for (const folder of env.PATH.split(":").filter((folder) => existsSync(folder))) {
          for (const tool of readdirSync(folder)) {
            if (linked.has(tool)) continue;
            linked.add(tool);
            symlinkSync(join(folder, tool), join(bin, tool));
          }
        }
        const download = (way) =>
          new Promise((done) => {
            const from = `http://127.0.0.1:${server.address().port}/${way}`;
            const child = spawn("sh", [join(root, "install", "install.sh"), "--from", from, "--dir", join(work, `${program}-${way}`)], { env: { ...env, PATH: bin } });
            let said = "";
            for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (said += chunk));
            child.on("close", (status) => done({ status, said }));
          });
        const moved = await download("moved");
        assert.equal(moved.status, 1, `${program}: ${moved.said}`);
        assert.ok(!existsSync(join(work, `${program}-moved`)), program);
        const straight = await download("straight");
        assert.equal(straight.status, 0, `${program}: ${straight.said}`);
        assert.ok(existsSync(join(work, `${program}-straight`, "skimra")), program);
      }
    } finally {
      server.close();
      server.closeAllConnections();
    }

    const installed = installer("--from", dist);
    assert.equal(installed.status, 0, installed.stdout + installed.stderr);
    const program = join(home, ".local", "bin", "skimra");
    const app = join(work, "first.skim");
    assert.equal(spawnSync(program, ["new", app]).status, 0);
    assert.equal(spawnSync(program, ["check", app]).status, 0);
    for (const [name, source] of licences) assert.equal(readFileSync(join(home, ".local", "bin", name), "utf8"), readFileSync(join(root, source), "utf8"), name);

    const removed = installer("--uninstall");
    assert.equal(removed.status, 0, removed.stdout + removed.stderr);
    assert.ok(!existsSync(program));
    for (const [name] of licences) assert.ok(!existsSync(join(home, ".local", "bin", name)), name);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("the badges in the README say the version and the licence of the package", () => {
  const cargo = readFileSync(join(root, "Cargo.toml"), "utf8");
  const readme = readFileSync(join(root, "README.md"), "utf8");
  const said = (name) => cargo.match(new RegExp(`^${name} = "([^"]+)"`, "m"))[1];
  assert.ok(readme.includes(`/badge/version-${said("version")}-`));
  assert.ok(readme.includes(`/badge/licence-${said("license").replace("-", "_")}-`));
});
