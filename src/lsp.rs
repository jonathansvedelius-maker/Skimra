//! Language server over stdio (JSON-RPC 2.0), with no external packages.
use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Write};

use crate::ast::{
    Base, Data, Element, Expr, ExprKind, Field, If, Mark, Name, RuleKind, Stmt, Tree,
};
use crate::diag::{Diag, Span, quote};
use crate::lexer::{self, Tok};
use crate::{compile, detect, format, parser};

const MAX_HEADER_LINE: usize = 8 * 1024;
const MAX_HEADERS: usize = 64;
const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;
const MAX_JSON_DEPTH: usize = 128;

pub fn run() -> Result<(), String> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let clean = serve(BufReader::new(stdin.lock()), stdout.lock())?;
    if clean {
        Ok(())
    } else {
        Err("Language server exited before shutdown.".into())
    }
}

/// Runs the LSP loop on any reader/writer pair. Returns true on clean shutdown/EOF.
pub fn serve<R: BufRead, W: Write>(mut reader: R, mut writer: W) -> Result<bool, String> {
    let mut server = Server {
        docs: HashMap::new(),
        shutdown: false,
    };
    loop {
        match read_message(&mut reader) {
            ReadOutcome::Eof => return Ok(true),
            ReadOutcome::TooLarge => {
                let err = error_response(Json::Null, -32600, "Message exceeds size limit.");
                write_message(&mut writer, &err)?;
                return Ok(true);
            }
            ReadOutcome::InvalidHeader => {
                let err = error_response(Json::Null, -32600, "Invalid LSP header.");
                write_message(&mut writer, &err)?;
                continue;
            }
            ReadOutcome::Message(body) => {
                let text = match String::from_utf8(body) {
                    Ok(t) => t,
                    Err(_) => {
                        let err = error_response(Json::Null, -32700, "Message is not valid UTF-8.");
                        write_message(&mut writer, &err)?;
                        continue;
                    }
                };
                let msg = match parse_json(&text) {
                    Ok(v) => v,
                    Err(e) => {
                        let err = error_response(Json::Null, -32700, &format!("Invalid JSON: {e}"));
                        write_message(&mut writer, &err)?;
                        continue;
                    }
                };
                if let Some(exit_clean) = server.handle(msg, &mut writer)? {
                    return Ok(exit_clean);
                }
            }
        }
    }
}

enum ReadOutcome {
    Eof,
    TooLarge,
    InvalidHeader,
    Message(Vec<u8>),
}

fn read_message<R: BufRead>(reader: &mut R) -> ReadOutcome {
    let mut content_length: Option<usize> = None;
    let mut headers_seen = 0usize;

    loop {
        let Some(line_bytes) = read_line_capped(reader, MAX_HEADER_LINE) else {
            return if headers_seen == 0 {
                ReadOutcome::Eof
            } else {
                ReadOutcome::InvalidHeader
            };
        };
        if line_bytes.len() > MAX_HEADER_LINE {
            return ReadOutcome::TooLarge;
        }
        let line = match std::str::from_utf8(&line_bytes) {
            Ok(s) => s.trim_end_matches(['\r', '\n']),
            Err(_) => return ReadOutcome::InvalidHeader,
        };
        if line.is_empty() {
            if headers_seen == 0 {
                continue;
            }
            break;
        }
        headers_seen += 1;
        if headers_seen > MAX_HEADERS {
            return ReadOutcome::TooLarge;
        }
        let Some((name, value)) = line.split_once(':') else {
            return ReadOutcome::InvalidHeader;
        };
        if name.trim().eq_ignore_ascii_case("content-length") {
            match value.trim().parse::<usize>() {
                Ok(n) => content_length = Some(n),
                Err(_) => return ReadOutcome::InvalidHeader,
            }
        }
    }

    let Some(len) = content_length else {
        return ReadOutcome::InvalidHeader;
    };
    if len > MAX_BODY_BYTES {
        return ReadOutcome::TooLarge;
    }
    let mut buf = vec![0u8; len];
    if reader.read_exact(&mut buf).is_err() {
        return ReadOutcome::Eof;
    }
    ReadOutcome::Message(buf)
}

fn read_line_capped<R: BufRead>(reader: &mut R, limit: usize) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let available = match reader.fill_buf() {
            Ok([]) => {
                return if out.is_empty() { None } else { Some(out) };
            }
            Ok(buf) => buf,
            Err(_) => return None,
        };
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            let room = (limit + 1).saturating_sub(out.len());
            out.extend_from_slice(&available[..take.min(room)]);
            reader.consume(take);
            return Some(out);
        }
        let n = available.len();
        if out.len() + n > limit {
            out.resize(limit + 1, 0);
            reader.consume(n);
            // Drain until newline or EOF so the stream stays bounded.
            loop {
                match reader.fill_buf() {
                    Ok([]) | Err(_) => return Some(out),
                    Ok(rest) => {
                        if let Some(pos) = rest.iter().position(|&b| b == b'\n') {
                            reader.consume(pos + 1);
                            return Some(out);
                        }
                        let m = rest.len();
                        reader.consume(m);
                    }
                }
            }
        }
        out.extend_from_slice(available);
        reader.consume(n);
    }
}

fn write_message<W: Write>(writer: &mut W, json: &Json) -> Result<(), String> {
    let body = json.to_string();
    write!(writer, "Content-Length: {}\r\n\r\n{}", body.len(), body)
        .and_then(|()| writer.flush())
        .map_err(|e| format!("Cannot write LSP message: {e}"))
}

struct Server {
    docs: HashMap<String, String>,
    shutdown: bool,
}

