import { word } from "./words.js";

const startPath = new URL(".", import.meta.url).pathname;
const top = document.getElementById("top");
const nav = document.getElementById("nav");
const main = document.getElementById("main");
const errors = document.getElementById("errors");
const status = document.getElementById("status");
let state = null;
// The part of the address that is one space, or nothing.
// Beside another page, Skimra's own are under a folder, and pages here lead to others there.
const under = startPath.slice(0, -1);
const base = location.pathname.slice(under.length).match(/^\/s\/[a-z0-9]{8}/)?.[0] ?? "";

function make(tag, className) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  return element;
}

const say = (text, values) => word(state?.language, text, values);

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

let hide;
function tell(text) {
  clearTimeout(hide);
  status.textContent = text;
  if (text) hide = setTimeout(() => tell(""), 5000);
}

// A photo from a phone is made smaller before it is sent, which also makes it a kind that every browser can show.
const HEAVY = 1_500_000;
const LONGEST_SIDE = 2560;
async function lighter(file) {
  if (!file.type.startsWith("image/") || file.size <= HEAVY) return file;
  try {
    const picture = await createImageBitmap(file);
    const scale = Math.min(1, LONGEST_SIDE / Math.max(picture.width, picture.height));
    const canvas = make("canvas");
    canvas.width = Math.round(picture.width * scale);
    canvas.height = Math.round(picture.height * scale);
    const pen = canvas.getContext("2d");
    pen.fillStyle = "#fff";
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close();
    const made = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.85));
    return made && made.size < file.size ? made : file;
  } catch {
    // The server says what is wrong with it.
    return file;
  }
}

// `problem` holds the message and the field it is about, `data` what the server answered.
async function send(path, content) {
  try {
    const body = { ...content, version: state?.version };
    const blobs = [], sizes = [];
    if (body.values) {
      body.values = { ...body.values };
      for (const [name, value] of Object.entries(body.values)) {
        if (!(value instanceof Blob)) continue;
        const blob = await lighter(value);
        blobs.push(blob);
        sizes.push([name, blob.size]);
        body.values[name] = null;
      }
    }
    const response = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": blobs.length ? "application/x-skimra-files" : "application/json" },
      body: blobs.length ? new Blob([JSON.stringify([body, sizes]) + "\n", ...blobs]) : JSON.stringify(body),
    });
    if (response.status === 204) return {};
    const data = await response.json();
    return response.ok ? { data } : { problem: data };
  } catch {
    return { problem: { message: say("The server is not responding.") } };
  }
}

// Null when it went well.
const post = async (path, content) => (await send(path, content)).problem ?? null;

