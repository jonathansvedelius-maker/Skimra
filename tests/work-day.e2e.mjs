// An app with a space for each event, in a real browser: starting one, its codes, design, language and buttons that remove.
// node --test tests/work-day.e2e.mjs
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { click, close, file, has, open, page, post, type, url, view } from "./browser.mjs";

const JOBS = ["Kratta löv", "Måla staketet", "Rensa rabatten", "Tvätta fönster"];
const EVENT = { name: "Vårstädning", day: "2099-05-22", place: "Föreningsgården", opening: "09:00", minutes: "60", groups: "2" };
// The day that is started, and a visit to it outside the browser.
let base = "";
let ownerCode = "";
let cookie = "";

const source = readFileSync(new URL("../apps/work-day.skim", import.meta.url), "utf8");
const shown = (who = cookie) => view(who, base);
const create = async (data, values) => {
  const { version } = await shown();
  const response = await post(`${base}/create`, { data, values, version }, { cookie });
  assert.equal(response.status, 204, await response.text());
};
const go = async (name, ready) => {
  await page.run(`location.hash = "${name}"`);
  await page.until(has(ready));
};
const style = (selector, name) => page.run(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).${name}`);
const wide = () => page.run("document.documentElement.scrollWidth <= innerWidth");
const nav = () => page.run(`[...document.querySelectorAll("nav a")].map((a) => a.textContent)`);
const agree = () => page.run(`document.querySelector("main .accept input").click()`);
const linkShown = () => page.run(`document.querySelector("main code:not(.pin)").textContent`);
const pin = () => page.run(`[...document.querySelectorAll("main .pin")].at(-1).textContent`);
const comeIn = async (code, role) => {
  await go("enter", "Skriv in din kod");
  await type("code", code);
  await click("Gå in");
  await page.until(`document.querySelector("nav").innerText.includes(${JSON.stringify(role)})`);
};
// Someone with only a code is asked again, because the code is the way back.
const logOut = async () => {
  await click("Logga ut");
  await click("Tryck igen: Logga ut");
};
const step = () => page.run(`document.querySelector("main .part > .way").textContent`);
const visit = async (link, ready) => {
  await page.send("Page.navigate", { url: link });
  await page.until(has(ready));
};

// Text that is too faint, and pages that are too wide, at the sizes people use.
async function readable(name) {
  for (const theme of ["dark", "light"]) {
    await page.run(`document.documentElement.dataset.theme = "${theme}"`);
    // Colours change gradually, and a busy computer takes longer.
    await page.run("Promise.all(document.getAnimations().map((a) => a.finished)).then(() => true)");
    assert.deepEqual(await page.run(UNREADABLE), [], `${name} in ${theme}`);
  }
  for (const width of [320, 390, 1440]) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
    assert.ok(await wide(), `${name} is too wide at ${width}`);
  }
  await page.shot(name, 1440);
  await page.shot(`${name}-mobile`, 390);
}

const welcome = "Ordna en arbetsdag i föreningen";
before(() => open(source, welcome));
after(close);

test("anyone can start a day from the front page, in Swedish and the Aquilora design", async () => {
  assert.equal(await page.run("document.documentElement.lang"), "sv");
  assert.equal(await page.run("document.title"), "Arbetsdag");
  assert.equal(await page.run(`document.fonts.load("500 16px Geist").then((f) => f.length)`), 1);
  assert.equal(await page.run(`document.querySelector("#top img").naturalWidth > 0`), true);
  await readable("front");
  for (const mode of ["dark", "light"]) {
    await page.run(`document.documentElement.dataset.theme = "${mode}"`);
    await page.run("Promise.all(document.getAnimations().map((a) => a.finished)).then(() => true)");
    await page.shot(`welcome-${mode}`, 1440, mode === "dark");
    await page.shot(`welcome-mobile-${mode}`, 390, mode === "dark");
  }
  await page.run('document.querySelector(".questions summary").focus()');
  for (const type of ["rawKeyDown", "keyUp"]) {
    await page.send("Input.dispatchKeyEvent", { type, key: " ", code: "Space", windowsVirtualKeyCode: 32 });
  }
  await page.until(has("Du behöver ingen kod."));
  await readable("answer");
  await page.run('document.querySelector("main .way").click()');
  await page.until(has("Koden är din nyckel"));
  assert.equal(await page.run("document.activeElement.tagName"), "H1");
  await page.run('document.querySelector("main .back").click()');
  await page.until(has(welcome));
  assert.equal(await page.run('document.activeElement.matches("main .way")'), true);
  await page.run('document.activeElement.click()');
  await page.until(has("Koden är din nyckel"));
  await readable("create");
  // Someone who has made the text twice as large gets all of it twice as large, and it still fits.
  await page.send("Page.setFontSizes", { fontSizes: { standard: 32, fixed: 26 } });
  await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
  assert.ok(await page.run('["h1", "label", "input", "button"].every((e) => parseFloat(getComputedStyle(document.querySelector("main " + e)).fontSize) >= 32)'));
  assert.ok(await wide());
  await page.shot("create-large-text", 390);
  await page.send("Page.setFontSizes", { fontSizes: { standard: 16, fixed: 13 } });

  // Nothing is made before the terms are accepted, and they can be read first.
  await type("name", EVENT.name);
  await type("_mail", "inte en adress");
  await click("Skapa");
  await page.until(has("Godta villkoren först."));
  assert.equal(await page.run(`document.activeElement === document.querySelector("main .accept input")`), true);
  await page.run(`document.querySelector("main .accept summary").click()`);
  await page.until(has("är personuppgiftsansvarig"));
  assert.equal(await page.run(`document.querySelector("main .terms a").getAttribute("href")`), "mailto:kontakt@example.se");
  await readable("terms");
  await agree();
  await click("Skapa");
  await page.until(has("Fyll i Datum."));
  assert.equal(await page.run("document.activeElement.dataset.field"), "day");
  assert.equal(await page.run(`document.activeElement.getAttribute("aria-invalid")`), "true");
  for (const [name, value] of Object.entries(EVENT)) await type(name, value);
  await click("Skapa");
  await page.until(has("Det är ingen e-postadress."));
  await type("_mail", "anna@example.se");
  await click("Skapa");
  await page.until(has("Spara din kod nu"));
  ownerCode = await pin();
  const link = await linkShown();
  base = new URL(link).pathname;
  assert.match(link, new RegExp(`^${url}/s/[a-z0-9]{8}$`));
  assert.match(ownerCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.ok(decodeURIComponent(await page.run(`document.querySelector("main .link a").href`)).includes(`${link}\nKod: ${ownerCode}`));
  await readable("save-the-code");

  await click("Fortsätt");
  await page.until(`document.querySelector("nav").innerText.includes("Arrangör")`);
  assert.equal(await page.run("location.hash"), "");
  assert.ok((await nav()).includes("Gör schemat") && (await nav()).includes("Länk och koder"));
  // The organiser starts with what to do first, and not on the empty schedule that everyone sees.
  assert.ok(await page.run(has("Gör det här nu")));
  assert.equal(await step(), "Lägg in uppgifter");
  assert.equal((await nav())[0], "Översikt");
  assert.ok((await page.run(`document.querySelector("nav").innerText`)).indexOf("Det alla ser") > 0);
  await readable("start");
  // The new code is handed over without ever being part of an address.
  assert.ok(page.visited.some((at) => at.endsWith(base)), page.visited.join("\n"));
  assert.ok(!page.visited.some((at) => at.includes("#")), page.visited.join("\n"));
  const entered = await post(`${base}/enter`, { code: ownerCode });
  cookie = entered.headers.get("set-cookie").split(";")[0];
});

test("the entry page keeps what is typed when the app is updated, and can be read in an older browser", async () => {
  await visit(url, welcome);
  await type("link", "/s/halv");
  await page.run('document.querySelector(".questions details").open = true');
  writeFileSync(file, source.replace('"Arbetsdag"', '"Städdag"'));
  await page.until('document.title === "Städdag"');
  assert.equal(await page.run('document.querySelector("main input").value'), "/s/halv");
  assert.equal(await page.run('document.querySelector(".questions details").open'), true);
  writeFileSync(file, source);
  await page.until('document.title === "Arbetsdag"');
  // Safari before 17.5 does not know light-dark(), and white text on nothing cannot be read.
  await page.run(`(async () => {
    for (const link of document.querySelectorAll("link[rel=stylesheet]")) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync((await (await fetch(link.href)).text()).replaceAll("light-dark(", "unknown("));
      document.adoptedStyleSheets.push(sheet);
      link.disabled = true;
    }
    document.documentElement.dataset.theme = "light";
    await Promise.all(document.getAnimations().map((a) => a.finished));
  })()`);
  assert.deepEqual(await page.run(UNREADABLE), []);
  assert.equal(await page.run('getComputedStyle(document.querySelector("main .primary")).backgroundColor'), "rgb(18, 74, 233)");
  await visit(`${url}${base}`, "Gör det här nu");
});

test("the public link only looks, and another role gets a code of its own", async () => {
  const outside = JSON.stringify(await shown(""));
  assert.ok(!outside.includes("Planning") && !outside.includes("Entries"));
  const { version } = await shown("");
  assert.equal((await post(`${base}/act`, { action: 0, version })).status, 401);
  assert.equal((await post(`${base}/create`, { data: "Info", values: { title: "x", message: "y" }, version })).status, 401);

  await go("codes", "Publik länk");
  assert.equal(await linkShown(), `${url}${base}`);
  await readable("codes");
  await click("Ny kod för Funktionär");
  await click("Tryck igen: Ny kod för Funktionär");
  await page.until(`document.querySelectorAll("main .pin").length === 1`);
  const crew = await pin();
  await readable("new-code");

  await logOut();
  await page.until(`!document.querySelector("nav").innerText.includes("Arrangör")`);
  assert.deepEqual(await nav(), ["Schema", "Inför dagen", "Anmäl dig", "Jag har en kod"]);
  // Return on a phone. Only links from this site are followed.
  await page.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await visit(url, welcome);
  for (const bad of ["", "K7QF", "https://example.org" + base, "//example.org" + base, `https://${new URL(url).host}@example.org${base}`, `${url}.example.org${base}`]) {
    await type("link", bad);
    await click("Öppna");
    await page.until(has("klistra in hela länken"));
    assert.equal(await page.run("location.href"), url + "/");
    assert.equal(await page.run("document.activeElement.name"), "link");
    assert.ok(await wide());
  }
  // The code is enough, however it is written, and is never seen in the address.
  await type("link", "AAAA-AAAA");
  await click("Öppna");
  await page.until(has("Koden stämmer inte."));
  assert.equal(await page.run("document.activeElement.name"), "link");
  for (const right of [ownerCode, ` ${ownerCode.replace("-", " ").toLowerCase()} `, `${url}${base}Kod: ${ownerCode}`]) {
    await visit(url, welcome);
    await type("link", right);
    await click("Öppna");
    await page.until(`document.querySelector("nav")?.innerText.includes("Översikt")`);
    assert.equal(await page.run("location.href"), url + base, right);
    await logOut();
    await page.until(`!document.querySelector("nav").innerText.includes("Översikt")`);
  }
  await visit(url, welcome);
  await type("link", url + base);
  await click("Öppna");
  await page.until(has("Schema"));
  assert.equal(await page.run("location.pathname"), base);
  assert.ok(!(await nav()).includes("Översikt"));
  // However it was copied, only the space is kept: never a code, and nothing that comes after.
  const upper = base.replace(/[a-z0-9]{8}$/, (id) => id.toUpperCase());
  for (const link of [`${url}${base}#${ownerCode}`, `${url}${base}#${ownerCode.replace("-", "")}`, `${url}${base}#${ownerCode.toLowerCase()}`, `${base}?code=${ownerCode}`, `${url}${base}Kod: AAAA-AAAA`, url.toUpperCase() + upper]) {
    await visit(url, welcome);
    await type("link", link);
    await click("Öppna");
    await page.until(has("Schema"));
    assert.equal(await page.run("location.href"), url + base, link);
  }
  // A link to one of the screens, copied without what comes before the address.
  await visit(url, welcome);
  await type("link", `${new URL(url).host}${base}#Register`);
  await click("Öppna");
  await page.until('document.querySelector("main h1")?.innerText !== "Schema"');
  assert.equal(await page.run("location.pathname + location.hash"), `${base}#Register`);
  await visit(`${url}${base}#enter`, "Skriv in din kod");
  assert.equal(await page.run("location.hash"), "#enter");
  assert.ok(await wide());
  // The link alone lets nobody in, and neither does a wrong code.
  await readable("enter");
  await type("code", "AAAA-AAAA");
  await click("Gå in");
  await page.until(has("Koden stämmer inte."));
  // Small letters and no line will do.
  await comeIn(crew.toLowerCase().replace("-", ""), "Funktionär");
  assert.ok((await nav()).includes("Under dagen") && !(await nav()).includes("Gör schemat"));
  assert.equal(await page.run("location.href"), `${url}${base}`);
  await logOut();
  await page.until(`!document.querySelector("nav").innerText.includes("Funktionär")`);
  await comeIn(ownerCode, "Arrangör");
});