impl Server {
    /// Returns `Some(clean)` when the server should exit, `None` to keep running.
    fn handle<W: Write>(&mut self, msg: Json, writer: &mut W) -> Result<Option<bool>, String> {
        let Some(method) = msg.get("method").and_then(Json::as_str).map(str::to_string) else {
            return Ok(None);
        };
        let id = msg.get("id").cloned();
        let params = msg.get("params");

        if method == "exit" {
            return Ok(Some(self.shutdown));
        }

        if self.shutdown {
            if let Some(id) = id {
                write_message(
                    writer,
                    &error_response(id, -32600, "Server is shutting down."),
                )?;
            }
            return Ok(None);
        }

        match method.as_str() {
            "initialize" => {
                if let Some(id) = id {
                    let result = Json::obj(vec![
                        (
                            "capabilities",
                            Json::obj(vec![
                                (
                                    "textDocumentSync",
                                    Json::obj(vec![
                                        ("openClose", Json::Bool(true)),
                                        ("change", Json::Int(1)),
                                        (
                                            "save",
                                            Json::obj(vec![("includeText", Json::Bool(true))]),
                                        ),
                                    ]),
                                ),
                                ("hoverProvider", Json::Bool(true)),
                                ("definitionProvider", Json::Bool(true)),
                                ("documentFormattingProvider", Json::Bool(true)),
                            ]),
                        ),
                        (
                            "serverInfo",
                            Json::obj(vec![
                                ("name", Json::str("skimra")),
                                ("version", Json::str("0.1.0")),
                            ]),
                        ),
                    ]);
                    write_message(writer, &ok_response(id, result))?;
                }
            }
            "initialized" => {}
            "shutdown" => {
                self.shutdown = true;
                if let Some(id) = id {
                    write_message(writer, &ok_response(id, Json::Null))?;
                }
            }
            "textDocument/didOpen" => {
                if let Some(td) = params.and_then(|p| p.get("textDocument"))
                    && let (Some(uri), Some(text)) = (
                        td.get("uri").and_then(Json::as_str),
                        td.get("text").and_then(Json::as_str),
                    )
                {
                    let uri = uri.to_string();
                    let text = text.to_string();
                    self.docs.insert(uri.clone(), text.clone());
                    publish_diagnostics(writer, &uri, &text)?;
                }
            }
            "textDocument/didChange" => {
                if let Some(uri) = params
                    .and_then(|p| p.get("textDocument"))
                    .and_then(|td| td.get("uri"))
                    .and_then(Json::as_str)
                    && let Some(changes) = params
                        .and_then(|p| p.get("contentChanges"))
                        .and_then(Json::as_arr)
                {
                    let uri = uri.to_string();
                    let mut text = self.docs.get(&uri).cloned().unwrap_or_default();
                    for change in changes {
                        let Some(new_text) = change.get("text").and_then(Json::as_str) else {
                            continue;
                        };
                        if let Some(range) = change.get("range") {
                            apply_range_edit(&mut text, range, new_text);
                        } else {
                            text = new_text.to_string();
                        }
                    }
                    self.docs.insert(uri.clone(), text.clone());
                    publish_diagnostics(writer, &uri, &text)?;
                }
            }
            "textDocument/didSave" => {
                if let Some(uri) = params
                    .and_then(|p| p.get("textDocument"))
                    .and_then(|td| td.get("uri"))
                    .and_then(Json::as_str)
                {
                    let uri = uri.to_string();
                    if let Some(text) = params.and_then(|p| p.get("text")).and_then(Json::as_str) {
                        self.docs.insert(uri.clone(), text.to_string());
                    }
                    if let Some(text) = self.docs.get(&uri) {
                        publish_diagnostics(writer, &uri, text)?;
                    }
                }
            }
            "textDocument/didClose" => {
                if let Some(uri) = params
                    .and_then(|p| p.get("textDocument"))
                    .and_then(|td| td.get("uri"))
                    .and_then(Json::as_str)
                {
                    self.docs.remove(uri);
                    let notif = notification(
                        "textDocument/publishDiagnostics",
                        Json::obj(vec![
                            ("uri", Json::str(uri)),
                            ("diagnostics", Json::Arr(vec![])),
                        ]),
                    );
                    write_message(writer, &notif)?;
                }
            }
            "textDocument/hover" => {
                if let Some(id) = id {
                    let result = params.and_then(|p| self.hover(p)).unwrap_or(Json::Null);
                    write_message(writer, &ok_response(id, result))?;
                }
            }
            "textDocument/definition" => {
                if let Some(id) = id {
                    let result = params
                        .and_then(|p| self.definition(p))
                        .unwrap_or(Json::Null);
                    write_message(writer, &ok_response(id, result))?;
                }
            }
            "textDocument/formatting" => {
                if let Some(id) = id {
                    let result = params
                        .and_then(|p| self.formatting(p))
                        .unwrap_or(Json::Null);
                    write_message(writer, &ok_response(id, result))?;
                }
            }
            _ => {
                if let Some(id) = id {
                    write_message(
                        writer,
                        &error_response(id, -32601, &format!("Method not found: {method}")),
                    )?;
                }
            }
        }
        Ok(None)
    }

    fn hover(&self, params: &Json) -> Option<Json> {
        let (uri, line_0, utf16_col) = doc_position(params)?;
        let source = self.docs.get(uri)?;
        let (line, col) = utf16_to_char_pos(source, line_0, utf16_col);
        let analysis = analyze(source)?;
        let (span, target) = analysis.at(line, col)?;
        let markdown = analysis.hover_markdown(target)?;
        Some(Json::obj(vec![
            (
                "contents",
                Json::obj(vec![
                    ("kind", Json::str("markdown")),
                    ("value", Json::Str(markdown)),
                ]),
            ),
            ("range", range_json(span_to_range(source, span))),
        ]))
    }

    fn definition(&self, params: &Json) -> Option<Json> {
        let (uri, line_0, utf16_col) = doc_position(params)?;
        let source = self.docs.get(uri)?;
        let (line, col) = utf16_to_char_pos(source, line_0, utf16_col);
        let span = if let Some(analysis) = analyze(source) {
            let (_, target) = analysis.at(line, col)?;
            analysis.definition_span(target)?
        } else {
            fallback_definition(source, line, col)?
        };
        Some(Json::obj(vec![
            ("uri", Json::str(uri)),
            ("range", range_json(span_to_range(source, span))),
        ]))
    }

    fn formatting(&self, params: &Json) -> Option<Json> {
        let uri = params.get("textDocument")?.get("uri")?.as_str()?;
        let source = self.docs.get(uri)?;
        let formatted = format::format(source).ok()?;
        if formatted == *source {
            return Some(Json::Arr(vec![]));
        }
        let (end_line, end_char) = end_position(source);
        let edit = Json::obj(vec![
            ("range", range_json((0, 0, end_line, end_char))),
            ("newText", Json::Str(formatted)),
        ]);
        Some(Json::Arr(vec![edit]))
    }
}