// Gives the person a file. It is never at an address that someone else could open.
function keepFile({ name, text }) {
  const link = make("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

let reports = 0;
// Shows what went wrong under the fields, and marks the field to change.
function report(form, problem) {
  const text = form.querySelector(".problem");
  text.textContent = problem?.message ?? "";
  text.id ||= `problem-${++reports}`;
  for (const input of form.querySelectorAll("input[data-field], select[data-field], fieldset[data-field]")) {
    const wrong = Boolean(problem) && input.dataset.field === problem.field;
    if (wrong) {
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", text.id);
      (input.tagName === "FIELDSET" ? input.querySelector("input") : input)?.focus();
    } else if (input.hasAttribute("aria-invalid")) {
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    }
  }
  const tick = form.querySelector(".accept input");
  if (!tick) return;
  const wrong = Boolean(problem) && !problem.field && !tick.checked;
  if (wrong) tick.setAttribute("aria-invalid", "true");
  else tick.removeAttribute("aria-invalid");
  if (wrong) tick.focus();
}

// What a button removes is gone for good, so it has to be pressed twice.
function sure(button) {
  if (!button.node.removes || button.classList.contains("sure")) return true;
  button.classList.add("sure");
  setText(button, say("Press again: {label}", { label: button.node.value }));
  button.waiting = setTimeout(() => calm(button), 10_000);
  return false;
}

function calm(button) {
  clearTimeout(button.waiting);
  button.classList.remove("sure");
  setText(button, button.node.value);
}

// Which page this is to the server, told when the connection opens.
let pageId = "";

const searched = (element) => element.querySelector("input").value;
// The server keeps what is searched for only while the connection is open, so the field has the last word.
async function look(element) {
  element.timer = "sending";
  const problem = await post("/search", { page: pageId, list: element.node.id, text: searched(element) });
  // More may have been typed meanwhile.
  if (element.timer === "sending") element.timer = null;
  element.problem = problem?.message;
  if (problem && element.isConnected) draw();
}

// Whether the rows that came are those that were asked for. Until they are, the old ones stay.
function agrees(element, text) {
  if (searched(element) === text) {
    element.problem = undefined;
    return true;
  }
  if (element.timer) return false;
  // Shows what there is, with what went wrong, and tries again the next time something comes.
  if (element.problem && !element.told) return (element.told = true);
  element.told = false;
  look(element);
  return false;
}

const PAGE = 100;
let show = PAGE;

const kinds = {
  image: {
    create: () => make("img", "photo"),
    update(element, node) {
      element.alt = node.label;
      element.loading = "lazy";
      if (element.getAttribute("src") !== node.value) element.src = node.value;
    },
  },
  file: {
    create: () => make("a", "file"),
    update(element, node) {
      element.href = node.value;
      element.download = "";
      setText(element, say("Download") + " " + node.label);
    },
  },
  heading: {
    create: (node) => make(`h${node.level ?? 3}`),
    update: (element, node) => setText(element, node.value),
  },
  text: {
    create: () => make("p"),
    update: (element, node) => setText(element, node.value),
  },
  warning: {
    create: () => make("p", "warning"),
    update: (element, node) => setText(element, node.value),
  },
  // The steps that something has taken, the first one first.
  history: {
    create: () => make("div", "history"),
    update(element, { steps, more, empty }) {
      const line = ({ value, at, who }) => {
        const item = make("li");
        const time = make("time");
        time.dateTime = at.replace(" ", "T");
        time.textContent = who ? `${at}, ${who}` : at;
        const step = make("span");
        step.textContent = value;
        item.append(step, " ", time);
        return item;
      };
      const list = make("ol");
      list.append(...steps.map(line));
      const note = make("div", "quiet");
      note.textContent = more ? say("Only the latest are shown.") : empty;
      element.replaceChildren(...(more || !steps.length ? [note] : []), ...(steps.length ? [list] : []));
    },
  },
  // A heading and what belongs to it.
  part: {
    create: () => make("section", "part"),
    update: (element, node) => patch(element, node.nodes),
  },
  button: {
    create() {
      const button = make("button");
      button.type = "button";
      button.addEventListener("click", async () => {
        if (!sure(button)) return;
        button.disabled = true;
        const { action, id, outer } = button.node;
        const problem = await post("/act", { action, id, outer });
        button.disabled = false;
        calm(button);
        tell(problem?.message ?? say("Saved."));
        if (!button.isConnected) main.focus();
      });
      return button;
    },
    update(button, node) {
      button.node = node;
      // Red for what is lost. What is added elsewhere at the same time is moved.
      button.classList.toggle("danger", node.removes && !node.adds);
      if (!button.classList.contains("sure")) setText(button, node.value);
    },
  },
  // A button that first asks for values. Closed until it is pressed.
  ask: {
    create() {
      const element = make("div", "ask");
      const button = make("button");
      const form = make("form");
      button.type = "button";
      button.setAttribute("aria-expanded", "false");
      form.hidden = true;
      form.noValidate = true;
      form.append(make("div", "fields"), make("p", "problem"), make("button", "primary"));
      form.children[1].setAttribute("role", "alert");
      const open = (yes) => {
        form.hidden = !yes;
        button.setAttribute("aria-expanded", String(yes));
        if (!yes) return;
        report(form, null);
        for (const field of element.node.fields) write(form, field);
        form.querySelector("input, select").focus();
      };
      button.addEventListener("click", () => open(form.hidden));
      form.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        open(false);
        button.focus();
      });
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const submit = form.children[2];
        const { action, id, outer } = element.node;
        submit.disabled = true;
        const problem = await post("/act", { action, id, outer, values: read(form) });
        submit.disabled = false;
        report(form, problem);
        if (problem) return;
        open(false);
        (element.isConnected ? button : main).focus();
        tell(say("Saved."));
      });
      element.append(button, form);
      return element;
    },
    update(element, node) {
      element.node = node;
      const [button, form] = element.children;
      setText(button, node.value);
      drawFields(form, node.fields);
      setText(form.children[2], say("Save"));
    },
  },
  list: {
    create: () => make("div", "list"),
    update(element, node) {
      const field = [...element.children].find((child) => child.node && child.node.id === node.search?.id);
      if (field && !agrees(field, node.search.text)) return;
      const items = node.items.map((item) => ({ kind: "row", key: item.id, nodes: item.nodes }));
      if (node.search) items.unshift({ ...node.search, kind: "search", key: node.search.id });
      // The search itself tells when nothing was found.
      if (!node.items.length && node.search?.found === undefined) items.push({ kind: "empty", value: node.empty });
      if (node.more) items.push({ kind: "more", next: node.more });
      if (node.full) items.push({ kind: "empty", value: say("Only the first {count} are shown.", { count: node.full }) });
      patch(element, items);
    },
  },
  search: {
    create(node) {
      const element = make("div", "search");
      const label = make("label");
      const input = make("input");
      Object.assign(input, { type: "search", autocomplete: "off", spellcheck: false, maxLength: 100, value: node.text });
      input.addEventListener("input", () => {
        clearTimeout(element.timer);
        element.timer = setTimeout(() => look(element), 250);
      });
      label.append(make("span"), input);
      element.append(label, make("p", "quiet"));
      element.lastChild.setAttribute("role", "status");
      return element;
    },
    update(element, node) {
      element.node = node;
      setText(element.firstChild.firstChild, say("Search: {fields}", { fields: node.by }));
      if (element.problem) return void setText(element.lastChild, element.problem);
      const count = node.found ? say("Found: {count}", { count: node.found }) : say("Nothing matches the search.");
      const said = node.stopped ? say("The search took too long, so some may be missing.") : count;
      setText(element.lastChild, node.found === undefined ? "" : said);
    },
  },
  row: {
    create() {
      const row = make("div", "row");
      row.setAttribute("role", "group");
      return row;
    },
    // Many rows have the same buttons, so the first text tells which record they belong to.
    update(element, node) {
      const name = node.nodes.find((n) => n.kind === "text")?.value ?? "";
      if (element.getAttribute("aria-label") !== name) element.setAttribute("aria-label", name);
      patch(element, node.nodes);
    },
  },
  more: {
    create() {
      const button = make("button", "more");
      button.type = "button";
      button.textContent = say("Show more");
      button.addEventListener("click", () => {
        show = button.next;
        connect();
      });
      return button;
    },
    update(button, node) {
      button.next = node.next;
    },
  },
  link: {
    create() {
      const line = make("p", "to");
      line.append(make("a"));
      return line;
    },
    update(line, node) {
      const link = line.firstChild;
      const to = address(node.to, node.value);
      setText(link, node.value);
      if (to) link.href = to;
      else link.removeAttribute("href");
      // A map opens beside the app, and is told nothing about where the person came from.
      link.target = node.to === "map" ? "_blank" : "";
      link.rel = "noreferrer";
    },
  },
  // To another screen of the app.
  open: {
    create: () => make("a", "way"),
    update(link, node) {
      link.href = `#${encodeURIComponent(node.to)}`;
      link.classList.toggle("back", node.key === "back");
      setText(link, node.value);
    },
  },
  print: {
    create() {
      const button = make("button");
      button.type = "button";
      button.addEventListener("click", () => {
        // In a row only that row is printed.
        const row = button.closest(".row");
        if (row) {
          row.classList.add("printing");
          document.body.classList.add("one");
        }
        window.print();
      });
      return button;
    },
    update: (button, node) => setText(button, node.value),
  },
  export: {
    create() {
      const button = make("button");
      button.type = "button";
      button.addEventListener("click", async () => {
        button.disabled = true;
        const { data, problem } = await send("/export", { export: button.node.id });
        button.disabled = false;
        if (data) keepFile(data);
        tell(problem?.message ?? say("Downloaded."));
        if (button.isConnected) button.focus();
      });
      return button;
    },
    update(button, node) {
      button.node = node;
      setText(button, node.value);
    },
  },
  until: {
    create: () => make("p", "quiet"),
    update: (element, node) => setText(element, node.value),
  },
  // What somebody has to open before it is shown: why it is there, and one button.
  closed: {
    create() {
      const box = make("div", "closed");
      const button = make("button", "primary");
      button.type = "button";
      button.addEventListener("click", async () => {
        button.disabled = true;
        const problem = await post("/open", { purpose: box.node.purpose });
        button.disabled = false;
        if (problem) tell(problem.message);
        // The button goes away with what it opened, and the keyboard would start over from the top.
        else main.focus({ preventScroll: true });
      });
      box.append(make("p"), button, make("p", "quiet"));
      return box;
    },
    update(box, node) {
      box.node = node;
      const [reason, button, note] = box.children;
      setText(reason, say("This is closed until you need it. Why it is here: {reason}", { reason: node.reason }));
      setText(button, node.hours === 1 ? say("Open for 1 hour") : say("Open for {hours} hours", { hours: node.hours }));
      setText(note, say("It is written down that you opened it, and it closes by itself."));
    },
  },
  empty: {
    create: () => make("p", "quiet"),
    update: (element, node) => setText(element, node.value),
  },
  form: {
    create() {
      const form = make("form");
      form.noValidate = true;
      form.append(make("div", "fields"), make("p", "quiet"), make("p", "problem"), make("button", "primary"));
      form.children[2].setAttribute("role", "alert");
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const fields = form.firstChild;
        const button = form.lastChild;
        button.disabled = true;
        const content = { data: form.node.data, values: read(form), accept: accepts(form) };
        const { data, problem } = await send("/create", content);
        button.disabled = false;
        report(form, problem);
        if (problem) return;
        form.reset();
        if (data?.receipt) return keepReceipt(data.receipt);
        fields.querySelector("input, select").focus();
        // Whoever sends to a screen for anyone may not get to see what was sent.
        tell(say(form.node.open ? "Sent." : "Saved."));
      });
      return form;
    },
    // Never touches what the user has typed.
    update(form, node) {
      form.node = node;
      drawFields(form, node.fields);
      const { reason, days } = node.open ?? {};
      const why = reason ? say("Why it is asked: {reason}", { reason }) : "";
      const kept = days ? say("It is removed when nothing has been changed for {days} days.", { days }) : "";
      const notice = [why && `${why.replace(/\.$/, "")}.`, kept].filter(Boolean).join(" ");
      setText(form.children[1], notice);
      form.children[1].hidden = !notice;
      // Whoever is logged in has a link or an account, and is not asked.
      askTerms(form, node.open && !state.user);
      setText(form.lastChild, node.label);
    },
  },
  field: {
    create(node) {
      if (node.type === "Choices") {
        const set = make("fieldset", "choices");
        set.append(make("legend"), make("div", "options"));
        return set;
      }
      const label = make("label");
      label.append(make("span"), make(isChoice(node) ? "select" : "input"));
      if (!isFile(node)) return label;
      const part = make("div", "upload");
      const none = make("label");
      none.append(make("span"), make("input"));
      none.lastChild.type = "checkbox";
      setText(none.firstChild, say("Remove the file"));
      part.append(label, none);
      return part;
    },
    update(element, node) {
      const text = labelOf(node);
      if (node.type === "Choices") {
        const [legend, options] = element.children;
        setText(legend, text);
        element.dataset.field = node.name;
        const wanted = node.choices.map((c) => c.value);
        const now = [...options.querySelectorAll("input")].map((i) => i.value);
        if (JSON.stringify(wanted) === JSON.stringify(now)) return;
        const ticked = new Set([...options.querySelectorAll("input:checked")].map((i) => i.value));
        options.replaceChildren(
          ...node.choices.map((choice) => {
            const label = make("label");
            const box = make("input");
            box.type = "checkbox";
            box.value = choice.value;
            box.checked = ticked.has(choice.value);
            const span = make("span");
            span.textContent = choice.label;
            label.append(span, box);
            return label;
          }),
        );
        return;
      }
      const [name, input] = (isFile(node) ? element.firstChild : element).children;
      setText(name, node.optional ? say("{label} (optional)", { label: text }) : text);
      // Not name, because a field called reset or children would replace that part of the form.
      input.dataset.field = node.name;
      input.autocomplete = "off";
      if (isChoice(node)) {
        const empty = say(node.optional ? "None" : node.choices.length ? "Choose" : "Nothing to choose yet");
        const wanted = [{ value: "", label: empty }, ...node.choices];
        const now = [...input.options].map((o) => ({ value: o.value, label: o.label }));
        if (JSON.stringify(wanted) === JSON.stringify(now)) return;
        const chosen = input.value;
        input.replaceChildren(...wanted.map((choice) => new Option(choice.label, choice.value)));
        input.value = wanted.some((choice) => choice.value === chosen) ? chosen : "";
        return;
      }
      if (isFile(node)) {
        // Only where there is one that may be missing.
        element.lastChild.hidden = !(node.optional && node.value);
        input.type = "file";
        input.accept = "image/png,image/jpeg,image/webp" + (node.type === "File" ? ",application/pdf" : "");
        return;
      }
      input.type = { Bool: "checkbox", Date: "date", Time: "time" }[node.type] ?? "text";
      if (node.type === "Int") input.inputMode = "numeric";
      else if (node.type === "Decimal") input.inputMode = "decimal";
    },
  },
};

