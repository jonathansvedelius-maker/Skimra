// Runs every app in apps/ for real, following its steps: node --test tests/apps.mjs
// Some apps: APP=library,cinema node --test tests/apps.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buttons, follow, launchFor, parseSteps } from "../runtime/trial.mjs";
import { arrived, binary, root } from "./server.mjs";

const folder = join(root, "apps");
// A key of the developer is not for these.
delete process.env.SKIMRA_KEY;
const chosen = process.env.APP?.split(",");
const names = readdirSync(folder)
  .filter((name) => name.endsWith(".skim"))
  .map((name) => name.slice(0, -5))
  .filter((name) => !chosen || chosen.includes(name));

test("apps", { concurrency: Math.min(8, availableParallelism()) }, async (t) => {
  await Promise.all(
    names.map((name) =>
      t.test(name, async () => {
        const source = readFileSync(join(folder, `${name}.skim`), "utf8");
        const plan = join(folder, `${name}.json`);
        assert.ok(existsSync(plan), "The app has no steps");
        const temp = mkdtempSync(join(tmpdir(), "skimra-app-"));
        try {
          const file = join(temp, "app.skim");
          writeFileSync(file, source);
          const checked = spawnSync(binary, ["check", file], { encoding: "utf8" });
          assert.equal(checked.status, 0, checked.stderr + checked.stdout);
          const parsed = parseSteps(readFileSync(plan, "utf8"), folder, source);
          const app = await arrived(launchFor(parsed, binary, file));
          try {
            const pressed = await follow({ binary, app, file }, parsed);
            assert.equal(pressed, buttons(source), "Every button must be pressed by a step");
          } finally {
            await app.stop();
          }
        } finally {
          rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        }
      }),
    ),
  );
});
