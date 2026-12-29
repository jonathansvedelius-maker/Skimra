// Steps, their history and a line for the places in a real browser: node --test tests/steps.e2e.mjs
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { click, close, has, open, page, type } from "./browser.mjs";

const app = `app Workshop "Verkstaden"
language "sv"
theme { design aquilora }

data Bike {
  name "Cykel": public Text
  state "Läge": public Choice("Inlämnad", "Lagas", "Klar", "Hämtad") = "Inlämnad" steps {
    "Inlämnad" to "Lagas"
    "Lagas" to "Klar", "Inlämnad"
    "Klar" to "Hämtad"
  }
  places 1 where state != "Hämtad"
}

screen Bikes "Cyklar" {
  heading "Cyklar"
  form Bike "Lämna in"
  list Bike by waiting {
    text name
    text state
    if waiting > 0 {
      text "Nummer {waiting} i kön"
    }
    button "Ändra läge" asks state
    history state
    button "Ta bort" { remove }
  }
}
`;
const inRow = (name, code) =>
  `(() => { const row = [...document.querySelectorAll(".row")].find((r) => r.innerText.includes(${JSON.stringify(name)})); return ${code}; })()`;
const press = (name, label) =>
  page.run(inRow(name, `[...row.querySelectorAll("button")].find((b) => b.textContent === ${JSON.stringify(label)}).click()`));

before(() => open(app, "Lämna in"));
after(close);

test("a step is chosen among those there are, and shows in the history", async () => {
  for (const name of ["Röd cykel", "Blå cykel"]) {
    await type("name", name);
    await click("Lämna in");
    await page.until(has(name));
  }
  await page.until(has("Nummer 1 i kön"));
  assert.ok(await page.run(inRow("Röd cykel", `row.innerText.includes("Inget har hänt än.")`)));
  for (const [next, offered] of [["Lagas", ["Inlämnad", "Lagas"]], ["Klar", ["Inlämnad", "Lagas", "Klar"]], ["Hämtad", ["Klar", "Hämtad"]]]) {
    await press("Röd cykel", "Ändra läge");
    const options = await page.run(inRow("Röd cykel", `[...row.querySelectorAll("form select option")].map((o) => o.value).filter(Boolean)`));
    assert.deepEqual(options, offered);
    if (next === "Klar") {
      await page.shot("steps-desktop", 1280);
      await page.shot("steps-mobile", 390);
    }
    await page.run(inRow("Röd cykel", `(row.querySelector("form select").value = "${next}", row.querySelector("form .primary").click())`));
    await page.until(inRow("Röd cykel", `[...row.querySelectorAll(".history li")].some((li) => li.innerText.includes("till ${next}"))`));
  }
  const steps = await page.run(inRow("Röd cykel", `[...row.querySelectorAll(".history li span")].map((s) => s.textContent)`));
  assert.deepEqual(steps, ["Inlämnad till Lagas", "Lagas till Klar", "Klar till Hämtad"]);
  // The place is free again, so the one that waited has it.
  await page.until(`!document.body.innerText.includes("i kön")`);
  await page.shot("history-desktop", 1280);
  await page.shot("history-mobile", 390);
  await page.shot("history-dark", 390, true);
  assert.ok(await page.run("document.documentElement.scrollWidth <= innerWidth"));
});