// Anyone may have typed the value, so it only ever becomes a number to call, an address to write to or a search.
function address(to, value) {
  const text = value.trim();
  if (to === "phone") {
    // A number written +46 (0)70 is dialled without that zero.
    const packed = text.replace(/[\s.\/-]/g, "").replace(/^\(?(\+|00)/, "+");
    const number = (packed.startsWith("+") ? packed.replace("(0)", "") : packed).replace(/[()]/g, "");
    return /^\+?\d{3,20}$/.test(number) ? `tel:${number}` : null;
  }
  if (to === "email") return /^[\w.+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}$/u.test(text) ? `mailto:${text}` : null;
  return text ? `https://maps.apple.com/?q=${encodeURIComponent(text)}` : null;
}

addEventListener("afterprint", () => {
  document.body.classList.remove("one");
  for (const row of document.querySelectorAll(".printing")) row.classList.remove("printing");
});

const labelOf = (field) => field.label ?? field.name[0].toUpperCase() + field.name.slice(1).replaceAll("_", " ");
const isFile = (field) => field.type === "File" || field.type === "Image";
const isChoice = (field) => field.type === "Record" || (field.type !== "Choices" && field.choices.length > 0);

function drawFields(form, fields) {
  const kind = (f) => `${f.name}:${f.type}:${isChoice(f)}`;
  patch(form.children[0], fields.map((f) => ({ ...f, kind: "field", key: kind(f) })));
}

function read(form) {
  const values = {};
  for (const input of form.querySelectorAll("input[data-field], select[data-field], fieldset[data-field]")) {
    const name = input.dataset.field;
    if (input.type === "file") {
      // A file that nobody chose is left out, and the one that is stored stays.
      const none = input.closest(".upload").lastChild;
      if (input.files[0]) values[name] = input.files[0];
      else if (!none.hidden && none.lastChild.checked) values[name] = "";
    } else if (input.tagName === "FIELDSET") {
      values[name] = [...input.querySelectorAll("input:checked")].map((box) => box.value);
    } else values[name] = input.type === "checkbox" ? input.checked : input.value;
  }
  return values;
}

function write(form, { name, value, type, shown }) {
  const input = [...form.querySelectorAll("input[data-field], select[data-field], fieldset[data-field]")].find(
    (i) => i.dataset.field === name,
  );
  if (input.type === "file") {
    input.value = "";
    input.closest(".upload").lastChild.lastChild.checked = false;
  } else if (input.tagName === "FIELDSET") {
    const picked = new Set(Array.isArray(value) ? value : []);
    for (const box of input.querySelectorAll("input")) box.checked = picked.has(box.value);
  } else if (input.type === "checkbox") input.checked = value;
  else if (type === "Decimal" && shown !== undefined) input.value = String(shown);
  else input.value = String(value);
}

// Keeps existing elements, so focus and half-typed text survive an update.
function patch(parent, nodes) {
  const old = new Map([...parent.children].map((child) => [child.key, child]));
  const count = {};
  const next = nodes.map((node) => {
    const base = `${node.kind}:${node.key ?? node.data ?? ""}`;
    count[base] = (count[base] ?? 0) + 1;
    const key = `${base}:${count[base]}`;
    const element = old.get(key) ?? kinds[node.kind].create(node);
    old.delete(key);
    element.key = key;
    kinds[node.kind].update(element, node);
    return element;
  });
  for (const child of old.values()) child.remove();
  next.forEach((element, index) => {
    if (parent.children[index] !== element) parent.insertBefore(element, parent.children[index] ?? null);
  });
}

function drawErrors() {
  errors.replaceChildren(
    ...state.errors.map((error) => {
      const item = make("section");
      const title = make("h2");
      title.textContent = error.message;
      const place = make("p", "quiet");
      place.textContent = error.line ? `Line ${error.line}, ${error.code}` : error.code;
      item.append(place, title);
      if (error.source) {
        const code = make("pre");
        const chars = [...error.source];
        const start = error.col - 1;
        const mark = make("mark");
        mark.textContent = chars.slice(start, start + error.len).join("") || " ";
        code.append(chars.slice(0, start).join(""), mark, chars.slice(start + error.len).join(""));
        item.append(code);
      }
      const hint = make("p");
      hint.textContent = error.hint;
      item.append(hint);
      return item;
    }),
  );
  errors.hidden = state.errors.length === 0;
}

// The first heading is the page's own, and each later one starts a new part.
function parts(nodes) {
  const found = [];
  for (const node of nodes) {
    const first = node.kind === "heading" && !found.length;
    const last = found.at(-1);
    const intro = last?.nodes[0].level === 1 && ["text", "warning", "until"].includes(node.kind);
    if (first || node.kind === "heading" || !last || (last.nodes[0].level === 1 && !intro)) {
      found.push({ kind: "part", nodes: [node.kind === "heading" ? { ...node, level: first ? 1 : 2 } : node] });
    } else {
      last.nodes.push(node);
    }
  }
  // Named by its content, so a part that appears above does not disturb what someone is typing.
  for (const part of found) part.key = part.nodes.find((n) => n.data)?.data ?? "";
  return found;
}

const THEME = "skimra-theme";

function drawTheme({ design, color, font, compact }) {
  const root = document.documentElement;
  root.dataset.design = design ?? "plain";
  root.lang = state.language ?? "en";
  root.dataset.font = font ?? "sans";
  root.dataset.density = compact ? "compact" : "normal";
  if (!color) {
    root.style.removeProperty("--accent");
    root.style.removeProperty("--on-accent");
    return;
  }
  const [r, g, b] = [1, 3, 5].map((i) => {
    const value = parseInt(color.slice(i, i + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  root.style.setProperty("--accent", color);
  root.style.setProperty("--on-accent", 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000" : "#fff");
}

// Someone can type or send a broken address.
function wantedScreen() {
  try {
    return decodeURIComponent(location.hash.slice(1));
  } catch {
    return "";
  }
}

const setupCode = () => new URLSearchParams(location.hash.slice(1)).get("setup");

function input(name, label, type, autocomplete) {
  const element = make("label");
  element.append(make("span"), make("input"));
  element.children[0].textContent = label;
  Object.assign(element.children[1], { name, type, autocomplete, required: true });
  return element;
}

// Logging in, or choosing a password when the page was opened from a setup link.
function signIn(code) {
  const form = make("form");
  const title = make("h1");
  const problem = make("p", "problem");
  const button = make("button", "primary");
  title.textContent = say(code ? "Choose a password" : "Log in");
  button.textContent = say(code ? "Save and log in" : "Log in");
  problem.setAttribute("role", "alert");
  form.noValidate = true;
  form.append(title);
  if (state.empty && !code) {
    const help = make("p", "quiet");
    help.textContent = say(
      "There are no users yet. Create the first one with: skimra user <file> add <name> <role>",
    );
    form.append(help);
  }
  if (state.openid) {
    title.textContent = say(code ? "Set up your account" : "Log in");
    const next = make("button", "primary");
    next.type = "button";
    next.textContent = say("Continue with {label}", { label: state.openid.label });
    next.onclick = async () => {
      next.disabled = true;
      const result = await send("/openid", { code });
      if (result.data) return location.replace(result.data.url);
      problem.textContent = result.problem.message;
      next.disabled = false;
    };
    form.append(next, problem);
    if (location.hash === "#login-failed") problem.textContent = say("Could not log in. Try again.");
    if (!state.openid.passwords) return form;
  }
  if (!code) form.append(input("name", say("Name"), "text", "username"));
  const label = say(code ? "New password, at least 12 characters" : "Password");
  const password = input("password", label, "password", code ? "new-password" : "current-password");
  form.append(password, problem, button);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    button.disabled = true;
    const values = Object.fromEntries(new FormData(form));
    const failed = await post(code ? "/setup" : "/login", code ? { ...values, code } : values);
    button.disabled = false;
    problem.textContent = failed?.message ?? "";
    if (failed) return;
    // Removes the code from the address bar and the history.
    if (code || location.hash === LOGIN) history.replaceState(null, "", startPath);
    connect();
  });
  return form;
}

const LOGIN = "#login";
const ENTER = "#enter";
const CODES = "#codes";
// A dash, so that no screen can have the name.
const PEOPLE = "#people-page";
const RECEIPT = "#receipt";

function drawSignIn() {
  const code = setupCode();
  const kind = `sign-in:${code ?? ""}:${state.empty}`;
  // Whoever came to log in can still go back to what is for anyone.
  if (state.screens.length) drawNav(null);
  else nav.hidden = true;
  if (main.dataset.screen === kind) return;
  main.dataset.screen = kind;
  main.replaceChildren(signIn(code));
  main.querySelector("input, button").focus();
}

// Coming in to a space with the code for a role.
function drawEnter() {
  if (state.screens.length) drawNav(null);
  else nav.hidden = true;
  const built = own("enter", () => {
    const form = make("form");
    const field = input("code", say("Code"), "text", "off");
    const button = make("button", "primary");
    form.noValidate = true;
    field.className = "code";
    Object.assign(field.children[1], { autocapitalize: "characters", spellcheck: false, maxLength: 20 });
    button.textContent = say("Go in");
    form.append(field, make("p", "problem"), button);
    form.children[1].setAttribute("role", "alert");
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      button.disabled = true;
      const problem = await post("/enter", { code: field.children[1].value });
      button.disabled = false;
      setText(form.children[1], problem?.message ?? "");
      if (problem) return void field.children[1].select();
      history.replaceState(null, "", under + base);
      connect();
    });
    const help = paragraph(say("You get it from whoever runs this. It looks like K7QF-3MXW."), "quiet");
    return [part(heading(1, say("Enter your code")), help), part(form)];
  });
  if (built) main.querySelector("input").focus();
}

// The code of a space that was just started. It is handed to the page of the space here and never in
// an address, because a browser keeps the addresses that it has been to.
const NEW = "skimra-new";
let made = null;
function fresh() {
  if (made) return made;
  try {
    const kept = JSON.parse(sessionStorage.getItem(NEW));
    return kept?.path === base ? kept : null;
  } catch {
    return null;
  }
}

function forgetNew() {
  made = null;
  try {
    sessionStorage.removeItem(NEW);
  } catch {}
}

// The code of a receipt, until the person says that it is saved. A phone can load the page again while they are
// in another app, and it is never shown again, so this browser keeps it until then.
const SENT = "skimra-receipt";
let receiptCode = null;
function keepReceipt(code) {
  receiptCode = code;
  try {
    sessionStorage.setItem(SENT, JSON.stringify({ path: base, code }));
  } catch {}
  draw();
  scrollTo(0, 0);
}

function unsaved() {
  if (receiptCode) return receiptCode;
  try {
    const kept = JSON.parse(sessionStorage.getItem(SENT));
    return kept?.path === base ? kept.code : null;
  } catch {
    return null;
  }
}

// A heading that the keyboard and a screen reader start from, when the page has become another.
function title(text) {
  const element = heading(1, text);
  element.tabIndex = -1;
  setTimeout(() => element.focus({ preventScroll: true }));
  return element;
}

function drawReceiptCode(code) {
  own(`receipt-code:${code}`, () => {
    const done = plainButton(say("I have saved the code"));
    done.addEventListener("click", () => {
      receiptCode = null;
      try {
        sessionStorage.removeItem(SENT);
      } catch {}
      draw();
      main.focus();
    });
    const box = linkBox(`${location.origin}${base ? `${under}${base}/` : startPath}${RECEIPT}`, code, "primary");
    box.classList.add("receipt");
    return [
      part(title(say("It is sent. Save your receipt code")), paragraph(say("With the code you can come back to what you sent. It is only shown now."))),
      part(
        paragraph(say("Copy the code, write it down or send it to yourself.")),
        box,
        paragraph(say("Whoever has the code can do the same, so keep it to yourself."), "quiet"),
        done,
      ),
    ];
  });
}

// What a receipt has opened. The code is only here, so it is gone when the page is closed.
let held = null;

async function openReceipt(code) {
  const { data, problem } = await send("/receipt", { code });
  held = data ? { ...data, code, version: state.version } : null;
  return problem;
}

function drawReceipt() {
  if (held?.gone) return drawCancelled();
  if (!held) return drawReceiptEntry();
  // Another version of the app may let them change something else.
  if (held.version !== state.version) {
    held.version = state.version;
    openReceipt(held.code).then(draw);
    return;
  }
  // The code is not part of the name, which is written on the page.
  own(`receipt:${held.version}`, () => {
    const { code, fields } = held;
    const parts = [part(title(say("What you sent")))];
    const facts = make("dl", "facts");
    for (const field of fields.filter((f) => !f.may || f.type === "File" || f.type === "Image")) {
      const name = make("dt");
      const value = make("dd");
      name.textContent = labelOf(field);
      value.textContent = field.shown || say("None");
      if ((field.type === "Image" || field.type === "File") && field.value) {
        const button = plainButton(say("Download"));
        button.addEventListener("click", async () => {
          button.disabled = true;
          try {
            const answer = await fetch(field.value, { method: "POST", body: JSON.stringify({ code }) });
            if (!answer.ok) return tell(say("The page does not exist."));
            const link = make("a");
            const blob = await answer.blob();
            link.href = URL.createObjectURL(blob);
            link.download = "file." + blob.type.split("/")[1];
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 30000);
          } catch {
            tell(say("The server is not responding."));
          } finally {
            button.disabled = false;
          }
        });
        value.replaceChildren(button);
      }
      facts.append(name, value);
    }
    if (facts.children.length) parts.push(part(facts));
    const changing = fields.filter((f) => f.may);
    if (changing.length) parts.push(part(heading(2, say("Change")), changeForm(code, changing)));
    if (held.cancel) parts.push(cancelPart(code));
    const done = plainButton(say("Close"));
    done.addEventListener("click", () => {
      held = null;
      location.hash = "";
    });
    return [...parts, done];
  });
}

function drawReceiptEntry() {
  own("receipt", () => {
    const form = make("form");
    const field = input("code", say("Receipt code"), "text", "off");
    const entry = field.children[1];
    const button = make("button", "primary");
    const problem = make("p", "problem");
    form.noValidate = true;
    field.className = "code long";
    entry.dataset.field = "code";
    Object.assign(entry, { autocapitalize: "characters", spellcheck: false, maxLength: 200 });
    button.textContent = say("Open");
    problem.setAttribute("role", "alert");
    form.append(field, problem, button);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      button.disabled = true;
      const refused = await openReceipt(receiptIn(entry.value));
      button.disabled = false;
      report(form, refused);
      if (refused) entry.select();
      else draw();
    });
    const lost = part(
      heading(2, say("Have you lost the code?")),
      paragraph(say("It cannot be shown again. Contact whoever runs this, and ask them to help you.")),
    );
    const help = paragraph(say("You got a code when you sent the form. It looks like K7QF-3MXW-9HPT."), "quiet");
    return [part(title(say("See what you sent")), help), part(form), lost];
  });
}

