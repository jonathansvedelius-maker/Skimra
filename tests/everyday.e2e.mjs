// Searching and downloading in a real browser: node --test tests/everyday.e2e.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { click, close, file, has, open, page, pause, post, view } from "./browser.mjs";

const app = (heading) => `app Members
data Member { name: Text phone: Text gone: Bool = false keep 90 days }
purpose Contact { reason "Reach the members" uses Member.name, Member.phone }
screen All for Contact {
  heading "${heading}"
  form Member
  list Member where not gone search name, phone by name empty "No members yet." { text name text phone button "Leave" { gone = true } }
  export Member where not gone by name "Download the list" { name, phone }
}
screen Left for Contact { list Member where gone { text name } }
`;
const rows = `[...document.querySelectorAll(".row p:first-child")].map((p) => p.textContent).join()`;
const field = `document.querySelector("input[type=search]")`;
const press = async (key, code) => {
  for (const type of ["keyDown", "keyUp"]) {
    await page.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
  }
};
const write = (text) => page.send("Input.insertText", { text });
const add = async (name, phone) => {
  const { version } = await view();
  assert.equal((await post("/create", { data: "Member", values: { name, phone }, version })).status, 204);
};

before(() => open(app("Members"), "No members yet."));
after(close);

test("typing shows fewer rows, and the field keeps its focus and text", async () => {
  for (const [name, phone] of [["Anna", "070-1"], ["Bo", "070-2"], ["Hanna", "=1+1"]]) await add(name, phone);
  await page.until(`${rows} === "Anna,Bo,Hanna"`);
  await page.run(`document.querySelector("form button").focus()`);
  // The field is what comes next with the keyboard, and it has a name.
  await press("Tab", 9);
  assert.ok(await page.run(`document.activeElement === ${field}`));
  assert.equal(await page.run(`${field}.labels[0].textContent`), "Search: Name, Phone");
  await write("ann");
  await page.until(`${rows} === "Anna,Hanna"`);
  assert.deepEqual(
    await page.run(`(() => { const p = document.querySelector(".search p"); return [p.textContent, p.getAttribute("role")]; })()`),
    ["Found: 2", "status"],
  );
  await page.shot("search-desktop", 1280);
  await page.shot("search-mobile", 390);
  // Someone else adds one while this person is writing.
  await write("a");
  await add("Joanna", "070-3");
  await page.until(`${rows} === "Anna,Hanna,Joanna"`);
  assert.ok(await page.run(`document.activeElement === ${field} && ${field}.value === "anna" && ${field}.selectionStart === 4`));
  await write(" 9");
  await page.until(has("Nothing matches the search."));
  assert.ok(!(await page.run(has("No members yet."))));
  assert.ok(!(await page.run("location.href + JSON.stringify(localStorage) + JSON.stringify(sessionStorage)")).includes("anna"));
});

test("the search is still there after another screen and a new version", async () => {
  await page.run(`(() => { ${field}.value = "bo"; ${field}.dispatchEvent(new Event("input")); })()`);
  await page.until(`${rows} === "Bo"`);
  await page.run(`location.hash = "Left"`);
  await page.until(`${field} === null`);
  await page.run(`location.hash = "All"`);
  await page.until(`${field}?.value === "bo" && ${rows} === "Bo"`);
  writeFileSync(file, app("All members"));
  await page.until(has("All members"));
  await page.until(`${rows} === "Bo" && document.querySelector(".search p").textContent === "Found: 1"`);
  await page.run(`(() => { ${field}.value = ""; ${field}.dispatchEvent(new Event("input")); })()`);
  await page.until(`${rows} === "Anna,Bo,Hanna,Joanna"`);
});

test("showing more opens a new connection, and the search goes with it", async () => {
  const { version } = await view();
  const values = Array.from({ length: 120 }, (_, i) => ({ name: `Player ${i + 100}`, phone: "1" }));
  for (const each of values) assert.equal((await post("/create", { data: "Member", values: each, version })).status, 204);
  await page.run(`${field}.focus()`);
  await write("player");
  const count = `document.querySelectorAll(".row").length`;
  await page.until(`${count} === 100 && document.querySelector(".search p").textContent === "Found: 120"`);
  // Rows that do not match must not show up on the way.
  await page.run(`window.others = 0; new MutationObserver(() => { if (${rows}.includes("Anna")) window.others += 1; }).observe(document.querySelector("main"), { childList: true, subtree: true })`);
  await page.run(`document.querySelector("button.more").click()`);
  await page.until(`${count} === 120`);
  assert.deepEqual(await page.run(`[window.others, ${field}.value]`), [0, "player"]);
});

test("the list is downloaded as a file with every record, whatever is searched for", async () => {
  const folder = mkdtempSync(join(tmpdir(), "skimra-download-"));
  try {
    const browser = await page.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: folder });
    assert.ok(!browser.error, JSON.stringify(browser.error));
    await click("Download the list");
    await page.until(`document.querySelector("#status").textContent === "Downloaded."`);
    const ready = () => readdirSync(folder).find((name) => name.endsWith(".csv"));
    for (let i = 0; i < 200 && !ready(); i++) await pause(25);
    assert.match(ready() ?? "", /^Members, All \d{4}-\d\d-\d\d\.csv$/);
    const lines = readFileSync(join(folder, ready()), "utf8").split("\r\n");
    assert.equal(lines[0], '\ufeff"Name","Phone"');
    assert.equal(lines.length, 126);
    assert.ok(lines.includes('"Anna","070-1"') && lines.includes(`"Hanna","'=1+1"`), lines.slice(0, 5).join());
    assert.equal(await page.run("document.activeElement.textContent"), "Download the list");
    assert.equal(await page.run("location.hash"), "#All");
    await page.run("document.activeElement.scrollIntoView()");
    await page.shot("export-desktop", 1280);
    await page.shot("export-mobile", 390);
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
