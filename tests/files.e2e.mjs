import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { click, close, has, open, page, type } from "./browser.mjs";

const source = readFileSync(new URL("../apps/files.skim", import.meta.url), "utf8");
before(() => open(source, "No faults yet."));
after(close);

test("a heavy photo is made smaller before it is sent", async () => {
  await type("title", "Large");
  await page.run(`(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 4000;
    canvas.height = 3000;
    const pen = canvas.getContext("2d");
    const noise = pen.createImageData(4000, 3000);
    for (let i = 0; i < noise.data.length; i++) noise.data[i] = i % 4 === 3 ? 255 : (i * 7919) % 251;
    pen.putImageData(noise, 0, 0);
    const blob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.95));
    window.heavy = blob.size;
    const dt = new DataTransfer();
    dt.items.add(new File([blob], "IMG_1.jpg", { type: "image/jpeg" }));
    document.querySelector("[data-field=photo]").files = dt.files;
  })()`);
  assert.ok((await page.run("heavy")) > 1_500_000);
  await click("Report fault");
  await page.until("document.querySelector('img.photo')?.naturalWidth === 2560");
  await click("Remove");
  await click("Press again: Remove");
  await page.until(has("No faults yet."));
});

test("a misleading filename is refused, a photo and a download survive reload", async () => {
  await type("title", "Broken window");
  await page.run(`(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["<script>alert(1)</script>"], "photo.png", {type:"image/png"}));
    document.querySelector('[data-field=photo]').files = dt.files;
  })()`);
  await click("Report fault");
  await page.until(has("Invalid file"));
  await page.run(`(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 224;
    canvas.height = 144;
    const c = canvas.getContext("2d");
    c.fillStyle = "#245257";
    c.fillRect(0,0,224,144);
    c.fillStyle = "#c8e8ec";
    for (const x of [8,116]) for (const y of [8,76]) c.fillRect(x,y,100,60);
    c.strokeStyle = "#245257";
    c.lineWidth = 2;
    c.beginPath(); c.moveTo(134,8); c.lineTo(164,40); c.lineTo(151,50); c.lineTo(172,66); c.stroke();
    for (const name of ["photo", "receipt"]) {
      const dt = new DataTransfer();
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      dt.items.add(new File([blob], "window.png", {type:"image/png"}));
      document.querySelector('[data-field='+name+']').files = dt.files;
    }
  })()`);
  await click("Report fault");
  await page.until(has("Broken window"));
  await page.run("location.reload()");
  await page.until("document.querySelector('img.photo')?.naturalWidth === 224");
  await page.until(has("Download receipt"));
  for (const width of [1280, 390]) {
    await page.shot("files-" + width, width);
    assert.ok(await page.run("document.documentElement.scrollWidth <= innerWidth"));
  }
  // Changing the title keeps the photo. It goes only when that is chosen.
  await click("Change");
  await page.run(`(() => {
    const title = document.querySelector('.list [data-field=title]') ?? document.querySelectorAll('[data-field=title]')[1];
    title.value = "Mended window";
  })()`);
  await click("Save");
  await page.until(has("Mended window"));
  assert.equal(await page.run("document.querySelector('img.photo')?.naturalWidth"), 224);
  await click("Change");
  await page.shot("files-change", 390);
  await page.run("[...document.querySelectorAll('.upload label')].find((l) => l.innerText.includes('Remove the file') && l.offsetParent).click()");
  await click("Save");
  await page.until(has("No photo"));
  assert.equal(await page.run("document.querySelector('img.photo')"), null);
});