// The button for copying gives the link too, so the code can be the last thing in what is pasted.
const receiptIn = (text) => /([a-z0-9]{4}[\s-]*[a-z0-9]{4}[\s-]*[a-z0-9]{4})\s*$/i.exec(text)?.[1] ?? text.slice(0, 100);

function changeForm(code, fields) {
  const form = make("form");
  form.noValidate = true;
  form.append(make("div", "fields"), make("p", "problem"), make("button", "primary"));
  form.children[1].setAttribute("role", "alert");
  form.children[2].textContent = say("Save the change");
  drawFields(form, fields);
  for (const field of fields) write(form, field);
  let before = read(form);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const now = read(form);
    const values = Object.fromEntries(
      Object.entries(now).filter(([name, value]) => JSON.stringify(value) !== JSON.stringify(before[name])),
    );
    form.children[2].disabled = true;
    const problem = await post("/receipt/change", { code, values });
    form.children[2].disabled = false;
    report(form, problem);
    if (problem) return;
    if (fields.some(isFile)) {
      const problem = await openReceipt(code);
      if (problem) report(form, problem);
      else if (main.contains(form)) {
        delete main.dataset.screen;
        drawReceipt();
        tell(say("Saved."));
      }
      return;
    }
    before = now;
    // The page is drawn again from these when the person comes back to it.
    for (const field of fields) {
      field.value = now[field.name];
      if (field.type === "Decimal") field.shown = now[field.name];
    }
    tell(say("Saved."));
  });
  return form;
}