fn doc_position(params: &Json) -> Option<(&str, usize, usize)> {
    let uri = params.get("textDocument")?.get("uri")?.as_str()?;
    let pos = params.get("position")?;
    let line = pos.get("line")?.as_usize()?;
    let character = pos.get("character")?.as_usize()?;
    Some((uri, line, character))
}

fn publish_diagnostics<W: Write>(writer: &mut W, uri: &str, source: &str) -> Result<(), String> {
    let diags = compile(source).err().unwrap_or_default();
    let items: Vec<Json> = diags.iter().map(|d| diag_json(source, d)).collect();
    let notif = notification(
        "textDocument/publishDiagnostics",
        Json::obj(vec![
            ("uri", Json::str(uri)),
            ("diagnostics", Json::Arr(items)),
        ]),
    );
    write_message(writer, &notif)
}

fn diag_json(source: &str, d: &Diag) -> Json {
    let message = if d.hint.is_empty() {
        d.message.clone()
    } else {
        format!("{}\n{}", d.message, d.hint)
    };
    Json::obj(vec![
        ("range", range_json(span_to_range(source, d.span))),
        ("severity", Json::Int(1)),
        ("code", Json::str(d.code)),
        ("source", Json::str("skimra")),
        ("message", Json::Str(message)),
    ])
}

fn range_json((sl, sc, el, ec): (usize, usize, usize, usize)) -> Json {
    Json::obj(vec![
        (
            "start",
            Json::obj(vec![
                ("line", Json::Int(sl as i64)),
                ("character", Json::Int(sc as i64)),
            ]),
        ),
        (
            "end",
            Json::obj(vec![
                ("line", Json::Int(el as i64)),
                ("character", Json::Int(ec as i64)),
            ]),
        ),
    ])
}

fn ok_response(id: Json, result: Json) -> Json {
    Json::obj(vec![
        ("jsonrpc", Json::str("2.0")),
        ("id", id),
        ("result", result),
    ])
}

fn error_response(id: Json, code: i64, message: &str) -> Json {
    Json::obj(vec![
        ("jsonrpc", Json::str("2.0")),
        ("id", id),
        (
            "error",
            Json::obj(vec![
                ("code", Json::Int(code)),
                ("message", Json::str(message)),
            ]),
        ),
    ])
}

fn notification(method: &str, params: Json) -> Json {
    Json::obj(vec![
        ("jsonrpc", Json::str("2.0")),
        ("method", Json::str(method)),
        ("params", params),
    ])
}

// --- UTF-16 position helpers ---

fn line_text(source: &str, line_0: usize) -> &str {
    let clean = source.strip_prefix('\u{feff}').unwrap_or(source);
    clean
        .split('\n')
        .nth(line_0)
        .unwrap_or("")
        .strip_suffix('\r')
        .unwrap_or_else(|| clean.split('\n').nth(line_0).unwrap_or(""))
}

/// Converts a 1-based char `Span` to a 0-based UTF-16 `(start_line, start_char, end_line, end_char)`.
pub fn span_to_range(source: &str, span: Span) -> (usize, usize, usize, usize) {
    let line_0 = span.line.saturating_sub(1);
    let text = line_text(source, line_0);
    let start_chars = span.col.saturating_sub(1);
    let end_chars = start_chars + span.len.max(1);
    let start_utf16: usize = text.chars().take(start_chars).map(char::len_utf16).sum();
    let end_utf16: usize = text.chars().take(end_chars).map(char::len_utf16).sum();
    (line_0, start_utf16, line_0, end_utf16)
}

/// Converts a 0-based UTF-16 position to a 1-based char `(line, col)` matching `Span`.
pub fn utf16_to_char_pos(source: &str, line_0: usize, utf16_col: usize) -> (usize, usize) {
    let text = line_text(source, line_0);
    let mut seen_utf16 = 0usize;
    let mut char_idx = 0usize;
    for ch in text.chars() {
        let w = ch.len_utf16();
        if seen_utf16 + w > utf16_col {
            break;
        }
        seen_utf16 += w;
        char_idx += 1;
    }
    (line_0 + 1, char_idx + 1)
}

fn end_position(source: &str) -> (usize, usize) {
    let mut line = 0usize;
    let mut last_start = 0usize;
    for (i, b) in source.bytes().enumerate() {
        if b == b'\n' {
            line += 1;
            last_start = i + 1;
        }
    }
    let tail = &source[last_start..];
    let tail = tail.strip_suffix('\r').unwrap_or(tail);
    let utf16: usize = tail.chars().map(char::len_utf16).sum();
    (line, utf16)
}

fn utf16_to_byte_offset(source: &str, line_0: usize, utf16_col: usize) -> usize {
    let mut cur_line = 0usize;
    let mut line_start = 0usize;
    if line_0 > 0 {
        for (i, b) in source.bytes().enumerate() {
            if b == b'\n' {
                cur_line += 1;
                line_start = i + 1;
                if cur_line == line_0 {
                    break;
                }
            }
        }
        if cur_line < line_0 {
            return source.len();
        }
    }
    let rest = &source[line_start..];
    let line_end = rest.find('\n').unwrap_or(rest.len());
    let line = rest[..line_end]
        .strip_suffix('\r')
        .unwrap_or(&rest[..line_end]);
    let mut seen_utf16 = 0usize;
    let mut byte_off = 0usize;
    for ch in line.chars() {
        if seen_utf16 >= utf16_col {
            break;
        }
        seen_utf16 += ch.len_utf16();
        byte_off += ch.len_utf8();
    }
    line_start + byte_off
}

fn apply_range_edit(text: &mut String, range: &Json, new_text: &str) {
    let Some(start) = range.get("start") else {
        return;
    };
    let Some(end) = range.get("end") else {
        return;
    };
    let (Some(sl), Some(sc), Some(el), Some(ec)) = (
        start.get("line").and_then(Json::as_usize),
        start.get("character").and_then(Json::as_usize),
        end.get("line").and_then(Json::as_usize),
        end.get("character").and_then(Json::as_usize),
    ) else {
        return;
    };
    let from = utf16_to_byte_offset(text, sl, sc);
    let to = utf16_to_byte_offset(text, el, ec).max(from);
    text.replace_range(from..to, new_text);
}

