// Makes the pictures and the pages of the examples: node brand/code/build.mjs   Build the compiler first.
// What Skimra answers is run here and never written by hand. --check makes everything again without saving,
// and fails when something is old. The pictures need Chrome or Edge, or BROWSER_PATH, and are not compared.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import "./highlight.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = join(here, "..", "..");
const binary = join(root, "target", "release", process.platform === "win32" ? "skimra.exe" : "skimra");
const read = (path) => readFileSync(path, "utf8").replaceAll("\r", "").trimEnd();
const example = (name) => read(join(here, name));
const temporary = mkdtempSync(join(tmpdir(), "skimra-code-"));
const WIDE = 76;

function skimra(...args) {
  const { stdout, stderr, error } = spawnSync(binary, args, { encoding: "utf8" });
  if (error) throw error;
  return (stdout + stderr).replaceAll("\r", "").trimEnd();
}

// The page is added to the app, so the answer is about the whole app. Where it stands is left out.
function stopped() {
  const file = join(temporary, "day-trip.skim");
  writeFileSync(file, `${example("sign-up.skim")}\n\n${example("seats.skim")}\n`);
  const said = skimra("check", file).split("\n");
  if (!said[0].startsWith("P006")) throw new Error(`Another answer than expected: ${said[0]}`);
  return [said[0], said.find((line) => line.trim().startsWith("= ")).trim()].join("\n");
}

function change() {
  const folder = join(root, "docs", "reading-test");
  const [before, after] = ["before", "change-2"].map((name) => join(folder, `${name}.skim`));
  const said = skimra("contract", after, "--from", before).split("\n").filter((line) => !line.startsWith("Review the change"));
  const lines = read(after).split("\n");
  const from = lines.findIndex((line) => line.startsWith("screen Mine") || line.includes('"Min grupp"'));
  return { code: lines.slice(from, lines.indexOf("}", from) + 1).join("\n"), said: said.join("\n") };
}

const escape = (text) => text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const MARKS = [
  [/^(MORE|CHANGED|MER|ÄNDRAT)(?= )/, "more"],
  [/^(LESS|MINDRE)(?= )/, "less"],
  [/^([EPSR]\d{3})(?=:)/, "stop"],
];
// Sentences are broken between words, and go on under where they began.
function answer(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const indent = line.match(/^ */)[0];
    let row = indent;
    for (const word of line.trim().split(" ")) {
      if (row.trim() && row.length + word.length > WIDE) {
        out.push(row.trimEnd());
        row = `${indent}  `;
      }
      row += `${word} `;
    }
    out.push(row.trimEnd());
  }
  return out.map((row) => MARKS.reduce((html, [mark, kind]) => html.replace(mark, `<span class="sk-${kind}">$1</span>`), escape(row))).join("\n");
}

const changed = change();
const examples = [
  { id: "sign-up", file: "day-trip.skim", about: "A whole app: what is collected, why, and who sees it", code: example("sign-up.skim") },
  { id: "laundry", file: "laundry.skim", about: "Each booking belongs to somebody, and goes after 30 days", code: example("laundry.skim") },
  { id: "stopped", file: "A new page in day-trip.skim", about: "A protected number on a page for anyone is stopped", code: example("seats.skim"), said: stopped() },
  { id: "change", file: "simklubben.skim", about: "What a change means, before anybody approves it", code: changed.code, said: changed.said },
];

const card = ({ file, code, said }, light) =>
  `<figure class="skimra${light ? " light" : ""}">\n<figcaption>${escape(file)}</figcaption>\n<pre><code>${skimraHighlight(code)}</code></pre>${said ? `\n<pre><samp>${answer(said)}</samp></pre>` : ""}\n</figure>`;

const page = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Skimra in colour</title>
<link rel="stylesheet" href="code.css">
<style>
  body { margin: 0; background: #ebeff5; color: #141a26; font: 400 18px/1.5 Geist, "Segoe UI", system-ui, sans-serif }
  main { width: min(100% - 32px, 1500px); margin: 48px auto }
  h1, h2 { font-weight: 600; line-height: 1.2 }
  h2 { font-size: 22px; margin: 48px 0 16px }
  .two { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 560px), 1fr)); gap: 24px; align-items: start }
  .skimra pre { font-size: 15px; line-height: 24px }
</style>
</head>
<body>
<main>
<h1>Skimra in colour</h1>
${examples.map((e) => `<h2>${escape(e.about)}</h2>\n<div class="two">\n${card(e)}\n${card(e, true)}\n</div>`).join("\n")}
</main>
</body>
</html>
`;

const markdown = `# Skimra in colour

Made by \`node brand/code/build.mjs\`. Kvasir colours the code when this file is open as a page.
${examples.map((e) => `\n## ${e.about}\n\n\`\`\`skimra\n${e.code}\n\`\`\`\n${e.said ? `\nSkimra answers:\n\n\`\`\`text\n${e.said}\n\`\`\`\n` : ""}`).join("")}`;

function pictures() {
  const browser = [
    process.env.BROWSER_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].find((path) => path && existsSync(path));
  if (!browser) throw new Error("The pictures need Chrome or Edge. Set BROWSER_PATH.");
  mkdirSync(join(here, "pictures"), { recursive: true });
  for (const e of examples) {
    const rows = [e.code, ...(e.said ? [answer(e.said)] : [])].map((part) => part.split("\n").length);
    // 28 for each row, 40 around each part and 1 above it, 49 for the name, 2 for the edge and 32 on each side.
    const height = rows.reduce((sum, n) => sum + n * 28 + 41, 0) + 49 + 2 - 1 + 64;
    for (const light of [false, true]) {
      const file = join(temporary, "card.html");
      writeFileSync(
        file,
        `<!DOCTYPE html><meta charset="utf-8"><link rel="stylesheet" href="${pathToFileURL(join(here, "code.css"))}"><style>html{background:${light ? "#ebeff5" : "#0d1220"};overflow:hidden}body{margin:32px}</style>${card(e, light)}`,
      );
      const picture = join(here, "pictures", `${e.id}-${light ? "light" : "dark"}.png`);
      const { status, stderr } = spawnSync(browser, ["--headless=new", "--no-first-run", "--hide-scrollbars", "--force-device-scale-factor=2", `--user-data-dir=${join(temporary, "browser")}`, `--window-size=900,${height}`, `--screenshot=${picture}`, pathToFileURL(file).href], { encoding: "utf8" });
      if (status !== 0) throw new Error(stderr);
    }
  }
}

try {
  const files = { "index.html": page, "examples.md": markdown };
  if (process.argv.includes("--check")) {
    const old = Object.keys(files).filter((name) => read(join(here, name)) !== files[name].trimEnd());
    if (old.length) {
      console.error(`Old: ${old.join(", ")}. Run node brand/code/build.mjs`);
      process.exitCode = 1;
    }
  } else {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(here, name), text);
    pictures();
    console.log(`Made ${examples.length} examples in brand/code.`);
  }
} finally {
  rmSync(temporary, { recursive: true, force: true, maxRetries: 5 });
}