function cancelPart(code) {
  const ask = plainButton(say("Cancel"), "danger");
  const question = make("div", "question");
  const yes = plainButton(say("Yes, cancel"), "danger");
  const no = plainButton(say("No, keep it"));
  const problem = make("p", "problem");
  const sureOf = heading(3, say("Do you want to cancel?"));
  problem.setAttribute("role", "alert");
  question.setAttribute("role", "group");
  question.setAttribute("aria-label", sureOf.textContent);
  question.hidden = true;
  question.append(sureOf, paragraph(say("It cannot be undone.")), problem, yes, no);
  const asking = (open) => {
    question.hidden = !open;
    ask.hidden = open;
    problem.textContent = "";
    (open ? no : ask).focus();
  };
  ask.addEventListener("click", () => asking(true));
  no.addEventListener("click", () => asking(false));
  yes.addEventListener("click", async () => {
    yes.disabled = true;
    const refused = await post("/receipt/cancel", { code });
    yes.disabled = false;
    problem.textContent = refused?.message ?? "";
    if (refused) return;
    held = { gone: true };
    draw();
    scrollTo(0, 0);
  });
  const text = paragraph(say("Everything you sent is removed, and the code stops working."));
  const box = part(heading(2, say("Cancel")), text, ask, question);
  box.classList.add("cancel");
  return box;
}

function drawCancelled() {
  own("receipt-gone", () => {
    const done = plainButton(say("Continue"), "primary");
    done.addEventListener("click", () => {
      held = null;
      location.hash = "";
    });
    return [part(title(say("It is cancelled")), paragraph(say("What you sent is removed, and the code no longer works.")), done)];
  });
}

function heading(level, text) {
  const element = make(`h${level}`);
  element.textContent = text;
  return element;
}

function paragraph(text, className) {
  const element = make("p", className);
  element.textContent = text;
  return element;
}

function plainButton(text, className) {
  const button = make("button", className);
  button.type = "button";
  button.textContent = text;
  return button;
}

function part(...children) {
  const section = make("section", "part");
  section.append(...children);
  return section;
}

// Replaces the page with something of Skimra's own, once for each `kind`.
function own(kind, build) {
  if (main.dataset.screen === kind) return false;
  main.dataset.screen = kind;
  main.replaceChildren(...build());
  return true;
}

function copyButton(label, text, className) {
  const button = plainButton(label, className);
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(text);
      tell(say("Copied."));
    } catch {
      tell(say("Copy it by hand."));
    }
  });
  return button;
}

// The address of a space, and the code for a role when there is one, with ways to keep and send them.
function linkBox(url, code, main = "") {
  const box = make("div", "link");
  const address = make("code");
  address.textContent = url;
  box.append(address);
  const text = code ? `${url}\n${say("Code")}: ${code}` : url;
  if (code) {
    const shown = make("code", "pin");
    shown.textContent = code;
    box.append(shown, copyButton(say("Copy link and code"), text, main), copyButton(say("Copy the code"), code));
  } else box.append(copyButton(say("Copy"), text));
  const sms = make("a");
  sms.href = `sms:?body=${encodeURIComponent(text)}`;
  sms.textContent = say("Send as text message");
  const mail = make("a");
  mail.href = `mailto:?subject=${encodeURIComponent(state.label ?? state.name)}&body=${encodeURIComponent(text)}`;
  mail.textContent = say("Send by e-mail");
  box.append(sms, mail);
  return box;
}

// The terms of the app, folded until someone wants to read them.
function termsBox() {
  const box = make("details", "terms");
  box.append(make("summary"), make("div"));
  return box;
}

function drawTerms(box) {
  const [title, body] = box.children;
  setText(title, state.terms.title);
  const written = JSON.stringify(state.terms.body);
  if (body.written === written) return;
  body.written = written;
  body.replaceChildren(
    ...state.terms.body.map((text) => {
      const paragraph = make("p");
      const to = address("email", text);
      const part = to ? make("a") : paragraph;
      part.textContent = text;
      if (to) {
        part.href = to;
        paragraph.append(part);
      }
      return paragraph;
    }),
  );
}

// A box to tick, with the terms beside it.
function acceptBox() {
  const box = make("div", "accept");
  const label = make("label");
  const tick = make("input");
  tick.type = "checkbox";
  label.append(tick, make("span"));
  box.append(label, termsBox());
  return box;
}

// The box is only in a form when the terms are asked for, and then it comes before what went wrong.
function askTerms(form, asked) {
  let box = form.querySelector(":scope > .accept");
  if (!asked || !state.terms) return box?.remove();
  if (!box) form.insertBefore((box = acceptBox()), form.querySelector(":scope > .problem"));
  setText(box.firstChild.lastChild, say("I accept the terms"));
  drawTerms(box.lastChild);
}

const accepts = (form) => form.querySelector(":scope > .accept input")?.checked ?? false;