// --- Semantic index for hover and go-to-definition ---

#[derive(Clone, Debug)]
enum Target {
    Data(String),
    Screen(String),
    Func(String),
    Receiver(String),
    Purpose(String),
    Field(String, String),
}

struct Analysis {
    tree: Tree,
    refs: Vec<(Span, Target)>,
}

fn analyze(source: &str) -> Option<Analysis> {
    let lexed = lexer::lex(source).ok()?;
    let mut tree = parser::parse(&lexed.tokens).ok()?;
    let _ = detect::apply(&mut tree);
    let mut idx = Indexer {
        tree: &tree,
        refs: Vec::new(),
        aliases: Vec::new(),
        vars: Vec::new(),
    };
    idx.collect();
    let refs = idx.refs;
    Some(Analysis { tree, refs })
}

impl Analysis {
    fn at(&self, line: usize, col: usize) -> Option<(Span, &Target)> {
        let hit = |span: Span, inclusive_end: bool| {
            let end = span.col + span.len.max(1);
            span.line == line
                && col >= span.col
                && if inclusive_end { col <= end } else { col < end }
        };
        let exact = self
            .refs
            .iter()
            .filter(|(s, _)| hit(*s, false))
            .min_by_key(|(s, _)| s.len);
        if let Some((s, t)) = exact {
            return Some((*s, t));
        }
        self.refs
            .iter()
            .filter(|(s, _)| hit(*s, true))
            .min_by_key(|(s, _)| s.len)
            .map(|(s, t)| (*s, t))
    }

    fn definition_span(&self, target: &Target) -> Option<Span> {
        match target {
            Target::Data(name) => self
                .tree
                .data
                .iter()
                .find(|d| d.name.text == *name)
                .map(|d| d.name.span),
            Target::Screen(name) => self
                .tree
                .screens
                .iter()
                .find(|s| s.name.text == *name)
                .map(|s| s.name.span),
            Target::Func(name) => self
                .tree
                .funcs
                .iter()
                .find(|f| f.name.text == *name)
                .map(|f| f.name.span),
            Target::Receiver(name) => self
                .tree
                .receivers
                .iter()
                .find(|r| r.name.text == *name)
                .map(|r| r.name.span),
            Target::Purpose(name) => self
                .tree
                .purposes
                .iter()
                .find(|p| p.name.text == *name)
                .map(|p| p.name.span),
            Target::Field(data, field) => self
                .tree
                .data
                .iter()
                .find(|d| d.name.text == *data)
                .and_then(|d| d.fields.iter().find(|f| f.name.text == *field))
                .map(|f| f.name.span),
        }
    }

    fn hover_markdown(&self, target: &Target) -> Option<String> {
        match target {
            Target::Field(data_name, field_name) => {
                let data = self.tree.data.iter().find(|d| d.name.text == *data_name)?;
                let field = data.fields.iter().find(|f| f.name.text == *field_name)?;
                let ty_str = format_field_type(field);
                let purposes: Vec<&str> = self
                    .tree
                    .purposes
                    .iter()
                    .filter(|p| {
                        p.uses
                            .iter()
                            .any(|(d, f)| d.text == *data_name && f.text == *field_name)
                    })
                    .map(|p| p.name.text.as_str())
                    .collect();

                let status = if field.ty.personal {
                    let kind = if detect::kind(&field.name.text) == Some(detect::Kind::Sensitive) {
                        "Protected (sensitive)"
                    } else {
                        "Protected"
                    };
                    if purposes.is_empty() {
                        format!("{kind} — not used by any purpose.")
                    } else if purposes.len() == 1 {
                        format!("{kind} — used by purpose: {}.", purposes[0])
                    } else {
                        format!("{kind} — used by purposes: {}.", purposes.join(", "))
                    }
                } else if field.mark == Mark::Public {
                    "Open (public) — no purpose needed.".into()
                } else {
                    "Open — no purpose needed.".into()
                };
                Some(format!("`{data_name}.{field_name}: {ty_str}`\n\n{status}"))
            }
            Target::Data(name) => {
                let data = self.tree.data.iter().find(|d| d.name.text == *name)?;
                let written = || data.fields.iter().filter(|f| !f.made);
                let protected = written().filter(|f| f.ty.personal).count();
                Some(format!(
                    "`data {}` — {} fields ({} protected).",
                    data.name.text,
                    written().count(),
                    protected
                ))
            }
            Target::Receiver(name) => {
                let r = self.tree.receivers.iter().find(|r| r.name.text == *name)?;
                Some(format!("receiver {} — {}", name, r.label))
            }
            Target::Purpose(name) => {
                let p = self.tree.purposes.iter().find(|p| p.name.text == *name)?;
                let mut lines = vec![format!("`purpose {}`", p.name.text)];
                if !p.reason.is_empty() {
                    lines.push(format!("Reason: {}", p.reason));
                }
                if !p.uses.is_empty() {
                    let fields: Vec<String> = p
                        .uses
                        .iter()
                        .map(|(d, f)| format!("{}.{}", d.text, f.text))
                        .collect();
                    lines.push(format!("Uses: {}", fields.join(", ")));
                }
                if !p.who.is_empty() {
                    let roles: Vec<&str> = p.who.iter().map(|r| r.text.as_str()).collect();
                    lines.push(format!("Who: {}", roles.join(", ")));
                }
                if let Some((hours, _)) = p.open {
                    lines.push(format!("Opened for {hours} hours at a time"));
                }
                Some(lines.join("\n\n"))
            }
            Target::Func(name) => {
                let f = self.tree.funcs.iter().find(|f| f.name.text == *name)?;
                let params: Vec<String> = f
                    .params
                    .iter()
                    .map(|p| {
                        let mark = if p.ty.personal { "personal " } else { "" };
                        format!("{}: {mark}{}", p.name.text, show_base(&p.ty.base))
                    })
                    .collect();
                let ret = if f.result.base == Base::Nothing {
                    String::new()
                } else {
                    let mark = if f.result.personal { "personal " } else { "" };
                    format!(" -> {mark}{}", show_base(&f.result.base))
                };
                Some(format!("`fn {}({}){ret}`", f.name.text, params.join(", ")))
            }
            Target::Screen(name) => {
                let s = self.tree.screens.iter().find(|s| s.name.text == *name)?;
                let kind = if s.api { "api" } else { "screen" };
                let mut detail = format!("`{kind} {}`", s.name.text);
                if let Some(p) = &s.purpose {
                    detail.push_str(&format!(" for {}", p.text));
                }
                if s.anyone.is_some() {
                    detail.push_str(" (who anyone)");
                } else if !s.who.is_empty() {
                    let roles: Vec<&str> = s.who.iter().map(|r| r.text.as_str()).collect();
                    detail.push_str(&format!(" (who {})", roles.join(", ")));
                }
                Some(detail)
            }
        }
    }
}

