// skimra test: a server of its own on an empty database in a folder of its own, which is removed afterwards.
import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { BadSteps, buttons, follow, launchFor, parseSteps } from "./trial.mjs";

const [, , binary, folder, plan, shown, format] = process.argv;
const json = format === "--json";
const file = join(folder, "app.skim");
let app = null;

async function clean() {
  await app?.stop();
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

let leaving = false;
async function leave() {
  if (leaving) return;
  leaving = true;
  await clean();
  process.exit(130);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, leave);
// skimra holds the other end of this, so it closes also when skimra is stopped in a way that is not told here.
process.stdin.on("end", leave).on("error", leave).resume();

function report(result, text) {
  if (json) console.log(JSON.stringify({ ok: result.ok, app: shown, steps: plan, ...result }));
  else if (result.ok) console.log(text);
  else console.error(text);
  process.exitCode = result.ok ? 0 : 1;
}

async function run() {
  let parsed;
  try {
    parsed = parseSteps(readFileSync(plan, "utf8"), dirname(plan), readFileSync(file, "utf8"));
  } catch (error) {
    if (!(error instanceof BadSteps)) return report({ ok: false, message: `Cannot read the steps: ${error.message}` }, `Cannot read ${plan}: ${error.message}`);
    const { step, line, column, message } = error;
    return report({ ok: false, step, line, column, message }, `${plan}: ${message}`);
  }
  let ran = 0;
  try {
    app = launchFor(parsed, binary, file);
    await app.ready;
    const pressed = await follow({ binary, app, file }, parsed, (count) => (ran = count));
    const all = buttons(readFileSync(file, "utf8"));
    const note = pressed < all ? ` ${all - pressed} of ${all} buttons were never pressed.` : "";
    report({ ok: true, ran, buttons: all, pressed }, `All ${ran} steps of ${plan} passed.${note}`);
  } catch (error) {
    const { step, line, run: differed, expected, found, message } = error;
    report({ ok: false, ran, step, line, run: differed, expected, found, message }, `${plan}: ${message}`);
  }
}

await run();
await clean();
// Nothing of the pages is waited for.
process.exit();