// Where the terms are not asked for, they can still be read at the end of the page.
function drawFoot() {
  const asked = main.querySelector(".accept");
  const wanted = Boolean(state.terms) && !asked;
  let box = main.parentElement.querySelector(":scope > .foot");
  if (!box) {
    box = termsBox();
    box.classList.add("foot");
    main.after(box);
  }
  box.hidden = !wanted;
  if (wanted) drawTerms(box);
  // It opens beside the app, so nothing that is half written is lost.
  const made = document.getElementById("made");
  setText(made.firstChild, say("Made with Skimra"));
  made.hidden = false;
}

function mailField() {
  const field = input("_mail", say("{label} (optional)", { label: say("E-mail if you lose the code") }), "email", "email");
  field.children[1].required = false;
  field.children[1].dataset.field = "_mail";
  const box = make("div", "mail");
  box.append(field, paragraph(say("Only whoever runs this service can see it, to send you a new code."), "quiet"));
  return box;
}

// Finds the address of a space in what someone pasted: with or without https, from one of the screens,
// or together with the code, as the button for copying gives it. Only the space and the name of a screen
// are kept, so that a code never ends up in the address or the history.
function pasted(text) {
  const [, host, id, rest] =
    /^(?:[Hh][Tt]{2}[Pp][Ss]?:\/\/)?([^/\s]*)(?:\/skimra)?\/s\/([a-z0-9]{8}|[A-Z0-9]{8})(?![a-z0-9])(.*)$/.exec(text.trim()) ?? [];
  if (!id) return null;
  if (host && host.toLowerCase().replace(/:(80|443)$/, "") !== location.host.replace(/:(80|443)$/, "")) return null;
  // Screens have names like Schedule. Codes are in capitals.
  const screen = /^\/?(#[A-Z]\w*[a-z]\w*)$/.exec(rest)?.[1];
  return { path: `/s/${id.toLowerCase()}`, hash: screen ?? (/^\/?#enter$/.test(rest) ? ENTER : "") };
}

// A code that was written by itself, or after the link as the button for copying gives it.
const codeIn = (text) => /(?:^|:)\s*([a-z0-9]{4}[\s-]*[a-z0-9]{4})\s*$/i.exec(text)?.[1];

// A code is enough to come in. A link lets people look.
function openLink() {
  const form = make("form", "open-link");
  const field = input("link", say("Link or code"), "text", "off");
  const entry = field.querySelector("input");
  Object.assign(entry, { autocapitalize: "none", spellcheck: false });
  const problem = make("p", "problem");
  problem.id = "link-problem";
  problem.setAttribute("role", "alert");
  entry.setAttribute("aria-describedby", problem.id);
  entry.addEventListener("input", () => {
    entry.removeAttribute("aria-invalid");
    problem.textContent = "";
  });
  const open = make("button", "primary");
  open.textContent = say("Open");
  form.noValidate = true;
  form.append(field, problem, open);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const found = pasted(entry.value);
    const code = codeIn(entry.value);
    let wrong = say("Write the code, like K7QF-3MXW, or paste the full link from this site.");
    if (code && (found || !entry.value.includes("/"))) {
      open.disabled = true;
      const { data, problem: refused } = await send("/enter", { code });
      open.disabled = false;
      if (data) return location.assign(`${under}/s/${data.id}`);
      wrong = refused.message;
    }
    // The link still works when the code after it has been replaced.
    if (found) return location.assign(under + found.path + found.hash);
    problem.textContent = wrong;
    entry.setAttribute("aria-invalid", "true");
    entry.focus();
    entry.select();
  });
  return part(heading(2, say("Already have a link or a code?")),
    paragraph(say("With the code you can make changes. With the link you can look."), "quiet"), form);
}

// A dated sheet and a stopwatch. Only fixed geometry, never markup from the app.
function planner() {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 228 136");
  svg.setAttribute("aria-hidden", "true");
  for (const [fill, d] of [
    ["var(--soft, var(--paper))", "M26 112Q4 86 31 54T116 18Q184 8 207 65T157 126H60Q37 126 26 112Z"],
    ["var(--card, var(--paper))", "M39 36Q38 28 46 27L139 15Q147 14 148 22L158 101Q159 109 151 110L58 122Q50 123 49 115Z"],
    ["var(--accent)", "M39 36Q38 28 46 27L139 15Q147 14 148 22L150 39L41 53Z"],
    ["none", "M60 17L62 33M92 13L94 29M124 9L126 25M83 69L128 63M86 94L119 90M57 71L63 76L72 63M60 96L66 101L75 88M161 44V55M155 44H167M185 63L191 56"],
    ["var(--card, var(--paper))", "M126 90a35 35 0 1 0 70 0a35 35 0 1 0-70 0"],
    ["var(--accent)", "M161 64A26 26 0 0 1 184 102L161 90Z"],
    ["none", "M161 70V90L148 99M17 36L24 40M29 19L33 27M203 44L209 38M207 55L217 53"],
  ]) {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("fill", fill);
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function drawWelcome(welcome) {
  const returning = main.dataset.screen === "front";
  // A new version of the app leaves the page alone when these texts are the same.
  own(`welcome:${JSON.stringify(welcome)}`, () => {
    const create = make("a", "way");
    create.href = "#new";
    create.textContent = welcome.create;
    const intro = part(heading(1, welcome.title), paragraph(welcome.intro), create, planner());
    const sections = [intro, openLink()];
    if (welcome.questions.length) {
      const faq = make("section", "questions");
      faq.append(heading(2, say("Common questions")));
      for (const [question, answer] of welcome.questions) {
        const details = make("details");
        const summary = make("summary");
        summary.textContent = question;
        details.append(summary, paragraph(answer));
        faq.append(details);
      }
      sections.push(faq);
    }
    return sections;
  });
  if (returning) main.querySelector(".way").focus();
}

// Where anyone starts a space of their own.
function drawFront() {
  const { welcome } = state.front;
  if (welcome && location.hash !== "#new") return drawWelcome(welcome);
  const built = own(welcome ? "front" : "front-form", () => {
    const form = make("form");
    form.noValidate = true;
    form.append(make("div", "fields"), mailField(), make("p", "problem"), make("button", "primary"));
    form.children[2].setAttribute("role", "alert");
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = form.lastChild;
      button.disabled = true;
      const { _mail: mail, ...values } = read(form);
      const { data, problem } = await send("/new", { values, mail, accept: accepts(form) });
      button.disabled = false;
      report(form, problem);
      if (!data) return;
      const kept = { path: `/s/${data.id}`, code: data.code };
      try {
        sessionStorage.setItem(NEW, JSON.stringify(kept));
        // Going back leads to the start, not to an empty form.
        location.replace(under + kept.path);
      } catch {
        // Without storage it is shown here instead, before going there.
        made = kept;
        draw();
      }
    });
    const parts = [part(make("h1"), make("p")), part(form, make("p", "quiet"))];
    if (!welcome) return parts;
    const back = make("a", "way back");
    back.href = "#";
    back.textContent = say("Back to the start");
    return [back, ...parts];
  });
  const [head, body] = main.querySelectorAll(":scope > .part");
  const [title, lead] = head.children;
  const [form, kept] = body.children;
  setText(title, welcome?.create ?? state.front.title);
  if (welcome && built) {
    title.tabIndex = -1;
    title.focus();
  }
  setText(lead, say(`${welcome ? "" : "Start your own. "}You get a link and a code. The code is your key, so save it.`));
  drawFields(form, state.front.fields);
  askTerms(form, true);
  setText(form.lastChild, say("Create"));
  setText(kept, say("Everything is deleted {days} days after the last change.", { days: state.front.days }));
}

// Shown once, to whoever just started a space.
function drawNew({ path, code }) {
  own(`new:${code}`, () => {
    const done = plainButton(say("Continue"), "primary");
    done.addEventListener("click", () => {
      forgetNew();
      if (path !== base) return location.assign(under + path);
      draw();
      main.focus();
    });
    const warning = paragraph(say("The code is your only way back, and whoever has it can change everything. It is not shown again."));
    return [part(heading(1, say("Save your code now")), warning), part(linkBox(`${location.origin}${path}`, code), done)];
  });
}

function drawCodes() {
  own("codes", () => {
    const back = backTo(null).map((node) => {
      const link = kinds.open.create();
      kinds.open.update(link, node);
      return link;
    });
    const anyone = paragraph(say("Anyone with this link can look. It takes a code to do more."));
    const open = part(heading(2, say("Public link")), anyone, linkBox(`${location.origin}${base}`));
    const roles = state.codes.map(({ role, label }) => {
      const button = plainButton("");
      button.node = { value: say("New code for {role}", { role: label }), removes: true };
      setText(button, button.node.value);
      const result = make("div");
      button.addEventListener("click", async () => {
        if (!sure(button)) return;
        calm(button);
        const { data, problem } = await send("/code", { role });
        if (problem) tell(problem.message);
        else result.replaceChildren(linkBox(`${location.origin}${base}`, data.code));
      });
      const old = paragraph(say("The old code stops working, and those who came in with it have to enter the new one."), "quiet");
      return part(heading(2, label), old, button, result);
    });
    return [...back, heading(1, say("Link and codes")), open, ...roles];
  });
}

// A link that lets somebody choose a password. It is only in the answer that made it, and in this box.
function setupBox(name, code) {
  const url = `${location.origin}${startPath}#setup=${code}`;
  const address = make("code");
  address.textContent = url;
  const box = make("div", "link");
  const help = "Send this link to {name}. It works once, for 24 hours. It is not shown again.";
  box.append(paragraph(say(help, { name })), address, copyButton(say("Copy the link"), url, "primary"));
  return box;
}

function roleField(roles) {
  const label = make("label");
  const select = make("select");
  select.append(...roles.map(({ role, label }) => new Option(label, role)));
  label.append(make("span"), select);
  label.children[0].textContent = say("Role");
  return label;
}

// A button that has to be pressed twice, since what it does cannot be undone.
function twice(text, press) {
  const button = plainButton(text);
  button.node = { value: text, removes: true };
  button.addEventListener("click", () => {
    if (!sure(button)) return;
    calm(button);
    press();
  });
  return button;
}

function accountPart(name, roles) {
  const note = paragraph("", "quiet");
  const role = roleField(roles);
  const select = role.querySelector("select");
  const result = make("div");
  const act = async (what, done) => {
    const { data, problem } = await send("/people", { do: what, name, role: select.value });
    if (problem) return void tell(problem.message);
    result.replaceChildren(...(data ? [setupBox(name, data.code)] : []));
    if (done) tell(say(done));
  };
  const change = twice(say("Change role"), () => act("role", "The role is changed."));
  select.addEventListener("change", () => (change.disabled = select.value === section.dataset.role));
  const buttons = make("div", "link");
  const link = twice(say("New link"), () => act("link"));
  buttons.append(
    change,
    link,
    twice(say("Remove"), () => act("remove", "The account is removed.")),
  );
  const section = part(heading(2, name), note, role, buttons, result);
  section.dataset.account = name;
  section.update = (account) => {
    link.hidden = account.used;
    const waits = say(account.used ? "Is waiting for a new password." : "Has not been in yet.");
    const until = account.ends ? [say("Until {day}.", { day: account.ends })] : [];
    const more = [...until, ...(account.ready ? [] : [waits])];
    setText(note, more.length ? `${account.label}. ${more.join(" ")}` : account.label);
    if (section.dataset.role === account.role) return;
    section.dataset.role = select.value = account.role;
    change.disabled = true;
  };
  return section;
}

function addPart(roles) {
  const form = make("form");
  const fields = make("div", "fields");
  const name = input("name", say("Name"), "text", "off");
  const role = roleField(roles);
  const problem = make("p", "problem");
  const button = make("button", "primary");
  const result = make("div");
  Object.assign(name.children[1], { autocapitalize: "none", spellcheck: false, maxLength: 64 });
  button.textContent = say("Add an account");
  problem.setAttribute("role", "alert");
  form.noValidate = true;
  fields.append(name, role);
  form.append(fields, problem, button);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    button.disabled = true;
    const typed = name.children[1].value;
    const { data, problem: failed } = await send("/people", { do: "add", name: typed, role: role.children[1].value });
    button.disabled = false;
    setText(problem, failed?.message ?? "");
    if (failed) return;
    // As it is stored, which is how they write it when they log in.
    result.replaceChildren(setupBox(typed.trim().toLowerCase(), data.code));
    name.children[1].value = "";
  });
  return part(form, result);
}

