// Starts an app to try, with a user for each role and a password that is written here:
//   node examples/try.mjs                          the courses, with the page in React when it is built
//   node examples/try.mjs angular                  the same with the page in Angular
//   node examples/try.mjs skimra                   the same with Skimra's own page
//   node examples/try.mjs examples/helpdesk.skim   any other app that has roles
// Everybody can read the password, so this is only for trying. The app can only be reached from this computer,
// and starts empty in a temporary folder that is removed at the end. Your own database is never opened.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, page, sender } from "../runtime/trial.mjs";

export const PASSWORD = "prova-skimra";
const root = fileURLToPath(new URL("..", import.meta.url));
const binary = join(root, "target", "release", process.platform === "win32" ? "skimra.exe" : "skimra");
const courses = join(root, "examples", "angular", "courses.skim");

export async function start(what = "react") {
  if (!existsSync(binary)) throw new Error("Run `cargo build --release` first.");
  const own = what.endsWith(".skim");
  if (!own && !["react", "angular", "skimra"].includes(what)) throw new Error("Say react, angular, skimra or the name of a .skim file.");
  if (own && !existsSync(what)) throw new Error(`There is no file ${what}.`);
  const site = join(root, "examples", what, "dist");
  const built = !own && existsSync(join(site, "index.html"));

  const folder = mkdtempSync(join(tmpdir(), "skimra-to-try-"));
  const file = join(folder, own ? basename(what) : "courses.skim");
  copyFileSync(own ? what : courses, file);
  const app = launch(binary, file, ...(built ? ["--site", site] : []));
  const stop = async () => {
    await app.stop();
    // Windows lets go of the files of a stopped program a moment later.
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  };
  try {
    await app.ready;
    const post = sender(app.url);
    const skimra = (...words) => spawnSync(binary, ["user", file, ...words], { encoding: "utf8" });
    // Nobody gets the role "?", but the answer says which there are.
    const roles = skimra("add", "nobody", "?").stderr.match(/must be one of: (.+)\./)?.[1].split(", ") ?? [];
    const users = [];
    for (const role of roles) {
      const name = role.toLowerCase();
      const code = skimra("add", name, role).stdout.match(/#setup=(\S+)/)[1];
      const answer = await post("/setup", { code, password: PASSWORD }, "");
      if (answer.status !== 200 && answer.status !== 204) throw new Error(`${name} got no password: ${answer.text}`);
      users.push({ name, role, cookie: answer.headers["set-cookie"][0].split(";")[0] });
    }
    if (!own) await addCourses(app.url, post, users.find(({ role }) => role === "Office").cookie);
    post.close();
    return { url: app.url, users, page: built ? what : "skimra", missing: !own && !built && what !== "skimra", stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function addCourses(url, post, cookie) {
  const office = await page(url, cookie);
  const form = office.state.screens.flatMap(({ nodes }) => nodes).find(({ kind }) => kind === "form");
  const leader = form.fields.find(({ name }) => name === "leader").choices.find(({ label }) => label === "leader").value;
  for (const [name, days, seats] of [["Keramik", 30, "8"], ["Körsång", 45, "1"]]) {
    const starts = new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    const answer = await post("/create", { data: "Course", values: { name, leader, starts, seats }, version: office.state.version }, cookie);
    if (answer.status !== 204) throw new Error(`No course was added: ${answer.text}`);
  }
  office.close();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const app = await start(process.argv[2]);
    if (app.missing) console.log(`The page in ${process.argv[2] ?? "react"} is not built, so this is Skimra's own. See README.md.\n`);
    console.log(`Open ${app.url}\n`);
    if (app.users.length) {
      console.log("Log in as any of these. All have the password " + PASSWORD);
      for (const { name } of app.users) console.log(`  ${name}`);
    } else {
      console.log("The app has no accounts, so there is nobody to log in as.");
    }
    console.log("\nStop with Ctrl+C. What you have typed in is then removed.");
    let stopping = false;
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      process.on(signal, async () => {
        if (stopping) return;
        stopping = true;
        await app.stop();
        process.exit(0);
      });
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
