"use strict";

const vscode = require("vscode");
const { LspClient } = require("./client");

let client = null;

function toVscodeRange(range) {
  return new vscode.Range(
    new vscode.Position(range.start.line, range.start.character),
    new vscode.Position(range.end.line, range.end.character),
  );
}

function isSkimra(doc) {
  return doc && doc.languageId === "skimra";
}

function activate(context) {
  const command = vscode.workspace.getConfiguration("skimra").get("path", "skimra");
  const diagnostics = vscode.languages.createDiagnosticCollection("skimra");
  context.subscriptions.push(diagnostics);

  client = new LspClient(command, ["lsp"]);
  client.onNotification("textDocument/publishDiagnostics", (params) => {
    if (!params || !params.uri) return;
    const uri = vscode.Uri.parse(params.uri);
    const items = (params.diagnostics || []).map((d) => {
      const diag = new vscode.Diagnostic(
        toVscodeRange(d.range),
        d.message,
        vscode.DiagnosticSeverity.Error,
      );
      if (d.code !== undefined) diag.code = d.code;
      if (d.source) diag.source = d.source;
      return diag;
    });
    diagnostics.set(uri, items);
  });

  client.start();
  const rootUri = vscode.workspace.workspaceFolders?.[0]?.uri.toString() ?? null;
  const ready = client.initialize(rootUri).then(() => {
    for (const doc of vscode.workspace.textDocuments) {
      if (isSkimra(doc)) sendDidOpen(doc);
    }
  }).catch((err) => {
    vscode.window.showErrorMessage(`Skimra language server could not start: ${err.message}`);
  });

  function sendDidOpen(doc) {
    client.sendNotification("textDocument/didOpen", {
      textDocument: {
        uri: doc.uri.toString(),
        languageId: "skimra",
        version: doc.version,
        text: doc.getText(),
      },
    });
  }

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => {
      if (isSkimra(doc)) ready.then(() => sendDidOpen(doc));
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (!isSkimra(event.document)) return;
      ready.then(() => {
        client.sendNotification("textDocument/didChange", {
          textDocument: {
            uri: event.document.uri.toString(),
            version: event.document.version,
          },
          contentChanges: [{ text: event.document.getText() }],
        });
      });
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (!isSkimra(doc)) return;
      ready.then(() => {
        client.sendNotification("textDocument/didSave", {
          textDocument: { uri: doc.uri.toString() },
          text: doc.getText(),
        });
      });
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (!isSkimra(doc)) return;
      ready.then(() => {
        client.sendNotification("textDocument/didClose", {
          textDocument: { uri: doc.uri.toString() },
        });
      });
    }),
    vscode.languages.registerHoverProvider("skimra", {
      async provideHover(doc, pos) {
        await ready;
        const res = await client.sendRequest("textDocument/hover", {
          textDocument: { uri: doc.uri.toString() },
          position: { line: pos.line, character: pos.character },
        });
        if (!res || !res.contents) return null;
        const text = typeof res.contents === "string" ? res.contents : res.contents.value;
        const range = res.range ? toVscodeRange(res.range) : undefined;
        return new vscode.Hover(new vscode.MarkdownString(text), range);
      },
    }),
    vscode.languages.registerDefinitionProvider("skimra", {
      async provideDefinition(doc, pos) {
        await ready;
        const res = await client.sendRequest("textDocument/definition", {
          textDocument: { uri: doc.uri.toString() },
          position: { line: pos.line, character: pos.character },
        });
        if (!res || !res.uri || !res.range) return null;
        return new vscode.Location(vscode.Uri.parse(res.uri), toVscodeRange(res.range));
      },
    }),
    vscode.languages.registerDocumentFormattingEditProvider("skimra", {
      async provideDocumentFormattingEdits(doc, options) {
        await ready;
        const edits = await client.sendRequest("textDocument/formatting", {
          textDocument: { uri: doc.uri.toString() },
          options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
        });
        if (!Array.isArray(edits)) return [];
        return edits.map((e) => vscode.TextEdit.replace(toVscodeRange(e.range), e.newText));
      },
    }),
  );
}

function deactivate() {
  if (!client) return undefined;
  const active = client;
  client = null;
  return active.stop();
}

module.exports = { activate, deactivate };