function drawPeople() {
  const { roles, accounts } = state.people;
  own(`people:${JSON.stringify([state.language, roles])}`, () => {
    const back = backTo(null).map((node) => {
      const link = kinds.open.create();
      kinds.open.update(link, node);
      return link;
    });
    const nobody = paragraph(say("Nobody else has such an account yet."), "quiet");
    nobody.id = "nobody";
    const help = paragraph(say("A new role logs that person out, and ends a link that was not used. Somebody who has forgotten the password gets a new link from whoever runs the app."), "quiet");
    help.id = "changes";
    return [...back, heading(1, say("People")), addPart(roles), nobody, help];
  });
  const help = main.querySelector("#changes");
  main.querySelector("#nobody").hidden = accounts.length > 0;
  help.hidden = !accounts.length;
  const old = new Map([...main.querySelectorAll("[data-account]")].map((e) => [e.dataset.account, e]));
  let after = help;
  for (const account of accounts) {
    const section = old.get(account.name) ?? accountPart(account.name, roles);
    old.delete(account.name);
    section.update(account);
    // Only moved when it has to be, since that takes the keyboard away from it.
    if (after.nextElementSibling !== section) after.after(section);
    after = section;
  }
  for (const section of old.values()) section.remove();
}

function drawGone() {
  own("gone", () => {
    const start = make("a");
    start.href = startPath;
    start.textContent = say("Start a new one");
    return [part(paragraph(say("This has been removed, or the link is wrong.")), start)];
  });
}

// Whoever is logged in starts at the first screen that is not for everyone.
const home = () => state.screens.find((s) => state.user && !s.anyone) ?? state.screens[0];

const leads = (nodes) => nodes.some((n) => n.kind === "open" || n.items?.some((item) => leads(item.nodes)));

// The way back, when the first screen is where people find the others.
function backTo(screen) {
  const first = home();
  if (!first || first === screen || !leads(first.nodes)) return [];
  return [{ kind: "open", key: "back", to: first.name, value: first.label ?? first.name }];
}