test("the organiser plans the day", async () => {
  for (const title of JOBS) await create("Job", { title });
  await go("Start", "4 uppgifter är inlagda.");
  assert.equal(await step(), "Skapa schemat");
  await page.run(`document.querySelector("main .part > .way").click()`);
  await page.until(has("minuter per pass"));
  // The keyboard goes on from here and not from the menu.
  assert.equal(await page.run("document.activeElement.id"), "main");
  await click("Skapa schemat");
  await page.until(has("Kontroll av schemat"));
  await page.shot("planning", 1280);
  await page.shot("planning-mobile", 390);
  assert.equal((await shown()).screens[0].nodes.at(-1).items.length, 4);
  // The way back is at the top of every page, and there the next step has changed.
  await page.run(`document.querySelector("main > .back").click()`);
  await page.until(has("4 pass saknar ansvarig."));
  assert.equal(await step(), "Välj ansvariga");
  assert.equal(await page.run(`document.querySelectorAll("main > .back").length`), 0);
  await page.run(`location.hash = "codes"`);
  await page.until(has("Publik länk"));
  assert.equal(await page.run(`document.querySelector("main > .back").textContent`), "Översikt");
  await go("Planning", "Kontroll av schemat");
});

test("what was ended by mistake can be opened again", async () => {
  await go("Live", "Starta");
  await click("Starta");
  await page.until(has("Passet är klart"));
  await click("Passet är klart");
  await page.until(has("Klara pass"));
  await page.run(`[...document.querySelectorAll("main .part")].find((p) => p.innerText.startsWith("Klara pass")).querySelector("button").click()`);
  await page.until(`!${has("Klara pass")}`);
  await go("Planning", "Kontroll av schemat");
});

