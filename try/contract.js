"use strict";

// Renders `skimra contract` in plain words.
// Structured around `{ now, before, changes, stale }` so comparison of rights
// between two versions (`skimra contract <file> --from <old>`) can plug in
// without rewriting the panel.
(function () {
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function addFact(dl, label, value) {
    dl.appendChild(el("dt", "", label));
    dl.appendChild(el("dd", "", value));
  }

  function section(title) {
    const box = el("div", "contract-section");
    box.appendChild(el("h3", "", title));
    return box;
  }

  function renderTags(items) {
    const ul = el("ul", "tag-list");
    for (const item of items) {
      ul.appendChild(el("li", "tag", item));
    }
    return ul;
  }

  function renderVersion(contract) {
    const frag = document.createDocumentFragment();

    const meta = el("div", "contract-section");
    const row = el("div", "app-meta");
    const appPart = el("span");
    appPart.append("App: ", el("strong", "", contract.app));
    row.appendChild(appPart);

    const rolePart = el("span");
    if (contract.roles.length > 0) {
      rolePart.append("Roles: ", el("strong", "", contract.roles.join(", ")));
    } else {
      rolePart.append("Roles: ", el("strong", "", "None (anyone who reaches the app can open it)"));
    }
    row.appendChild(rolePart);
    meta.appendChild(row);
    frag.appendChild(meta);

    if (contract.space) {
      const box = section("Event spaces");
      const block = el("div", "block");
      block.appendChild(el("div", "block-title", contract.space.data));
      const dl = el("dl", "facts");
      addFact(dl, "Started by", "Anyone");
      addFact(dl, "Role given", contract.space.role);
      addFact(dl, "Kept", `${contract.space.days} days after the last change`);
      block.appendChild(dl);
      box.appendChild(block);
      frag.appendChild(box);
    }

    if (contract.terms) {
      const box = section("Terms");
      const p = el(
        "p",
        "",
        `"${contract.terms.title}" must be accepted by visitors before they send anything.`,
      );
      box.appendChild(p);
      frag.appendChild(box);
    }

    const purposesBox = section("Purposes for protected data");
    if (contract.purposes.length === 0) {
      purposesBox.appendChild(el("p", "quiet", "No purposes are declared."));
    } else {
      const list = el("div", "block-list");
      for (const purpose of contract.purposes) {
        const block = el("div", "block");
        block.dataset.purpose = purpose.name;
        block.appendChild(el("div", "block-title", purpose.name));
        const dl = el("dl", "facts");
        addFact(dl, "Reason", purpose.reason);
        addFact(dl, "Legal basis", purpose.basis ?? "Not stated");
        if (purpose.who.length > 0) {
          addFact(dl, "Who", purpose.who.join(", "));
        }
        addFact(dl, "Uses", purpose.uses.length > 0 ? purpose.uses.join(", ") : "None");
        addFact(dl, "Shown on", purpose.screens.length > 0 ? purpose.screens.join(", ") : "None");
        if (purpose.logs.length > 0) {
          addFact(dl, "Logged on", `line ${purpose.logs.join(", ")}`);
        }
        block.appendChild(dl);
        list.appendChild(block);
      }
      purposesBox.appendChild(list);
    }
    frag.appendChild(purposesBox);

    // Skimra does not draw the page that an api gives data to, so those are always told, also with a purpose.
    const places = [
      ["Given to a page of your own", contract.apis],
      ["Other screens", contract.screens],
    ];
    for (const [title, screens] of places) {
      if (screens.length === 0) continue;
      const screensBox = section(title);
      const list = el("div", "block-list");
      for (const screen of screens) {
        const block = el("div", "block");
        block.dataset.screen = screen.name;
        block.appendChild(el("div", "block-title", screen.name));
        const dl = el("dl", "facts");
        const who = screen.who.length > 0 ? screen.who.join(", ") : "Everyone";
        addFact(dl, "Who", screen.anyone ? "Anyone (no login)" : who);
        if (screen.canSend.length > 0) {
          addFact(dl, "Can send", screen.canSend.join(", "));
        }
        block.appendChild(dl);
        list.appendChild(block);
      }
      screensBox.appendChild(list);
      frag.appendChild(screensBox);
    }

    const openBox = section("Open fields (marked public)");
    if (contract.open.length === 0) {
      openBox.appendChild(
        el("p", "quiet", "None. Every field that people type in is protected."),
      );
    } else {
      openBox.appendChild(renderTags(contract.open));
    }
    frag.appendChild(openBox);

    if (contract.sensitive.length > 0) {
      const box = section("Sensitive field names");
      box.appendChild(renderTags(contract.sensitive));
      frag.appendChild(box);
    }

    // Written by the compiler, so nothing about who sees what can be missing here.
    if (contract.records) {
      const box = section("Records, downloads and receipts");
      const pre = el("pre", "", contract.records.replace(/^ {2}/gm, ""));
      pre.dataset.records = "";
      box.appendChild(pre);
      frag.appendChild(box);
    }

    const extras = [
      ["Logs", contract.logs],
      ["Masks", contract.masks],
      ["Sent to map", contract.maps],
    ].filter(([, lines]) => lines.length > 0);
    if (extras.length > 0) {
      const box = section("Other places data appears");
      const dl = el("dl", "facts");
      for (const [label, lines] of extras) {
        addFact(dl, label, `line ${lines.join(", ")}`);
      }
      box.appendChild(dl);
      frag.appendChild(box);
    }

    const details = el("details", "raw-contract");
    details.appendChild(el("summary", "", "Plain text from skimra contract"));
    details.appendChild(el("pre", "", contract.text));
    frag.appendChild(details);

    return frag;
  }

  // Extension point for `skimra contract <file> --from <old>`: pass `before`
  // and `changes` (list of plain-English strings) alongside `now`.
  function renderCompare(slot, before, now, changes) {
    slot.replaceChildren();
    if (!before || !now) {
      slot.hidden = true;
      return;
    }
    slot.hidden = false;
    slot.appendChild(el("h3", "", "Before and now"));
    if (!changes || changes.length === 0) {
      slot.appendChild(el("p", "quiet", "No one can see or change more than before."));
      return;
    }
    const list = el("ul");
    for (const line of changes) {
      list.appendChild(el("li", "", line));
    }
    slot.appendChild(list);
  }

  function render(elements, state) {
    const { body, note, compare } = elements;
    const { now, before = null, changes = null, stale = false } = state;

    renderCompare(compare, before, now, changes);
    body.replaceChildren();

    if (!now) {
      note.textContent = "Waiting for valid code";
      body.appendChild(el("p", "quiet", "Fix the errors to see the contract for this app."));
      return;
    }

    note.textContent = stale ? "Last accepted version" : "Current version";
    if (stale) {
      body.appendChild(
        el(
          "p",
          "stale-note",
          "Showing the last accepted version. Fix the error to update the contract.",
        ),
      );
    }
    body.appendChild(renderVersion(now));
  }

  window.SkimraContract = { render };
})();