fn format_field_type(field: &Field) -> String {
    let opt = if field.optional { "optional " } else { "" };
    if !field.choices.is_empty() {
        let kind = if field.ty.base == Base::Choices {
            "Choices"
        } else {
            "Choice"
        };
        let items: Vec<String> = field.choices.iter().map(|c| quote(c)).collect();
        format!("{opt}{kind}({})", items.join(", "))
    } else {
        format!("{opt}{}", show_base(&field.ty.base))
    }
}

fn show_base(base: &Base) -> String {
    match base {
        Base::Text => "Text".into(),
        Base::Bool => "Bool".into(),
        Base::Int => "Int".into(),
        Base::Decimal(n) => format!("Decimal({n})"),
        Base::Date => "Date".into(),
        Base::Time => "Time".into(),
        Base::Image => "Image".into(),
        Base::File => "File".into(),
        Base::Choices => "Choices".into(),
        Base::Record(name) => name.clone(),
        Base::Person => "Person".into(),
        Base::Nothing => "nothing".into(),
    }
}

struct Indexer<'a> {
    tree: &'a Tree,
    refs: Vec<(Span, Target)>,
    aliases: Vec<(String, String)>,
    vars: Vec<(String, Option<String>)>,
}

impl<'a> Indexer<'a> {
    fn find_data(&self, name: &str) -> Option<&'a Data> {
        self.tree.data.iter().find(|d| d.name.text == name)
    }

    fn has_field(&self, data: &str, field: &str) -> bool {
        self.find_data(data)
            .is_some_and(|d| d.fields.iter().any(|f| f.name.text == field))
    }

    fn field_record_type(&self, data: &str, field: &str) -> Option<String> {
        let f = self
            .find_data(data)?
            .fields
            .iter()
            .find(|f| f.name.text == field)?;
        match &f.ty.base {
            Base::Record(r) => Some(r.clone()),
            _ => None,
        }
    }

    fn collect(&mut self) {
        if let Some(space) = &self.tree.space {
            self.refs
                .push((space.data.span, Target::Data(space.data.text.clone())));
        }
        for r in &self.tree.receivers {
            self.refs
                .push((r.name.span, Target::Receiver(r.name.text.clone())));
        }
        for purpose in &self.tree.purposes {
            for r in &purpose.to {
                if r.text != "log" {
                    self.refs.push((r.span, Target::Receiver(r.text.clone())));
                }
            }
            self.refs.push((
                purpose.name.span,
                Target::Purpose(purpose.name.text.clone()),
            ));
            for (data, field) in &purpose.uses {
                self.refs.push((data.span, Target::Data(data.text.clone())));
                // Fault.status.person is who took the steps of that field.
                let name = field.text.strip_suffix(".person").unwrap_or(&field.text);
                self.refs.push((
                    field.span,
                    Target::Field(data.text.clone(), name.to_string()),
                ));
            }
        }
        for data in &self.tree.data {
            let dname = data.name.text.clone();
            self.refs
                .push((data.name.span, Target::Data(dname.clone())));
            let keep = self.aliases.len();
            if let Some(alias) = &data.alias {
                self.aliases.push((alias.text.clone(), dname.clone()));
            }
            if let Some(places) = &data.places {
                self.path(&dname, &places.limit.path().unwrap_or_default());
                for name in &places.each {
                    self.path(&dname, std::slice::from_ref(name));
                }
                if let Some(filter) = &places.filter {
                    self.expr(filter, Some(&dname));
                }
            }
            // The two that `places` makes are not written anywhere.
            for field in data.fields.iter().filter(|f| !f.made) {
                self.refs.push((
                    field.name.span,
                    Target::Field(dname.clone(), field.name.text.clone()),
                ));
                if let Base::Record(target) = &field.ty.base {
                    self.refs
                        .push((field.ty_span, Target::Data(target.clone())));
                }
                if let Some(filter) = &field.filter {
                    let target_data = match &field.ty.base {
                        Base::Record(r) => Some(r.as_str()),
                        _ => None,
                    };
                    self.expr(filter, target_data);
                }
                if let Some(default) = &field.default {
                    self.expr(default, None);
                }
            }
            for path in data.seen.iter().chain(&data.changed).flatten() {
                self.path(&dname, path);
            }
            let after = data.keep.as_ref().and_then(|k| k.after.as_ref());
            for name in data.receipt.iter().flat_map(|r| &r.changes).chain(after) {
                self.refs
                    .push((name.span, Target::Field(dname.clone(), name.text.clone())));
            }
            if let Some(shown) = &data.shown {
                self.expr(shown, Some(&dname));
            }
            for rule in &data.rules {
                match &rule.kind {
                    RuleKind::Check(expr) => self.expr(expr, Some(&dname)),
                    RuleKind::Unique(names, filter) => {
                        for name in names {
                            self.refs
                                .push((name.span, Target::Field(dname.clone(), name.text.clone())));
                        }
                        if let Some(filter) = filter {
                            self.expr(filter, Some(&dname));
                        }
                    }
                }
            }
            self.aliases.truncate(keep);
        }
        for func in &self.tree.funcs {
            self.refs
                .push((func.name.span, Target::Func(func.name.text.clone())));
            let keep_vars = self.vars.len();
            for param in &func.params {
                let rec = match &param.ty.base {
                    Base::Record(r) => {
                        self.refs.push((param.ty_span, Target::Data(r.clone())));
                        Some(r.clone())
                    }
                    _ => None,
                };
                self.vars.push((param.name.text.clone(), rec));
            }
            self.stmts(&func.body, None);
            self.vars.truncate(keep_vars);
        }
        for screen in &self.tree.screens {
            self.refs
                .push((screen.name.span, Target::Screen(screen.name.text.clone())));
            if let Some(p) = &screen.purpose {
                self.refs.push((p.span, Target::Purpose(p.text.clone())));
            }
            let keep_vars = self.vars.len();
            self.elements(&screen.body, None);
            self.vars.truncate(keep_vars);
        }
    }

    fn elements(&mut self, elements: &[Element], current: Option<&str>) {
        let keep_vars = self.vars.len();
        for el in elements {
            match el {
                Element::Named(_, inner) => self.elements(std::slice::from_ref(inner), current),
                Element::Heading(e)
                | Element::File(_, e)
                | Element::Text(e)
                | Element::Warning(e)
                | Element::Link(_, e) => self.expr(e, current),
                Element::Open(target, label) => {
                    let mut screens = self.tree.screens.iter().filter(|s| !s.api);
                    if screens.any(|s| s.name.text == target.text) {
                        self.refs
                            .push((target.span, Target::Screen(target.text.clone())));
                    }
                    self.expr(label, current);
                }
                Element::Print(..) => {}
                Element::History { field, .. } => {
                    if let Some(data) = current {
                        self.path(data, std::slice::from_ref(field));
                    }
                }
                Element::Let(name, e) => {
                    let rec = self.expr_record_type(e, current);
                    self.expr(e, current);
                    self.vars.push((name.text.clone(), rec));
                }
                Element::Form { data, .. } => {
                    self.refs.push((data.span, Target::Data(data.text.clone())));
                }
                Element::List(list) => {
                    let dname = list.data.text.as_str();
                    self.refs
                        .push((list.data.span, Target::Data(list.data.text.clone())));
                    let keep_aliases = self.aliases.len();
                    if let Some(alias) = &list.alias {
                        self.aliases
                            .push((alias.text.clone(), list.data.text.clone()));
                    }
                    if let Some(filter) = &list.filter {
                        self.expr(filter, Some(dname));
                    }
                    for path in &list.search {
                        self.path(&list.data.text, path);
                    }
                    self.order(&list.data.text, &list.order);
                    self.elements(&list.body, Some(dname));
                    self.aliases.truncate(keep_aliases);
                }
                Element::Export(export) => {
                    let data = &export.data;
                    self.refs.push((data.span, Target::Data(data.text.clone())));
                    let keep_aliases = self.aliases.len();
                    if let Some(alias) = &export.alias {
                        self.aliases.push((alias.text.clone(), data.text.clone()));
                    }
                    if let Some(filter) = &export.filter {
                        self.expr(filter, Some(&data.text));
                    }
                    self.order(&data.text, &export.order);
                    for path in &export.columns {
                        self.path(&data.text, path);
                    }
                    self.aliases.truncate(keep_aliases);
                }
                Element::Button {
                    label, asks, body, ..
                } => {
                    self.expr(label, current);
                    if let Some(d) = current {
                        for ask in asks {
                            self.refs
                                .push((ask.span, Target::Field(d.to_string(), ask.text.clone())));
                        }
                    }
                    let keep_inner = self.vars.len();
                    self.stmts(body, current);
                    self.vars.truncate(keep_inner);
                }
                Element::If(If {
                    cond, then, other, ..
                }) => {
                    self.expr(cond, current);
                    self.elements(then, current);
                    if let Some(other) = other {
                        self.elements(other, current);
                    }
                }
            }
        }
        self.vars.truncate(keep_vars);
    }

    fn order(&mut self, data: &str, order: &[(Name, bool)]) {
        for (field, _) in order {
            self.path(data, std::slice::from_ref(field));
        }
    }

    /// Fields that lead on from each other, like team.leader. A role in the same place is no field.
    fn path(&mut self, data: &str, path: &[Name]) {
        let mut data = data.to_string();
        for name in path {
            if !self.has_field(&data, &name.text) {
                return;
            }
            let target = Target::Field(data.clone(), name.text.clone());
            self.refs.push((name.span, target));
            let Some(next) = self.field_record_type(&data, &name.text) else {
                return;
            };
            data = next;
        }
    }

    fn stmts(&mut self, stmts: &[Stmt], current: Option<&str>) {
        let keep_vars = self.vars.len();
        for stmt in stmts {
            match stmt {
                Stmt::Let(name, e) => {
                    let rec = self.expr_record_type(e, current);
                    self.expr(e, current);
                    self.vars.push((name.text.clone(), rec));
                }
                Stmt::Assign(name, e) => {
                    if let Some(d) = current {
                        self.refs
                            .push((name.span, Target::Field(d.to_string(), name.text.clone())));
                    }
                    self.expr(e, current);
                }
                Stmt::Call(e) | Stmt::Return(_, Some(e)) => self.expr(e, current),
                Stmt::Remove(_) | Stmt::Return(_, None) => {}
                Stmt::Change(many, body) => {
                    self.refs
                        .push((many.data.span, Target::Data(many.data.text.clone())));
                    let keep_aliases = self.aliases.len();
                    if let Some(alias) = &many.alias {
                        self.aliases
                            .push((alias.text.clone(), many.data.text.clone()));
                    }
                    if let Some(filter) = &many.filter {
                        self.expr(filter, Some(&many.data.text));
                    }
                    self.stmts(body, Some(&many.data.text));
                    self.aliases.truncate(keep_aliases);
                }
                Stmt::RemoveAll(many) => {
                    self.refs
                        .push((many.data.span, Target::Data(many.data.text.clone())));
                    let keep_aliases = self.aliases.len();
                    if let Some(alias) = &many.alias {
                        self.aliases
                            .push((alias.text.clone(), many.data.text.clone()));
                    }
                    if let Some(filter) = &many.filter {
                        self.expr(filter, Some(&many.data.text));
                    }
                    self.aliases.truncate(keep_aliases);
                }
                Stmt::Send(n, values) => {
                    self.refs.push((n.span, Target::Receiver(n.text.clone())));
                    for (_, v) in values {
                        self.expr(v, current);
                    }
                }
                Stmt::Add { data, values, .. } => {
                    self.refs.push((data.span, Target::Data(data.text.clone())));
                    for (field, value) in values {
                        self.refs.push((
                            field.span,
                            Target::Field(data.text.clone(), field.text.clone()),
                        ));
                        self.expr(value, current);
                    }
                }
                Stmt::If(If {
                    cond, then, other, ..
                }) => {
                    self.expr(cond, current);
                    self.stmts(then, current);
                    if let Some(other) = other {
                        self.stmts(other, current);
                    }
                }
            }
        }
        self.vars.truncate(keep_vars);
    }

    fn expr(&mut self, expr: &Expr, current: Option<&str>) {
        match &expr.kind {
            ExprKind::Text(_)
            | ExprKind::Int(_)
            | ExprKind::Decimal(..)
            | ExprKind::Bool(_)
            | ExprKind::Date(_)
            | ExprKind::Time(_) => {}
            ExprKind::Join(parts) => {
                for p in parts {
                    self.expr(p, current);
                }
            }
            ExprKind::Fold {
                data,
                value,
                filter,
                other,
                ..
            } => {
                self.refs.push((data.span, Target::Data(data.text.clone())));
                if let Some(val) = value {
                    self.expr(val, Some(&data.text));
                }
                if let Some(filt) = filter {
                    self.expr(filt, Some(&data.text));
                }
                if let Some(fb) = other {
                    self.expr(fb, current);
                }
            }
            ExprKind::Share(_, a, b, other) => {
                self.expr(a, current);
                self.expr(b, current);
                self.expr(other, current);
            }
            ExprKind::Name(name) => {
                if let Some(d) = current
                    && !self.is_local_or_alias(name)
                    && self.has_field(d, name)
                {
                    self.refs
                        .push((expr.span, Target::Field(d.to_string(), name.clone())));
                } else if self.find_data(name).is_some() {
                    self.refs.push((expr.span, Target::Data(name.clone())));
                }
            }
            ExprKind::Field(base, field) => {
                self.expr(base, current);
                if let Some(rec) = self.expr_record_type(base, current) {
                    self.refs
                        .push((field.span, Target::Field(rec, field.text.clone())));
                }
            }
            ExprKind::Call(name, args) => {
                if self.tree.funcs.iter().any(|f| f.name.text == name.text) {
                    self.refs.push((name.span, Target::Func(name.text.clone())));
                }
                for arg in args {
                    self.expr(arg, current);
                }
            }
            ExprKind::Not(inner) | ExprKind::Neg(inner) => self.expr(inner, current),
            ExprKind::Bin(_, left, right) => {
                self.expr(left, current);
                self.expr(right, current);
            }
        }
    }

    fn is_local_or_alias(&self, name: &str) -> bool {
        name == "it"
            || self.vars.iter().any(|(v, _)| v == name)
            || self.aliases.iter().any(|(a, _)| a == name)
    }

    fn expr_record_type(&self, expr: &Expr, current: Option<&str>) -> Option<String> {
        match &expr.kind {
            ExprKind::Name(name) => {
                if name == "it" {
                    return current.map(str::to_string);
                }
                if let Some((_, rec)) = self.vars.iter().rev().find(|(v, _)| v == name) {
                    return rec.clone();
                }
                if let Some((_, d)) = self.aliases.iter().rev().find(|(a, _)| a == name) {
                    return Some(d.clone());
                }
                if let Some(d) = current
                    && let Some(rec) = self.field_record_type(d, name)
                {
                    return Some(rec);
                }
                // In `sum(Line.amount)`, `Line` is a data name.
                if self.find_data(name).is_some() {
                    return Some(name.clone());
                }
                None
            }
            ExprKind::Field(base, field) => {
                let rec = self.expr_record_type(base, current)?;
                self.field_record_type(&rec, &field.text)
            }
            ExprKind::Call(name, _) => {
                let func = self.tree.funcs.iter().find(|f| f.name.text == name.text)?;
                match &func.result.base {
                    Base::Record(r) => Some(r.clone()),
                    _ => None,
                }
            }
            _ => None,
        }
    }
}

