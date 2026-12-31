// Runs every suite side by side: node tests/all.mjs   Some of them: node tests/all.mjs spaces day
// Build first: cargo build --release
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
// For one suite. All the apps are one test, so they share it.
const LIMIT = 5 * 60_000;
const tests = (...names) => ["--test", "--test-timeout=60000", "--test-reporter=spec", ...names.map((n) => `tests/${n}.mjs`)];
// Each browser suite has one browser at a time, so its files take turns.
const browser = (...names) => ["--test-concurrency=1", ...tests(...names)];
const suites = {
  promises: ["tests/promises.mjs"],
  files: browser("files.test", "files.e2e"),
  apps: ["--test", `--test-timeout=${LIMIT}`, "--test-reporter=spec", "tests/apps.mjs"],
  core: tests("door.test", "redact.test", "query.test", "security.test", "owners.test", "receipts.test", "steps.test", "openings.test", "invites.test", "api.test", "space-api.test", "client.test", "search.test", "export.test", "keep.test", "person.test", "run.test", "lsp.test", "highlight.test", "test-command.test", "values.test", "users-to-try.test"),
  import: tests("import.test"),
  spaces: tests("spaces.test"),
  receivers: tests("receivers.test"),
  secret: tests("secret.test"),
  clock: tests("clock.test"),
  install: tests("install.test"),
  e2e: browser("e2e", "login.e2e", "everyday.e2e", "receipts.e2e", "steps.e2e", "openings.e2e", "invites.e2e", "values.e2e", "space-api.e2e"),
  openid: browser("openid.test"),
  try: browser("wasm.test", "try.e2e"),
  // These need `npm install` in examples/angular and examples/react, and say so when it has not been done.
  typescript: ["tests/typescript.mjs"],
  angular: browser("angular.e2e"),
  react: browser("react.e2e"),
  day: browser("work-day.e2e", "links.e2e"),
  random: ["tests/random.mjs", "apps", "200", "40"],
  speed: browser("speed.e2e"),
  leaks: ["tests/leaks.mjs", "400", "1"],
};

function run(name) {
  return new Promise((done) => {
    // The search for leaks takes four or five minutes on the small computers of GitHub.
    const limit = name === "leaks" ? 4 * LIMIT : LIMIT;
    const child = spawn(process.execPath, suites[name], { cwd: root, timeout: limit });
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    child.on("close", (code, signal) => {
      if (signal) output += `\nStopped, because it took more than ${limit / 60_000} minutes.`;
      const count = output.match(/^\S+ pass (\d+)\s*$/m)?.[1];
      const said = count ? `${count} passed` : output.trim().split("\n").at(-1);
      console.log(`${code === 0 ? "ok    " : "FAILED"} ${name}: ${said}`);
      done({ name, code, output });
    });
  });
}

const chosen = process.argv.slice(2);
const unknown = chosen.filter((name) => !Object.hasOwn(suites, name));
if (unknown.length) {
  console.error(`There is no suite called ${unknown.join(", ")}. Choose from: ${Object.keys(suites).join(", ")}.`);
  process.exit(1);
}
const wanted = chosen.length ? chosen : Object.keys(suites);
// These have the computer to themselves: the speed is measured, and the search for leaks fills it with servers.
const alone = ["speed", "leaks"];
const results = await Promise.all(wanted.filter((name) => !alone.includes(name)).map(run));
for (const name of alone) if (wanted.includes(name)) results.push(await run(name));
const failed = results.filter((result) => result.code !== 0);
for (const { name, output } of failed) {
  const from = output.indexOf("failing tests:");
  console.log(`\n${name}:\n${from < 0 ? output.slice(-4000) : output.slice(from, from + 6000)}`);
}
process.exitCode = failed.length ? 1 : 0;
