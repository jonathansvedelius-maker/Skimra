import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const { LspClient } = require(path.join(root, "editors/vscode/client.js"));
const bin = path.join(root, "target/release", process.platform === "win32" ? "skimra.exe" : "skimra");

test("vscode extension manifest and grammar have no npm packages and valid JSON", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "editors/vscode/package.json"), "utf8"));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
  assert.equal(pkg.contributes.languages[0].extensions[0], ".skim");

  const cfg = JSON.parse(fs.readFileSync(path.join(root, "editors/vscode/language-configuration.json"), "utf8"));
  assert.equal(cfg.comments.lineComment, "//");

  const grammar = JSON.parse(
    fs.readFileSync(path.join(root, "editors/vscode/syntaxes/skimra.tmLanguage.json"), "utf8"),
  );
  assert.equal(grammar.scopeName, "source.skimra");
  assert.ok(grammar.repository.string && grammar.repository.comment && grammar.repository.declarations);
});

test("vscode client talks to skimra lsp as an editor would", async () => {
  const client = new LspClient(bin, ["lsp"]);
  const received = [];
  let waitDiag = null;
  client.onNotification("textDocument/publishDiagnostics", (params) => {
    received.push(params);
    if (waitDiag) {
      const resolve = waitDiag;
      waitDiag = null;
      resolve(params);
    }
  });
  const nextDiag = () => new Promise((resolve) => { waitDiag = resolve; });

  client.start();
  try {
    const init = await client.initialize("file:///workspace");
    assert.equal(init.capabilities.hoverProvider, true);
    assert.equal(init.capabilities.definitionProvider, true);
    assert.equal(init.capabilities.documentFormattingProvider, true);

    const uri = "file:///workspace/club.skim";
    const broken = [
      "app Club",
      "",
      "data Member {",
      "  name: public Text",
      "  phone: Text",
      "  paid: Bool = false keep 90 days",
      "}",
      "",
      "screen All {",
      "  heading \"Medlemmar\"",
      "  form Member \"Add\"",
      "  list Member where not paid {",
      "    text name",
      "    text phone",
      "    button \"Paid\" {   paid = true   }",
      "  }",
      "}",
      "",
    ].join("\n");

    const p1 = nextDiag();
    client.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId: "skimra", version: 1, text: broken },
    });
    const d1 = await p1;
    assert.equal(d1.uri, uri);
    assert.ok(d1.diagnostics.some((d) => d.code === "P006"), "missing purpose should produce P006");

    // Hover on `phone` before adding a purpose.
    const h1 = await client.sendRequest("textDocument/hover", {
      textDocument: { uri },
      position: { line: 13, character: 9 },
    });
    assert.ok(h1.contents.value.includes("Protected"));
    assert.ok(h1.contents.value.includes("not used by any purpose"));

    // Fix by adding a purpose and updating via didChange.
    const fixed = [
      "app Club",
      "",
      "data Member {",
      "  name: public Text",
      "  phone: Text",
      "  paid: Bool = false keep 90 days",
      "}",
      "",
      "purpose Contact {",
      "  reason \"Call members when practice moves\"",
      "  uses Member.phone",
      "}",
      "",
      "screen All for Contact {",
      "  heading \"Medlemmar\"",
      "  form Member \"Add\"",
      "  list Member where not paid {",
      "    text name",
      "    text phone",
      "    button \"Paid\" {   paid = true   }",
      "  }",
      "}",
      "",
    ].join("\n");

    const p2 = nextDiag();
    client.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: 2 },
      contentChanges: [{ text: fixed }],
    });
    const d2 = await p2;
    assert.deepEqual(d2.diagnostics, []);

    // Hover now mentions Contact.
    const h2 = await client.sendRequest("textDocument/hover", {
      textDocument: { uri },
      position: { line: 18, character: 9 },
    });
    assert.ok(h2.contents.value.includes("Protected"));
    assert.ok(h2.contents.value.includes("Contact"));

    // Go to definition for Contact on `screen All for Contact`.
    const def = await client.sendRequest("textDocument/definition", {
      textDocument: { uri },
      position: { line: 13, character: 16 },
    });
    assert.equal(def.range.start.line, 8);

    // Formatting returns clean TextEdit.
    const edits = await client.sendRequest("textDocument/formatting", {
      textDocument: { uri },
      options: { tabSize: 2, insertSpaces: true },
    });
    assert.equal(edits.length, 1);
    assert.ok(edits[0].newText.includes("button \"Paid\" { paid = true }"));

    // Incremental range edit introducing a leak triggers P001.
    const pInc = nextDiag();
    client.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: 3 },
      contentChanges: [
        {
          range: { start: { line: 19, character: 20 }, end: { line: 19, character: 38 } },
          text: " paid = true log(phone) }",
        },
      ],
    });
    const dInc = await pInc;
    assert.ok(dInc.diagnostics.some((d) => d.code === "P001"), "incremental edit should report P001");

    // Closing clears diagnostics.
    const p3 = nextDiag();
    client.sendNotification("textDocument/didClose", { textDocument: { uri } });
    const d3 = await p3;
    assert.deepEqual(d3.diagnostics, []);
  } finally {
    await client.stop();
  }
});

test("the editor finds the field that a receipt may change", async () => {
  const client = new LspClient(bin, ["lsp"]);
  client.start();
  try {
    await client.initialize("file:///workspace");
    const uri = "file:///workspace/shifts.skim";
    const text = fs.readFileSync(path.join(root, "apps/shifts.skim"), "utf8");
    const checked = new Promise((resolve) => client.onNotification("textDocument/publishDiagnostics", resolve));
    client.sendNotification("textDocument/didOpen", { textDocument: { uri, languageId: "skimra", version: 1, text } });
    assert.deepEqual((await checked).diagnostics, []);
    const lines = text.split(/\r?\n/);
    const line = lines.findIndex((l) => l.includes("receipt may change"));
    const position = { line, character: lines[line].indexOf("phone") + 1 };
    const found = await client.sendRequest("textDocument/definition", { textDocument: { uri }, position });
    assert.equal(found.range.start.line, lines.findIndex((l) => l.trim().startsWith("phone ")));
  } finally {
    await client.stop();
  }
});
