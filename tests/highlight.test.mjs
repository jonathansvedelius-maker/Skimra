// The colours of code in pages: brand/code.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import "../brand/code/highlight.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");
const plain = (html) => html.replace(/<\/?span[^>]*>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
// `word:data type:Child`, without what has no colour.
const kinds = (source) => [...skimraHighlight(source).matchAll(/<span class="sk-(\w+)">(.*?)<\/span>/g)].map(([, k, t]) => `${k}:${plain(t)}`).join(" ");

test("no code is lost or changed, in any app", () => {
  const files = spawnSync("git", ["ls-files", "*.skim"], { cwd: root, encoding: "utf8" }).stdout.trim().split("\n");
  assert(files.length > 100);
  for (const file of files) assert.equal(plain(skimraHighlight(read(file))), read(file), file);
  for (const odd of ['"', '"a\\', '"{', '"{"', "{", "\\", "å 漢 🎈", "a\r\nb", ""]) assert.equal(plain(skimraHighlight(odd)), odd);
});

test("code cannot become a part of the page", () => {
  const html = skimraHighlight('text "<img src=x onerror=alert(1)>{"</span><script>"}" // <b>&amp;');
  assert.deepEqual([...html.matchAll(/<(?!\/?span)/g)], []);
  assert(!/<span(?! class="sk-\w+">)/.test(html));
});

test("where a word stands decides its colour", () => {
  assert.equal(kinds('data Child "Barn" {'), 'word:data type:Child string:"Barn" sign:{');
  assert.equal(kinds('phone "Telefon": public Text'), 'name:phone string:"Telefon" sign:: value:public type:Text');
  assert.equal(kinds("phone number"), "word:phone");
  assert.equal(kinds("text phone"), "word:text");
  assert.equal(kinds("uses Child.phone"), "word:uses type:Child sign:. name:phone");
  assert.equal(kinds("keep 30 days after ended"), "word:keep number:30 word:days word:after");
  assert.equal(kinds("list Lot where days has x"), "word:list type:Lot word:where word:has");
  assert.equal(kinds('"{name} {f("}")} a"'), 'string:" hole:{name} string:  hole:{f("}")} string: a"');
  assert.equal(kinds("day < 2026-12-24 // why: x"), "sign:< number:2026-12-24 comment:// why: x");
  assert.equal(kinds("count(Slot)"), "call:count sign:( type:Slot sign:)");
});

test("a long line without an end does not stop the page", () => {
  // Its own work, not the time on the clock: the other suites run at the same time.
  const before = process.cpuUsage();
  for (const part of ["{", '{"', "{a "]) skimraHighlight(`"${part.repeat(100_000)}`);
  const { user, system } = process.cpuUsage(before);
  const spent = (user + system) / 1000;
  assert(spent < 2000, `${spent} ms`);
});

test("the words are the same as in the editor", () => {
  const grammar = JSON.parse(read("editors/vscode/syntaxes/skimra.tmLanguage.json")).repository;
  const words = (name) => grammar[name].match.match(/\(([^()]+)\)/)[1].split("|");
  for (const word of ["declarations", "logical", "keywords"].flatMap(words)) {
    const source = ["days", "hours"].includes(word) ? `1 ${word}` : word;
    assert(kinds(source).endsWith(`word:${word}`), word);
  }
  for (const word of ["modifiers", "constants"].flatMap(words)) assert.equal(kinds(word), `value:${word}`);
});

test("every colour can be read on its background", () => {
  const light = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const looks = [...read("brand/code/code.css").matchAll(/^\.skimra(?:\.light)? \{([^}]+)\}/gm)];
  assert.equal(looks.length, 2);
  for (const [, body] of looks) {
    const { back, edge, ...inks } = Object.fromEntries([...body.matchAll(/--(\w+): (#\w{6})/g)].map(([, name, hex]) => [name, hex]));
    assert.equal(Object.keys(inks).length, 15);
    for (const [name, hex] of Object.entries(inks)) {
      const [high, low] = [light(hex), light(back)].sort((a, b) => b - a);
      assert((high + 0.05) / (low + 0.05) >= 4.5, `${name} ${hex} on ${back}`);
    }
  }
});

test("the examples are what Skimra says now", () => {
  const { status, stderr } = spawnSync(process.execPath, [join(root, "brand/code/build.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(status, 0, stderr);
});
