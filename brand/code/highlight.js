// Colours Skimra in a page. It needs nothing else and changes only code that says it is Skimra:
//   <pre><code class="language-skimra">…</code></pre>
// A build can use skimraHighlight(source), which gives HTML back. The colours are in code.css.
(() => {
  const set = (words) => new Set(words.split(" "));
  const WORDS = set(
    "app language theme roles space front terms receiver purpose data fn screen api and or not has if else return let list form button change remove add heading text warning phone email map open print export search check unique shown reason basis uses who to for where by down empty asks as keep days hours until removed create question receipt may see cancel color font density design history with places each steps seen changed invites send file image after",
  );
  // `public` is what whoever reads the file has to look for, so it does not look like the other words.
  const VALUES = set("public personal optional true false none today now me it anyone");
  // Fields are often called this too. As words of the language they come first.
  const FIRST = set("phone email map image file");
  const TOKEN = /(\/\/[^\n]*)|(")|(\d{4}-\d\d-\d\d|\d\d:\d\d|\d+(?:\.\d+)?)|([\p{L}_][\p{L}\p{N}_]*)|(->|[=!<>]=|[^\s\p{L}\p{N}_"])/uy;

  const escape = (text) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const span = (kind, text) => (kind && text ? `<span class="sk-${kind}">${escape(text)}</span>` : escape(text));

  // Text ends at a quote that is not inside { }. Each part is a kind and where it ends.
  function text(source, start, line) {
    const parts = [];
    let from = start;
    let at = start + 1;
    while (at < line.end) {
      if (source[at] === "\\") at += 2;
      else if (source[at] === '"') return [...parts, ["string", source.slice(from, at + 1)]];
      else if (source[at] === "{" && !line.noEnd) {
        const hole = /\{(?:[^}"\n]|"(?:[^"\\\n]|\\.)*")*\}/y;
        hole.lastIndex = at;
        const found = hole.exec(source);
        if (found) {
          parts.push(["string", source.slice(from, at)], ["hole", found[0]]);
          from = at + found[0].length;
          at = from;
        } else {
          line.noEnd = true;
          at++;
        }
      } else at++;
    }
    return [...parts, ["string", source.slice(from, Math.min(at, line.end))]];
  }

  function kind(source, word, start, line) {
    const end = start + word.length;
    const rest = source.slice(end, line.end);
    if (source[start - 1] === "." || /^\s*(?:"(?:[^"\\]|\\.)*"\s*)?:/.test(rest)) return "name";
    if (VALUES.has(word)) return "value";
    let last = start - 1;
    while (last >= line.start && /\s/.test(source[last])) last--;
    const before = last < line.start ? "" : source[last];
    const plain = (FIRST.has(word) && !["", "{", "}"].includes(before)) || (["days", "hours"].includes(word) && !/\d/.test(before));
    if (WORDS.has(word)) return plain ? "" : "word";
    if (/^\s*\(/.test(rest)) return "call";
    return /^\p{Lu}/u.test(word) ? "type" : "";
  }

  function skimraHighlight(source) {
    let out = "";
    let at = 0;
    // The line that is read. `noEnd` is set when a { on it has no end, so that it is not searched for one again.
    let line = { start: 0, end: -1 };
    while (at < source.length) {
      if (at > line.end) {
        const end = source.indexOf("\n", at);
        line = { start: at, end: end < 0 ? source.length : end, noEnd: false };
      }
      TOKEN.lastIndex = at;
      const found = TOKEN.exec(source);
      if (!found) {
        out += escape(source[at++]);
        continue;
      }
      const [all, comment, quote, number, word] = found;
      if (quote) {
        for (const [k, part] of text(source, at, line)) {
          out += span(k, part);
          at += part.length;
        }
        continue;
      }
      out += span(comment ? "comment" : number ? "number" : word ? kind(source, word, at, line) : "sign", all);
      at += all.length;
    }
    return out;
  }

  globalThis.skimraHighlight = skimraHighlight;
  if (globalThis.document) {
    const run = () => {
      for (const code of document.querySelectorAll("code.language-skimra, code.language-skim")) code.innerHTML = skimraHighlight(code.textContent);
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run);
    else run();
  }
})();