/// Fallback token-only go-to-definition when the file has a syntax error while editing.
fn fallback_definition(source: &str, line: usize, col: usize) -> Option<Span> {
    let lexed = lexer::lex(source).ok()?;
    let tokens = &lexed.tokens;
    let mut defs: HashMap<&str, Span> = HashMap::new();
    for pair in tokens.windows(2) {
        if let (Tok::Ident(kw), Tok::Ident(name)) = (&pair[0].tok, &pair[1].tok)
            && matches!(
                kw.as_str(),
                "data" | "screen" | "api" | "fn" | "purpose" | "receiver"
            )
        {
            defs.entry(name.as_str()).or_insert(pair[1].span);
        }
    }
    let word = find_ident_at(tokens, line, col)?;
    defs.get(word).copied()
}

fn find_ident_at(tokens: &[lexer::Token], line: usize, col: usize) -> Option<&str> {
    for tok in tokens {
        match &tok.tok {
            Tok::Ident(name) => {
                let end = tok.span.col + tok.span.len.max(1);
                if tok.span.line == line && col >= tok.span.col && col <= end {
                    return Some(name.as_str());
                }
            }
            Tok::Template(parts) => {
                for part in parts {
                    if let lexer::Part::Code(inner) = part
                        && let Some(found) = find_ident_at(inner, line, col)
                    {
                        return Some(found);
                    }
                }
            }
            _ => {}
        }
    }
    None
}

