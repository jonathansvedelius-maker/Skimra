"use strict";

(function () {
  const EXAMPLES = {
    daytrip: {
      file: "contacts.skim",
      source: `app DayTrip
roles Organiser, Driver

data Guest {
  number: Text
  keep 90 days
}

purpose Contact {
  reason "Call if the bus is late"
  uses Guest.number
  who Organiser, Driver
}

screen Contacts for Contact {
  form Guest "Add a guest"
  list Guest { phone number }
}
`,
      mistake: `
screen Seats who anyone {
  list Guest { text number }
}
`,
    },
    trips: {
      file: "trips.skim",
      source: `app Trips
roles Guest, Leader

data Trip {
  title: public Text
}

data Signup {
  trip: public Trip
  name: Text
  phone: Text
  owner: Text = me
  keep 90 days
}

purpose Mine {
  reason "Let people manage their own signup"
  uses Signup.name, Signup.owner
  who Guest
}

purpose Calling {
  reason "Call people about the trip"
  uses Signup.name, Signup.phone
  who Leader
}

screen Start for Mine {
  heading "My trips"
  list Signup where owner == me empty "None yet." {
    text name
    button "Cancel" { remove }
  }
}

screen Calls for Calling {
  heading "Signups"
  form Signup "Add signup"
  list Signup empty "None yet." {
    text name
    phone phone
    text trip.title
  }
}

screen Plan who Leader {
  heading "Trips"
  form Trip "Add trip"
  list Trip empty "No trips yet." {
    text title
  }
}

screen Public who anyone {
  heading "Trips"
  list Trip empty "No trips yet." {
    text title
  }
}
`,
      mistake: `
screen OpenList who anyone {
  list Signup empty "None yet." { text phone }
}
`,
    },
    tasks: {
      file: "tasks.skim",
      source: `app Tasks

data Task {
  title: public Text
  contact: Text
  done: Bool = false
  keep 365 days
}

purpose FollowUp {
  reason "Reach the person who asked for the task"
  uses Task.contact
}

screen Open for FollowUp {
  heading "Open tasks"
  form Task "Add task"
  list Task where not done empty "No open tasks yet." {
    text title
    text contact
    button "Mark done" { done = true }
  }
}

screen Done {
  heading "Done tasks"
  list Task where done empty "Nothing is done yet." {
    text title
    button "Reopen" { done = false }
    button "Delete" { remove }
  }
}
`,
      mistake: `
screen Leak {
  list Task { text contact }
}
`,
    },
  };

  const editor = document.getElementById("editor");
  const picker = document.getElementById("example");
  const filename = document.getElementById("filename");
  const statusEl = document.getElementById("status");
  const errorsEl = document.getElementById("errors");
  const mistakeBtn = document.getElementById("mistake");
  const resetBtn = document.getElementById("reset");
  const contractElements = {
    body: document.getElementById("contract-body"),
    note: document.getElementById("contract-note"),
    compare: document.getElementById("contract-compare"),
  };

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let wasm = null;
  let lastAccepted = null;
  let timer = null;

  function decodeBase64(text) {
    const raw = atob(text);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }

  function checkSource(source) {
    const bytes = encoder.encode(source);
    const ptr = wasm.input_ptr(bytes.length);
    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
    const outLen = wasm.check();
    const outPtr = wasm.output_ptr();
    const outBytes = new Uint8Array(wasm.memory.buffer, outPtr, outLen);
    return JSON.parse(decoder.decode(outBytes));
  }

  function makeIcon(pathData) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("width", "20");
    svg.setAttribute("height", "20");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", pathData);
    svg.appendChild(path);
    return svg;
  }

  function renderErrors(errors) {
    errorsEl.replaceChildren();
    if (errors.length === 0) {
      const box = document.createElement("div");
      box.className = "accepted";
      box.appendChild(makeIcon("M4 10.5l4 4 8-9"));
      const text = document.createElement("span");
      text.textContent = `${filename.textContent} is accepted. No errors found.`;
      box.appendChild(text);
      errorsEl.appendChild(box);
      return;
    }

    const list = document.createElement("ul");
    list.className = "error-list";
    for (const err of errors) {
      const item = document.createElement("li");
      item.className = "error-item";

      const head = document.createElement("div");
      head.className = "error-head";
      head.appendChild(
        makeIcon("M6.6 2h6.8L18 6.6v6.8L13.4 18H6.6L2 13.4V6.6zM7 7l6 6M13 7l-6 6"),
      );
      const msg = document.createElement("span");
      msg.textContent = `${err.code}: ${err.message}`;
      head.appendChild(msg);
      item.appendChild(head);

      const loc = document.createElement("div");
      loc.className = "error-loc";
      loc.textContent = `Line ${err.line}, column ${err.col}`;
      item.appendChild(loc);

      if (err.source) {
        const pre = document.createElement("pre");
        pre.className = "error-source";
        pre.textContent = err.source;
        item.appendChild(pre);
      }

      if (err.hint) {
        const hint = document.createElement("p");
        hint.className = "error-hint";
        hint.textContent = err.hint;
        item.appendChild(hint);
      }

      list.appendChild(item);
    }
    errorsEl.appendChild(list);
  }

  function runCheck() {
    if (!wasm) return;
    const result = checkSource(editor.value);
    if (result.ok) {
      lastAccepted = result.contract;
      statusEl.textContent = "Accepted";
      statusEl.className = "status ok";
      renderErrors([]);
      window.SkimraContract.render(contractElements, {
        now: result.contract,
        before: null,
        stale: false,
      });
    } else {
      const count = result.errors.length;
      statusEl.textContent = count === 1 ? "Stopped: 1 error" : `Stopped: ${count} errors`;
      statusEl.className = "status err";
      renderErrors(result.errors);
      window.SkimraContract.render(contractElements, {
        now: lastAccepted,
        before: null,
        stale: lastAccepted !== null,
      });
    }
  }

  function loadExample(key) {
    const example = EXAMPLES[key] ?? EXAMPLES.daytrip;
    filename.textContent = example.file;
    editor.value = example.source;
    lastAccepted = null;
    runCheck();
  }

  editor.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(runCheck, 80);
  });

  picker.addEventListener("change", () => loadExample(picker.value));

  resetBtn.addEventListener("click", () => loadExample(picker.value));

  mistakeBtn.addEventListener("click", () => {
    const example = EXAMPLES[picker.value] ?? EXAMPLES.daytrip;
    if (!editor.value.includes(example.mistake.trim())) {
      editor.value = `${editor.value.trimEnd()}\n${example.mistake}`;
    }
    runCheck();
    editor.focus();
  });

  async function init() {
    if (!window.__SKIMRA_WASM__) {
      statusEl.textContent = "Compiler not built";
      statusEl.className = "status err";
      errorsEl.textContent = "Run node try/build.mjs to build the WebAssembly compiler.";
      contractElements.body.textContent = "";
      return;
    }
    try {
      const bytes = decodeBase64(window.__SKIMRA_WASM__);
      const { instance } = await WebAssembly.instantiate(bytes, {});
      wasm = instance.exports;
      loadExample(picker.value);
    } catch (error) {
      statusEl.textContent = "Could not load compiler";
      statusEl.className = "status err";
      errorsEl.textContent = String(error);
    }
  }

  init();
})();
