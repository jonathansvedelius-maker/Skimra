// Browser test for Decimal and Choices form fields and asks, in desktop and phone width.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { click, close, has, open, page, type } from "./browser.mjs";

const source = `app Kiosk "Kioskpriser"
language "sv"
theme { design aquilora }

data Vara {
  namn: public Text
  pris: public Decimal(2)
  dagar "Öppna dagar": public Choices("Mån", "Tis", "Ons", "Tor", "Fre")
}

screen Prislista {
  heading "Kioskpriser"
  text "Snittpris: {average(Vara.pris) else 0.00} kr · Lägst: {least(Vara.pris) else 0.00} kr · Högst: {most(Vara.pris) else 0.00} kr"
  form Vara "Lägg till vara"
  list Vara by pris empty "Inga varor ännu." {
    text "{namn} — {pris} kr ({dagar})"
    button "Ändra" asks pris, dagar
  }
}
`;

before(() => open(source, "Inga varor ännu."));
after(close);

test("Decimal and Choices fields work in form and asks, on desktop and phone", async () => {
  // Verify inputMode="decimal" and fieldset.choices with 5 checkboxes
  const info = await page.run(`(() => {
    const pris = document.querySelector('input[data-field="pris"]');
    const set = document.querySelector('fieldset[data-field="dagar"]');
    const boxes = [...set.querySelectorAll('input[type="checkbox"]')].map(b => b.value);
    return { inputMode: pris.inputMode, legend: set.querySelector('legend').textContent, boxes };
  })()`);
  assert.equal(info.inputMode, "decimal");
  assert.equal(info.legend, "Öppna dagar");
  assert.deepEqual(info.boxes, ["Mån", "Tis", "Ons", "Tor", "Fre"]);

  // Take screenshots of the form with Decimal + Choices in desktop & phone widths
  await page.shot("values-form-desktop", 1280);
  await page.shot("values-form-mobile", 390);

  // Invalid decimal (>2 decimals) shows error and marks field invalid
  await type("namn", "Kaffe");
  await type("pris", "12,555");
  await click("Lägg till vara");
  await page.until(`document.querySelector('input[data-field="pris"]').getAttribute("aria-invalid") === "true"`);
  await page.until(has("högst 2 decimaler"));

  // Submit with Swedish comma and ticked checkboxes
  await type("pris", "12,50");
  await page.run(`
    for (const val of ["Mån", "Ons", "Fre"]) {
      document.querySelector('fieldset[data-field="dagar"] input[value="' + val + '"]').click();
    }
  `);
  await click("Lägg till vara");
  await page.until(has("Kaffe — 12,50 kr (Mån, Ons, Fre)"));

  // Form resets checkboxes after submit
  const remainingChecked = await page.run(`document.querySelectorAll('fieldset[data-field="dagar"] input:checked').length`);
  assert.equal(remainingChecked, 0);

  // Submit second item using dot in Swedish
  await type("namn", "Kanelbulle");
  await type("pris", "22.50");
  await page.run(`document.querySelector('fieldset[data-field="dagar"] input[value="Tis"]').click()`);
  await click("Lägg till vara");
  await page.until(has("Kanelbulle — 22,50 kr (Tis)"));
  await page.until(has("Snittpris: 17,50 kr · Lägst: 12,50 kr · Högst: 22,50 kr"));

  // Open asks on first row and verify prefilled Decimal (with comma) and Choices checkboxes
  await page.run(`document.querySelector('.row .ask button').click()`);
  await page.until(`document.querySelector('.row .ask form:not([hidden])') !== null`);
  const asked = await page.run(`(() => {
    const form = document.querySelector('.row .ask form');
    const pris = form.querySelector('input[data-field="pris"]').value;
    const dagar = [...form.querySelectorAll('fieldset[data-field="dagar"] input:checked')].map(b => b.value);
    return { pris, dagar };
  })()`);
  assert.equal(asked.pris, "12,50");
  assert.deepEqual(asked.dagar, ["Mån", "Ons", "Fre"]);

  await page.shot("values-asks-desktop", 1280);
  await page.shot("values-asks-mobile", 390);

  // Update via asks
  await page.run(`(() => {
    const form = document.querySelector('.row .ask form');
    form.querySelector('input[data-field="pris"]').value = "15,00";
    form.querySelector('fieldset[data-field="dagar"] input[value="Ons"]').click();
    form.querySelector('fieldset[data-field="dagar"] input[value="Tor"]').click();
  })()`);
  await click("Spara");
  await page.until(has("Kaffe — 15,00 kr (Mån, Tor, Fre)"));
  await page.until(has("Snittpris: 18,75 kr · Lägst: 15,00 kr · Högst: 22,50 kr"));
});