// Every button and link against what is really behind it.
const UNREADABLE = `(() => {
  const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgba = (color) => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
    return [...canvas.getImageData(0, 0, 1, 1).data];
  };
  const light = (color) => {
    const [r, g, b] = rgba(color).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const behind = (e) => (rgba(getComputedStyle(e).backgroundColor)[3] ? getComputedStyle(e).backgroundColor : behind(e.parentElement));
  return [...document.querySelectorAll("button, a, p, h1, h2, label, strong, summary")]
    .filter((e) => e.offsetParent && (e.textContent.trim() || e.matches(".theme")))
    .filter((e) => {
      const [a, b] = [light(getComputedStyle(e).color), light(behind(e))].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05) < 4.5;
    })
    .map((e) => e.outerHTML.slice(0, 80));
})()`;

test("a button that removes has to be pressed twice", async () => {
  await page.shot("wide", 1280);
  await click("Ta bort schemat");
  await page.until(has("Tryck igen: Ta bort schemat"));
  assert.ok(await page.run(has("Kontroll av schemat")));
  await click("Tryck igen: Ta bort schemat");
  // The instructions mention this button even before the deletion has finished.
  await page.until(`[...document.querySelectorAll("main button")].some((b) => b.textContent === "Skapa schemat")`);
  assert.ok(!(await page.run(has("Kontroll av schemat"))));
  await click("Skapa schemat");
  await page.until(has("Kontroll av schemat"));
});