function drawNav(screen) {
  const links = (screens) =>
    screens.map((s) => {
      const link = make("a");
      link.href = `#${encodeURIComponent(s.name)}`;
      link.textContent = s.label ?? s.name;
      if (s === screen) link.setAttribute("aria-current", "page");
      return link;
    });
  const items = links(state.screens.filter((s) => !state.user || !s.anyone));
  if (state.codes) {
    const link = make("a");
    link.href = CODES;
    link.textContent = say("Link and codes");
    if (!screen) link.setAttribute("aria-current", "page");
    items.push(link);
  }
  if (state.people) {
    const link = make("a");
    link.href = PEOPLE;
    link.textContent = say("People");
    if (!screen) link.setAttribute("aria-current", "page");
    items.push(link);
  }
  const everyones = links(state.screens.filter((s) => state.user && s.anyone));
  if (items.length && everyones.length) {
    const title = make("span", "who");
    title.textContent = say("Everyone sees");
    items.push(title);
  }
  items.push(...everyones);
  if (state.receipts) {
    const link = make("a");
    link.href = RECEIPT;
    link.textContent = say("See what you sent");
    if (!screen && location.hash === RECEIPT) link.setAttribute("aria-current", "page");
    items.push(link);
  }
  if (state.login || state.enter) {
    const link = make("a", "enter");
    link.href = state.login ? LOGIN : ENTER;
    link.textContent = say(state.login ? "Log in" : "I have a code");
    items.push(link);
  }
  if (state.user) {
    const who = make("span", "who");
    const button = make("button");
    const role = state.user.label ?? state.user.role;
    // Who came in with a code has no name, only a role.
    who.textContent = state.user.name ? `${state.user.name}, ${role}` : role;
    button.type = "button";
    // Without the code there is no way back in, so whoever came in with one is asked again.
    button.node = { value: say("Log out"), removes: !state.user.name };
    button.textContent = button.node.value;
    button.addEventListener("click", async () => {
      if (!sure(button)) return;
      const problem = await post("/logout", {});
      if (problem) tell(problem.message);
    });
    items.push(who, button);
  }
  nav.hidden = items.length < 2;
  nav.setAttribute("aria-label", say("Screens"));
  nav.replaceChildren(...items);
}

const SVG = "http://www.w3.org/2000/svg";
const MOON = "M20.94 13.22A9 9 0 1 1 10.78 3.06a7 7 0 0 0 10.16 10.16Z";
const SUN =
  "M12 7.7a4.3 4.3 0 1 0 0 8.6 4.3 4.3 0 0 0 0-8.6M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42m0-14.14-1.42 1.42m-11.3 11.3-1.42 1.42";

function themeSwitch() {
  const button = make("button", "theme");
  const icon = document.createElementNS(SVG, "svg");
  const path = document.createElementNS(SVG, "path");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  icon.append(path);
  button.type = "button";
  button.setAttribute("role", "switch");
  button.append(icon);
  const show = (dark) => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    button.setAttribute("aria-checked", String(dark));
    path.setAttribute("d", dark ? SUN : MOON);
  };
  button.addEventListener("click", () => {
    const dark = button.getAttribute("aria-checked") !== "true";
    show(dark);
    // The browser can refuse to store it. The choice still holds for this page.
    try {
      localStorage.setItem(THEME, dark ? "dark" : "light");
    } catch {}
  });
  let saved = null;
  try {
    saved = localStorage.getItem(THEME);
  } catch {}
  show(saved === "dark");
  return button;
}

// The bar above everything, for a design that has one.
function drawTop() {
  top.hidden = !state.theme.design;
  if (top.hidden) return;
  if (!top.children.length) {
    const logo = make("img");
    logo.src = `${startPath}${state.theme.design}.svg`;
    logo.alt = "Aquilora";
    const menu = make("button", "menu");
    menu.type = "button";
    menu.setAttribute("aria-controls", "nav");
    menu.setAttribute("aria-expanded", "false");
    menu.addEventListener("click", () => openMenu(menu.getAttribute("aria-expanded") !== "true"));
    top.append(logo, make("strong"), themeSwitch(), menu);
  }
  const [, name, theme, menu] = top.children;
  setText(name, state.label ?? state.name);
  theme.setAttribute("aria-label", say("Dark mode"));
  setText(menu, say(menu.getAttribute("aria-expanded") === "true" ? "Close" : "Menu"));
  menu.hidden = nav.hidden;
}

function openMenu(yes) {
  const menu = top.querySelector(".menu");
  menu?.setAttribute("aria-expanded", String(yes));
  if (menu) setText(menu, say(yes ? "Close" : "Menu"));
  nav.classList.toggle("open", yes);
}

function draw() {
  drawPage();
  drawFoot();
}

function drawPage() {
  drawErrors();
  if (!state.name) {
    main.replaceChildren(make("p", "quiet"));
    main.firstChild.textContent = state.errors.length ? "The app starts when the error is fixed." : say("Starting ...");
    return;
  }
  document.title = state.label ?? state.name;
  drawTheme(state.theme);
  const started = !state.gone && fresh();
  if (state.front || state.gone || started) {
    nav.hidden = true;
    if (started) drawNew(started);
    else if (state.front) drawFront();
    else drawGone();
    drawTop();
    return;
  }
  const code = !state.user && unsaved();
  if (code) {
    nav.hidden = true;
    drawReceiptCode(code);
    drawTop();
    return;
  }
  if (state.receipts && location.hash === RECEIPT) {
    drawNav(null);
    drawReceipt();
    drawTop();
    return;
  }
  if (state.enter && (!state.screens.length || location.hash === ENTER)) {
    drawEnter();
    drawTop();
    return;
  }
  // Some screens can be for anyone, and then logging in is a choice.
  const closed = state.login && (!state.screens.length || location.hash === LOGIN || location.hash === "#login-failed" || setupCode());
  if (closed || (state.user && setupCode())) {
    drawSignIn();
    drawTop();
    return;
  }
  if (state.codes && location.hash === CODES) {
    drawNav(null);
    drawTop();
    drawCodes();
    return;
  }
  const wanted = wantedScreen();
  const screen = state.screens.find((s) => s.name === wanted) ?? home();
  // Somebody whose role only invites has no screen of their own.
  if (state.people && (location.hash === PEOPLE || !screen)) {
    drawNav(null);
    drawTop();
    drawPeople();
    return;
  }
  drawNav(screen);
  drawTop();
  const shown = screen?.name ?? "";
  if (main.dataset.screen !== `screen:${shown}`) {
    main.dataset.screen = `screen:${shown}`;
    main.replaceChildren();
  }
  const nothing = state.errors.length
    ? "Nothing can be shown until the error is fixed."
    : say("Your role has no screens.");
  patch(main, screen ? [...backTo(screen), ...parts(screen.nodes)] : [{ kind: "empty", value: nothing }]);
}

window.addEventListener("hashchange", () => {
  if (!state) return;
  draw();
  openMenu(false);
  scrollTo(0, 0);
  // The link that was pressed is gone, and the keyboard would start over from the top.
  if (document.activeElement === document.body) main.focus({ preventScroll: true });
});

// The records to choose from come once, and are put wherever one of them is asked for.
function fillChoices(node) {
  for (const field of node.fields ?? []) if (typeof field.choices === "string") field.choices = state.lists[field.choices];
  for (const item of node.items ?? []) item.nodes.forEach(fillChoices);
}

// Closed screens stand in the menu where they will be, and those that are open say for how long.
function placeClosed() {
  for (const { at, name, label, ...rest } of state.closed ?? []) {
    const nodes = [{ kind: "heading", value: label ?? name }, { kind: "closed", ...rest }];
    state.screens.splice(at, 0, { name, label, nodes });
  }
  for (const { name, until } of state.open ?? []) {
    const nodes = state.screens.find((s) => s.name === name)?.nodes;
    const two = (n) => String(n).padStart(2, "0");
    const end = new Date(until);
    const time = `${two(end.getHours())}:${two(end.getMinutes())}`;
    nodes?.splice(nodes[0]?.kind === "heading" ? 1 : 0, 0, { kind: "until", value: say("Open until {time}.", { time }) });
  }
}

let events;
// The session is read when the connection opens, so a new login needs a new connection.
function connect() {
  events?.close();
  events = new EventSource(`${base}/events?show=${show}`);
  // The server has no room to keep this page told. It sends what there is now, and is asked again shortly.
  let later = false;
  events.addEventListener("later", () => (later = true));
  events.addEventListener("message", (event) => {
    state = JSON.parse(event.data);
    pageId = event.lastEventId;
    for (const screen of state.screens) screen.nodes.forEach(fillChoices);
    placeClosed();
    document.body.classList.remove("offline");
    draw();
  });
  events.addEventListener("error", () => {
    if (later) return void (later = false);
    document.body.classList.add("offline");
    tell(say("The server is not responding."));
  });
}
connect();