// --- Minimal JSON parser and serializer ---

#[derive(Debug, Clone)]
enum Json {
    Null,
    Bool(bool),
    Int(i64),
    Float(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    fn str(s: &str) -> Self {
        Json::Str(s.to_string())
    }

    fn obj(pairs: Vec<(&str, Json)>) -> Self {
        Json::Obj(pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }

    fn get(&self, key: &str) -> Option<&Json> {
        let Json::Obj(pairs) = self else {
            return None;
        };
        pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    fn as_str(&self) -> Option<&str> {
        match self {
            Json::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }

    fn as_usize(&self) -> Option<usize> {
        match self {
            Json::Int(n) if *n >= 0 => usize::try_from(*n).ok(),
            _ => None,
        }
    }

    fn as_arr(&self) -> Option<&[Json]> {
        match self {
            Json::Arr(a) => Some(a.as_slice()),
            _ => None,
        }
    }

    fn write_to(&self, out: &mut String) {
        match self {
            Json::Null => out.push_str("null"),
            Json::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            Json::Int(n) => out.push_str(&n.to_string()),
            Json::Float(n) => out.push_str(&n.to_string()),
            Json::Str(s) => out.push_str(&quote(s)),
            Json::Arr(items) => {
                out.push('[');
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    item.write_to(out);
                }
                out.push(']');
            }
            Json::Obj(pairs) => {
                out.push('{');
                for (i, (k, v)) in pairs.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    out.push_str(&quote(k));
                    out.push(':');
                    v.write_to(out);
                }
                out.push('}');
            }
        }
    }
}

impl std::fmt::Display for Json {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut out = String::new();
        self.write_to(&mut out);
        f.write_str(&out)
    }
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
    depth: usize,
}

fn parse_json(input: &str) -> Result<Json, String> {
    let mut p = JsonParser {
        bytes: input.as_bytes(),
        pos: 0,
        depth: 0,
    };
    let val = p.value()?;
    p.ws();
    if p.pos != p.bytes.len() {
        return Err("trailing characters".into());
    }
    Ok(val)
}

impl JsonParser<'_> {
    fn ws(&mut self) {
        while self.pos < self.bytes.len()
            && matches!(self.bytes[self.pos], b' ' | b'\t' | b'\r' | b'\n')
        {
            self.pos += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn value(&mut self) -> Result<Json, String> {
        self.ws();
        if self.depth >= MAX_JSON_DEPTH {
            return Err("nesting too deep".into());
        }
        match self.peek() {
            Some(b'n') => self.lit(b"null", Json::Null),
            Some(b't') => self.lit(b"true", Json::Bool(true)),
            Some(b'f') => self.lit(b"false", Json::Bool(false)),
            Some(b'"') => self.string().map(Json::Str),
            Some(b'[') => self.array(),
            Some(b'{') => self.object(),
            Some(b'-' | b'0'..=b'9') => self.number(),
            Some(c) => Err(format!("unexpected byte 0x{c:02x}")),
            None => Err("unexpected end of input".into()),
        }
    }

    fn lit(&mut self, word: &[u8], val: Json) -> Result<Json, String> {
        if self.bytes[self.pos..].starts_with(word) {
            self.pos += word.len();
            Ok(val)
        } else {
            Err("invalid literal".into())
        }
    }

    fn array(&mut self) -> Result<Json, String> {
        self.pos += 1;
        self.depth += 1;
        let mut items = Vec::new();
        self.ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            self.depth -= 1;
            return Ok(Json::Arr(items));
        }
        loop {
            items.push(self.value()?);
            self.ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    self.depth -= 1;
                    return Ok(Json::Arr(items));
                }
                _ => return Err("expected , or ]".into()),
            }
        }
    }

    fn object(&mut self) -> Result<Json, String> {
        self.pos += 1;
        self.depth += 1;
        let mut pairs = Vec::new();
        self.ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            self.depth -= 1;
            return Ok(Json::Obj(pairs));
        }
        loop {
            self.ws();
            if self.peek() != Some(b'"') {
                return Err("expected string key".into());
            }
            let key = self.string()?;
            self.ws();
            if self.peek() != Some(b':') {
                return Err("expected :".into());
            }
            self.pos += 1;
            let val = self.value()?;
            pairs.push((key, val));
            self.ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    self.depth -= 1;
                    return Ok(Json::Obj(pairs));
                }
                _ => return Err("expected , or }".into()),
            }
        }
    }

    fn number(&mut self) -> Result<Json, String> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        let digits_start = self.pos;
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.pos += 1;
        }
        if self.pos == digits_start {
            return Err("invalid number".into());
        }
        let mut is_float = false;
        if self.peek() == Some(b'.') {
            is_float = true;
            self.pos += 1;
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            is_float = true;
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        let raw = std::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| "invalid number".to_string())?;
        if is_float {
            raw.parse::<f64>()
                .map(Json::Float)
                .map_err(|_| "invalid float".into())
        } else {
            raw.parse::<i64>()
                .map(Json::Int)
                .map_err(|_| "invalid integer".into())
        }
    }

    fn string(&mut self) -> Result<String, String> {
        self.pos += 1; // skip opening "
        let mut out = String::new();
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            match b {
                b'"' => {
                    self.pos += 1;
                    return Ok(out);
                }
                b'\\' => {
                    self.pos += 1;
                    let esc = *self.bytes.get(self.pos).ok_or("unterminated escape")?;
                    self.pos += 1;
                    match esc {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{0008}'),
                        b'f' => out.push('\u{000c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let code = self.hex4()?;
                            if (0xD800..=0xDBFF).contains(&code) {
                                if self.bytes.get(self.pos..self.pos + 2) != Some(b"\\u") {
                                    return Err("unpaired high surrogate".into());
                                }
                                self.pos += 2;
                                let low = self.hex4()?;
                                if !(0xDC00..=0xDFFF).contains(&low) {
                                    return Err("invalid low surrogate".into());
                                }
                                let combined = 0x10000
                                    + (((code as u32 - 0xD800) << 10) | (low as u32 - 0xDC00));
                                let ch = char::from_u32(combined).ok_or("invalid surrogate")?;
                                out.push(ch);
                            } else {
                                let ch = char::from_u32(code as u32).ok_or("invalid code point")?;
                                out.push(ch);
                            }
                        }
                        _ => return Err("unknown escape".into()),
                    }
                }
                0x00..=0x1F => return Err("control character in string".into()),
                _ => {
                    let rest = std::str::from_utf8(&self.bytes[self.pos..])
                        .map_err(|_| "invalid utf-8".to_string())?;
                    let ch = rest.chars().next().ok_or("unexpected end")?;
                    out.push(ch);
                    self.pos += ch.len_utf8();
                }
            }
        }
        Err("unterminated string".into())
    }

    fn hex4(&mut self) -> Result<u16, String> {
        let slice = self
            .bytes
            .get(self.pos..self.pos + 4)
            .ok_or("short \\u escape")?;
        let text = std::str::from_utf8(slice).map_err(|_| "invalid \\u escape".to_string())?;
        let val = u16::from_str_radix(text, 16).map_err(|_| "invalid hex in \\u".to_string())?;
        self.pos += 4;
        Ok(val)
    }
}