test("every screen fits a phone and a computer, in light and dark", async () => {
  await create("Helper", { name: "Dag", phone: "070-123 45 67" });
  await create("Info", { title: "Parkering", message: "Parkera vid ladan. Det är fem minuters gång till gården, så kom i god tid." });
  const { screens } = await shown();
  for (const { name, nodes } of screens) {
    await go(name, nodes[0].value);
    await readable(name);
  }
  await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: false });
  assert.equal(await style("nav", "display"), "none");
  await click("Meny");
  assert.equal(await page.run(`document.querySelector(".menu").textContent`), "Stäng");
  assert.equal(await style("nav", "display"), "flex");
  assert.equal(await page.run(`new Set([...document.querySelectorAll("nav a")].map((a) => a.getBoundingClientRect().left)).size`), 1, "the menu lines up");
  await page.shot("menu-mobile", 390);
  const light = await style("body", "backgroundColor");
  await page.run(`document.querySelector('[role="switch"]').click()`);
  assert.notEqual(await style("body", "backgroundColor"), light);
  await go("Live", "Avprickning");
  await page.shot("live-dark", 1280);
  await page.send("Page.reload");
  await page.until(has("Avprickning"));
  assert.equal(await page.run("document.documentElement.dataset.theme"), "dark");
  // Paper is white, also in dark mode, and has nothing to press.
  await go("Schedule", "Schema");
  await page.send("Emulation.setEmulatedMedia", { media: "print" });
  assert.equal(await style("main", "backgroundColor"), "rgb(255, 255, 255)");
  assert.deepEqual(await page.run(UNREADABLE), []);
  assert.equal(await style("#top", "display"), "none");
  await page.shot("schedule-print", 800, false, "print");
  await page.send("Emulation.setEmulatedMedia", { media: "" });
});

