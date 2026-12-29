"use strict";

const { spawn } = require("node:child_process");

/**
 * Minimal stdio JSON-RPC 2.0 client for `skimra lsp`, with no npm packages.
 */
class LspClient {
  constructor(command, args = ["lsp"]) {
    this.command = command;
    this.args = args;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    this.buffer = Buffer.alloc(0);
    this.closed = false;
  }

  start() {
    this.child = spawn(this.command, this.args, { stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.on("data", (chunk) => this._onData(chunk));
    this.child.on("error", (err) => this._rejectAll(err));
    this.child.on("close", () => {
      this.closed = true;
      this._rejectAll(new Error("Skimra language server closed."));
    });
  }

  onNotification(method, handler) {
    this.handlers.set(method, handler);
  }

  sendNotification(method, params) {
    if (!this.child || this.closed) return;
    this._write({ jsonrpc: "2.0", method, params });
  }

  sendRequest(method, params) {
    if (!this.child || this.closed) {
      return Promise.reject(new Error("Skimra language server is not running."));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this._write({ jsonrpc: "2.0", id, method, params });
    });
  }

  async initialize(rootUri = null) {
    const result = await this.sendRequest("initialize", {
      processId: process.pid,
      rootUri,
      capabilities: {},
    });
    this.sendNotification("initialized", {});
    return result;
  }

  async stop() {
    if (!this.child || this.closed) return;
    try {
      await this.sendRequest("shutdown", null);
    } catch {
      // Ignore shutdown errors if the process already exited.
    }
    try {
      this.sendNotification("exit", null);
      this.child.stdin.end();
    } catch {
      // Ignore broken pipe on exit.
    }
  }

  _write(message) {
    const body = Buffer.from(JSON.stringify(message), "utf8");
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
    this.child.stdin.write(Buffer.concat([header, body]));
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const sep = this.buffer.indexOf("\r\n\r\n");
      if (sep < 0) return;
      const headerText = this.buffer.slice(0, sep).toString("ascii");
      let length = -1;
      for (const line of headerText.split("\r\n")) {
        const match = /^content-length:\s*(\d+)$/i.exec(line.trim());
        if (match) length = Number(match[1]);
      }
      if (length < 0) {
        this.buffer = this.buffer.slice(sep + 4);
        continue;
      }
      const total = sep + 4 + length;
      if (this.buffer.length < total) return;
      const payload = this.buffer.slice(sep + 4, total).toString("utf8");
      this.buffer = this.buffer.slice(total);
      let msg;
      try {
        msg = JSON.parse(payload);
      } catch {
        continue;
      }
      this._dispatch(msg);
    }
  }

  _dispatch(msg) {
    if (msg.id !== undefined && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) {
        reject(new Error(msg.error.message || "LSP request failed"));
      } else {
        resolve(msg.result);
      }
      return;
    }
    if (msg.method && this.handlers.has(msg.method)) {
      this.handlers.get(msg.method)(msg.params);
    }
  }

  _rejectAll(err) {
    for (const { reject } of this.pending.values()) {
      reject(err);
    }
    this.pending.clear();
  }
}

module.exports = { LspClient };