test("somebody signs up by the public link, and the organiser lets them in", async () => {
  await go("Entries", "Anmälan är stängd.");
  await click("Öppna anmälan");
  await page.until(has("Stäng anmälan"));
  await logOut();
  await page.until(`!document.querySelector("nav").innerText.includes("Arrangör")`);
  await go("Register", "Arrangören godkänner anmälan");
  assert.ok(await page.run(has("Därför frågar vi: Nå den som har anmält sig")));
  assert.ok(await page.run(has("Det tas bort när inget har ändrats på 180 dagar.")));
  await readable("register");
  await type("name", "Eva");
  await type("phone", "070-000 00 99");
  await click("Skicka anmälan");
  await page.until(has("Godta villkoren först."));
  await agree();
  await click("Skicka anmälan");
  await page.until(`document.getElementById("status").textContent === "Skickat."`);
  // The next person is asked again.
  assert.equal(await page.run(`document.querySelector("main .accept input").checked`), false);
  assert.equal(await page.run(`document.querySelector(".foot").checkVisibility()`), false);
  await go("Schedule", "Pass");
  assert.equal(await page.run(`document.querySelector(".foot").checkVisibility()`), true);
  assert.equal(await page.run(`document.getElementById("made").innerText`), "Gjord med Skimra");
  await go("Register", "Arrangören godkänner anmälan");
  assert.ok(!JSON.stringify(await shown("")).includes("Eva"));

  await comeIn(ownerCode, "Arrangör");
  await go("Entries", "Eva");
  await readable("entries");
  await click("Godkänn");
  // It takes the request away, so it is pressed twice.
  await click("Tryck igen: Godkänn");
  await page.until(`!${has("Väntar på godkännande")}`);
  assert.ok(await page.run(has("Eva")));
  assert.ok(!JSON.stringify(await shown("")).includes("Eva"), "who takes part is not public");
});

test("removing everything ends the day and its codes", async () => {
  await go("Finish", "Radera allt");
  await click("Radera allt");
  await click("Tryck igen: Radera allt");
  await page.until(has("Det här har tagits bort, eller så är länken fel."));
  await readable("removed");
  await visit(`${url}${base}`, "Det här har tagits bort, eller så är länken fel.");
  await visit(url, welcome);
  await type("link", url + base);
  await click("Öppna");
  await page.until(has("Det här har tagits bort, eller så är länken fel."));
});
