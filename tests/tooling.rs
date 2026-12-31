use std::fs;
use std::io::{self, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};

use skimra::{codegen, compile, format, lexer, lsp};

static COUNTER: AtomicUsize = AtomicUsize::new(0);

fn bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_skimra"))
}

fn temp_dir(label: &str) -> PathBuf {
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir =
        std::env::temp_dir().join(format!("skimra-tooling-{label}-{}-{n}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn tracked_skim_files() -> Vec<PathBuf> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let output = Command::new("git")
        .current_dir(root)
        .args(["ls-files", "apps/", "examples/"])
        .output()
        .expect("git ls-files");
    assert!(output.status.success(), "git ls-files failed");
    String::from_utf8(output.stdout)
        .expect("utf8 paths")
        .lines()
        .filter(|line| line.ends_with(".skim"))
        .map(|line| root.join(line))
        .collect()
}

#[test]
fn fmt_preserves_tokens_js_and_is_idempotent_across_all_apps() {
    let files = tracked_skim_files();
    assert!(files.len() >= 100, "expected full app corpus");

    for path in &files {
        let source = fs::read_to_string(path).expect("read app");
        let first = format::format(&source).unwrap_or_else(|d| {
            panic!("format failed on {}: {}", path.display(), d.message);
        });
        let second = format::format(&first).unwrap_or_else(|d| {
            panic!("second format failed on {}: {}", path.display(), d.message);
        });
        assert_eq!(
            first,
            second,
            "formatter is not idempotent on {}",
            path.display()
        );

        // Token equality (ignoring spans, which Token::PartialEq already does).
        let orig_tokens = lexer::lex(&source).expect("lex orig").tokens;
        let fmt_tokens = lexer::lex(&first).expect("lex formatted").tokens;
        assert_eq!(
            orig_tokens,
            fmt_tokens,
            "tokens changed for {}",
            path.display()
        );

        // Generated JavaScript equality.
        let orig_js = codegen::program(&compile(&source).expect("compile orig"));
        let fmt_js = codegen::program(&compile(&first).expect("compile formatted"));
        assert_eq!(orig_js, fmt_js, "JS output changed for {}", path.display());
    }
}

#[test]
fn fmt_handles_indentation_statements_short_blocks_and_empty_lines() {
    let messy = "\n\napp   Demo\n\n\n\ndata Ticket {\n\ttitle:   public Text\n    name: Text\n\tdone: Bool=false\n}\n\n\npurpose Contact {\n  reason \"Reach the person who asked\"\n\n\n  uses Ticket.name\n}\n\nscreen Open for Contact {\n\n  heading \"Tickets\"\n  form Ticket \"Add\"\n  list Ticket where not done {\n    text title\n    text name\n    button \"Done\" { done = true log(\"ok\") }\n    button \"Delete\" {   remove   }\n  }\n\n}\n";
    let expected = "app Demo

data Ticket {
  title: public Text
  name: Text
  done: Bool = false
}

purpose Contact {
  reason \"Reach the person who asked\"

  uses Ticket.name
}

screen Open for Contact {
  heading \"Tickets\"
  form Ticket \"Add\"
  list Ticket where not done {
    text title
    text name
    button \"Done\" {
      done = true
      log(\"ok\")
    }
    button \"Delete\" { remove }
  }
}
";
    let formatted = format::format(messy).expect("format");
    assert_eq!(formatted, expected);
    assert_eq!(format::format(&formatted).expect("second"), expected);
}

#[test]
fn fmt_keeps_why_comments_swedish_letters_windows_newlines_and_long_lines() {
    let input = "\u{feff}app   Day  \"Sammandrag\"\r\n\r\n\r\ndata Lag {\r\n  // why: håll namn öppet för spelschemat\r\n  namn \"Lagnamn\": public Text\r\n  ledare \"Lagledarens förnamn\": Text\r\n  antal: Int = 0\r\n  keep 90 days\r\n}\r\n\r\npurpose Kontakt {\r\n  reason \"Nå lagledaren under dagen på plats\"\r\n  uses Lag.ledare\r\n}\r\n\r\nscreen Översikt for Kontakt {\r\n  heading \"Alla lag med å, ä och ö\"\r\n  form Lag \"Lägg till\"\r\n  list Lag {\r\n    text \"{namn} ({antal})\" // why: visar både namn och antal\r\n    text ledare\r\n    if antal > 0 { warning \"Det här är en väldigt lång varningstext på svenska med å, ä och ö som överskrider gränsen för ett kort block på en enda rad.\" }\r\n    button \"Öka\" { antal = antal + 1 }\r\n  }\r\n}\r\n";

    let formatted = format::format(input).expect("format");
    assert!(!formatted.contains('\r'), "CRLF must normalize to LF");
    assert!(
        formatted.contains(
            "  // why: håll namn öppet för spelschemat\n  namn \"Lagnamn\": public Text\n"
        ),
        "standalone why comment lost place:\n{formatted}"
    );
    assert!(
        formatted.contains("    text \"{namn} ({antal})\" // why: visar både namn och antal\n"),
        "trailing why comment lost place:\n{formatted}"
    );
    assert!(
        formatted.contains("    if antal > 0 {\n      warning \"Det här är en väldigt lång varningstext på svenska med å, ä och ö som överskrider gränsen för ett kort block på en enda rad.\"\n    }\n"),
        "long one-line block should expand:\n{formatted}"
    );
    assert!(
        formatted.contains("    button \"Öka\" { antal = antal + 1 }\n"),
        "short block should stay on one line:\n{formatted}"
    );
    if let Err(diags) = compile(&formatted) {
        panic!("formatted Swedish app failed to compile: {diags:?}\n{formatted}");
    }
    assert_eq!(format::format(&formatted).expect("second"), formatted);
}

#[test]
fn fmt_handles_unseen_future_syntax_and_escapes_and_unary_minus() {
    let future = "app Future\n\ndata Item {\n  title: public Text\n  owner: Text\n  seen by owner, Board\n}\n\nworkflow Order {\n  step \"Draft\" -> \"Open\"\n  delta = -5 + (10 - -2)\n  escaped = \"line1\\n\\{kept} \\\"quoted\\\" \\\\\"\n}\n";
    let formatted = format::format(future).expect("format unseen syntax");
    assert_eq!(formatted, future);
    assert_eq!(
        lexer::lex(future).unwrap().tokens,
        lexer::lex(&formatted).unwrap().tokens
    );

    // Unbalanced braces return E120.
    let err = format::format("app Broken\ndata X {\n  a: Int\n").expect_err("unclosed brace");
    assert_eq!(err.code, "E120");
}

#[test]
fn fmt_cli_check_safe_replace_and_refuses_invalid_file() {
    let dir = temp_dir("fmt-cli");
    let file = dir.join("app.skim");
    let messy = "app   Demo\ndata P {\n  x:   public Text\n}\nscreen S {\n  form P\n  list P {\n    text x\n  }\n}\n";
    fs::write(&file, messy).expect("write messy");

    // --check fails and does NOT change the file.
    let check_before = Command::new(bin())
        .args(["fmt", "--check"])
        .arg(&file)
        .output()
        .expect("run fmt --check");
    assert!(!check_before.status.success());
    assert_eq!(fs::read_to_string(&file).unwrap(), messy);

    // fmt formats the file safely and leaves no temporary files behind.
    let fmt_run = Command::new(bin())
        .arg("fmt")
        .arg(&file)
        .output()
        .expect("run fmt");
    assert!(
        fmt_run.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&fmt_run.stderr)
    );
    let entries: Vec<_> = fs::read_dir(&dir).unwrap().collect();
    assert_eq!(entries.len(), 1, "temp file was left behind");

    // --check now passes (both flag orders).
    let check_after = Command::new(bin())
        .args(["fmt", "--check"])
        .arg(&file)
        .output()
        .expect("run fmt --check after");
    assert!(check_after.status.success());
    let check_after_rev = Command::new(bin())
        .arg("fmt")
        .arg(&file)
        .arg("--check")
        .output()
        .expect("run fmt <file> --check");
    assert!(check_after_rev.status.success());

    // A file that does not compile is NOT changed.
    let broken_file = dir.join("broken.skim");
    let broken = "app   Broken\ndata P {\n  secret:   Text\n}\nscreen S {\n  form P\n  list P {\n    text secret\n  }\n}\n";
    fs::write(&broken_file, broken).expect("write broken");
    let fmt_broken = Command::new(bin())
        .arg("fmt")
        .arg(&broken_file)
        .output()
        .expect("run fmt broken");
    assert!(!fmt_broken.status.success());
    assert_eq!(fs::read_to_string(&broken_file).unwrap(), broken);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn new_creates_valid_formatted_app_and_never_overwrites() {
    let dir = temp_dir("new-cli");
    let file = dir.join("starter.skim");

    let created = Command::new(bin())
        .arg("new")
        .arg(&file)
        .output()
        .expect("run new");
    assert!(
        created.status.success(),
        "skimra new failed: {}",
        String::from_utf8_lossy(&created.stderr)
    );

    let content = fs::read_to_string(&file).expect("read starter");
    assert!(compile(&content).is_ok(), "starter app must compile");
    assert_eq!(
        format::format(&content).expect("format starter"),
        content,
        "starter app must already be formatted"
    );

    let check = Command::new(bin())
        .arg("check")
        .arg(&file)
        .output()
        .expect("run check");
    assert!(check.status.success());

    // Put custom content in the file and ensure `skimra new` refuses to overwrite it.
    let existing = dir.join("keep.skim");
    fs::write(&existing, "keep me").expect("write existing");
    let refused = Command::new(bin())
        .arg("new")
        .arg(&existing)
        .output()
        .expect("run new on existing");
    assert!(!refused.status.success());
    assert_eq!(fs::read_to_string(&existing).unwrap(), "keep me");

    let _ = fs::remove_dir_all(&dir);
}

// --- LSP helpers and tests ---

fn frame(json: &str) -> Vec<u8> {
    format!("Content-Length: {}\r\n\r\n{json}", json.len()).into_bytes()
}

fn parse_frames(mut bytes: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    while !bytes.is_empty() {
        let sep = bytes
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("valid LSP header separator");
        let header = std::str::from_utf8(&bytes[..sep]).expect("ascii header");
        let len: usize = header
            .lines()
            .find_map(|l| l.strip_prefix("Content-Length:"))
            .expect("Content-Length header")
            .trim()
            .parse()
            .expect("numeric Content-Length");
        let start = sep + 4;
        let end = start + len;
        let body = std::str::from_utf8(&bytes[start..end]).expect("utf8 json");
        out.push(body.to_string());
        bytes = &bytes[end..];
    }
    out
}

/// Reader that delivers at most `step` bytes per `read` call, simulating fragmented streams.
struct TrickleReader {
    data: Vec<u8>,
    pos: usize,
    step: usize,
}

impl Read for TrickleReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.pos >= self.data.len() {
            return Ok(0);
        }
        let n = buf.len().min(self.step).min(self.data.len() - self.pos);
        buf[..n].copy_from_slice(&self.data[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

#[test]
fn lsp_handles_split_broken_and_huge_inputs() {
    let mut stream = Vec::new();
    // 1. Broken header followed by valid initialize.
    stream.extend_from_slice(b"BrokenHeaderWithoutColon\r\n");
    // 2. Broken JSON body.
    stream.extend_from_slice(&frame("{not valid json"));
    // 3. Valid initialize (will be read 3 bytes at a time!).
    stream.extend_from_slice(&frame(
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#,
    ));
    // 4. Shutdown + exit.
    stream.extend_from_slice(&frame(
        r#"{"jsonrpc":"2.0","id":2,"method":"shutdown","params":null}"#,
    ));
    stream.extend_from_slice(&frame(r#"{"jsonrpc":"2.0","method":"exit","params":null}"#));

    let reader = BufReader::with_capacity(
        4,
        TrickleReader {
            data: stream,
            pos: 0,
            step: 3,
        },
    );
    let mut out = Vec::new();
    let clean = lsp::serve(reader, &mut out).expect("serve");
    assert!(clean);

    let messages = parse_frames(&out);
    assert!(messages.iter().any(|m| m.contains("-32600")));
    assert!(messages.iter().any(|m| m.contains("-32700")));
    assert!(
        messages
            .iter()
            .any(|m| m.contains(r#""id":1"#) && m.contains("hoverProvider"))
    );
    assert!(
        messages
            .iter()
            .any(|m| m.contains(r#""id":2"#) && m.contains("null"))
    );

    // Huge Content-Length must be rejected cleanly without allocating.
    let huge = b"Content-Length: 999999999999\r\n\r\n";
    let mut out_huge = Vec::new();
    let ok = lsp::serve(BufReader::new(&huge[..]), &mut out_huge).expect("serve huge");
    assert!(ok);
    let huge_msgs = parse_frames(&out_huge);
    assert_eq!(huge_msgs.len(), 1);
    assert!(huge_msgs[0].contains("-32600"));
}

#[test]
fn lsp_utf16_positions_with_swedish_and_astral_chars() {
    // Line with Swedish letters (1 UTF-16 unit each) and an emoji (2 UTF-16 units).
    let src = "app T\ndata P {\n  x: public Text\n}\nscreen S {\n  heading \"Åäö 😀\"\n  form P\n  list P {\n    text x\n  }\n}\n";
    // Line 5 (0-based): `  heading "Åäö 😀"`
    // UTF-16 offset of `😀` is 2 + 7 + 1 + 1 + 3 + 1 = 15, width 2 -> end 17, closing `"` at 17.
    let (line, col) = lsp::utf16_to_char_pos(src, 5, 17);
    assert_eq!(line, 6);
    // Chars before closing `"`: `  heading "Åäö 😀` = 16 chars -> 1-based col 17.
    assert_eq!(col, 17);

    let diags = compile(src).expect_err("emoji triggers S040");
    let emoji_diag = diags.iter().find(|d| d.code == "S040").expect("S040");
    let (sl, sc, el, ec) = lsp::span_to_range(src, emoji_diag.span);
    assert_eq!(sl, 5);
    assert_eq!(el, 5);
    // Opening quote is at UTF-16 column 10; string `"Åäö 😀"` has 7 chars / 8 UTF-16 units -> ends at 18.
    assert_eq!(sc, 10);
    assert_eq!(ec, 18);
}

#[test]
fn lsp_subprocess_diagnostics_hover_definition_and_formatting() {
    let mut child = Command::new(bin())
        .arg("lsp")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn skimra lsp");

    let mut stdin = child.stdin.take().expect("stdin");

    let doc = "app Demo\n\ndata Ticket {\n  title: public Text\n  name: Text\n  diagnosis: Text\n  done: Bool = false\n}\n\npurpose Contact {\n  reason \"Call the person who opened the ticket\"\n  uses Ticket.name\n}\n\nfn label(t: Text) -> Text {\n  return t\n}\n\nscreen Open for Contact {\n  heading \"Åäö\"\n  form Ticket \"Add\"\n  list Ticket where not done {\n    text label(title)\n    text name\n    button \"Done\" { done = true }\n  }\n  open Done \"See done\"\n}\n\nscreen Done {\n  heading \"Done\"\n  list Ticket where done {\n    text title\n    button \"Remove\" {   remove   }\n  }\n}\n";
    let doc_json = skimra::diag::quote(doc);
    let uri = "file:///demo.skim";

    let requests = [
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"capabilities":{}}}"#
            .to_string(),
        r#"{"jsonrpc":"2.0","method":"initialized","params":{}}"#.to_string(),
        format!(
            r#"{{"jsonrpc":"2.0","method":"textDocument/didOpen","params":{{"textDocument":{{"uri":"{uri}","languageId":"skimra","version":1,"text":{doc_json}}}}}}}"#
        ),
        // Hover on `name` in `text name` (line 23, col 9 -> 0-based line 23, char 9).
        format!(
            r#"{{"jsonrpc":"2.0","id":2,"method":"textDocument/hover","params":{{"textDocument":{{"uri":"{uri}"}},"position":{{"line":23,"character":9}}}}}}"#
        ),
        // Hover on `title` in `data Ticket` (line 3, col 3).
        format!(
            r#"{{"jsonrpc":"2.0","id":3,"method":"textDocument/hover","params":{{"textDocument":{{"uri":"{uri}"}},"position":{{"line":3,"character":3}}}}}}"#
        ),
        // Hover on `diagnosis` in `data Ticket` (line 5, col 3).
        format!(
            r#"{{"jsonrpc":"2.0","id":4,"method":"textDocument/hover","params":{{"textDocument":{{"uri":"{uri}"}},"position":{{"line":5,"character":3}}}}}}"#
        ),
        // Go to definition: `Ticket` in `list Ticket` (line 21, col 8).
        format!(
            r#"{{"jsonrpc":"2.0","id":5,"method":"textDocument/definition","params":{{"textDocument":{{"uri":"{uri}"}},"position":{{"line":21,"character":8}}}}}}"#
        ),
        // Go to definition: `Contact` in `screen Open for Contact` (line 18, col 17).
        format!(
            r#"{{"jsonrpc":"2.0","id":6,"method":"textDocument/definition","params":{{"textDocument":{{"uri":"{uri}"}},"position":{{"line":18,"character":17}}}}}}"#
        ),
        // Go to definition: `label` in `text label(title)` (line 22, col 10).
        format!(
            r#"{{"jsonrpc":"2.0","id":7,"method":"textDocument/definition","params":{{"textDocument":{{"uri":"{uri}"}},"position":{{"line":22,"character":10}}}}}}"#
        ),
        // Go to definition: `Done` in `open Done "See done"` (line 26, col 8).
        format!(
            r#"{{"jsonrpc":"2.0","id":8,"method":"textDocument/definition","params":{{"textDocument":{{"uri":"{uri}"}},"position":{{"line":26,"character":8}}}}}}"#
        ),
        // Formatting (line 33 has extra spaces inside `{   remove   }`).
        format!(
            r#"{{"jsonrpc":"2.0","id":9,"method":"textDocument/formatting","params":{{"textDocument":{{"uri":"{uri}"}},"options":{{"tabSize":2,"insertSpaces":true}}}}}}"#
        ),
        // Shutdown + exit.
        r#"{"jsonrpc":"2.0","id":10,"method":"shutdown","params":null}"#.to_string(),
        r#"{"jsonrpc":"2.0","method":"exit","params":null}"#.to_string(),
    ];

    for req in &requests {
        stdin.write_all(&frame(req)).expect("write frame");
    }
    drop(stdin);

    let output = child.wait_with_output().expect("wait lsp");
    assert!(
        output.status.success(),
        "lsp exited with failure; stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );

    let messages = parse_frames(&output.stdout);
    let find_id = |id: u32| -> &str {
        let needle = format!(r#""id":{id},"#);
        messages
            .iter()
            .find(|m| m.contains(&needle))
            .unwrap_or_else(|| panic!("missing response for id {id}; got {messages:?}"))
    };

    // Diagnostics published for `diagnosis` unused/unpurposed (`P006` / `S011`).
    let diag_msg = messages
        .iter()
        .find(|m| m.contains("publishDiagnostics"))
        .expect("diagnostics notification");
    assert!(
        diag_msg.contains("S011") || diag_msg.contains("P006"),
        "{diag_msg}"
    );

    // Hover on `name`: Protected + Contact.
    let h2 = find_id(2);
    assert!(
        h2.contains("Protected") && h2.contains("Contact"),
        "hover name: {h2}"
    );

    // Hover on `title`: Open (public).
    let h3 = find_id(3);
    assert!(h3.contains("Open (public)"), "hover title: {h3}");

    // Hover on `diagnosis`: Protected (sensitive) + not used by any purpose.
    let h4 = find_id(4);
    assert!(
        h4.contains("Protected (sensitive)") && h4.contains("not used by any purpose"),
        "hover diagnosis: {h4}"
    );

    // Go to definition: data Ticket -> line 2 (0-based).
    let d5 = find_id(5);
    assert!(d5.contains(r#""line":2"#), "def Ticket: {d5}");

    // Go to definition: purpose Contact -> line 9 (0-based).
    let d6 = find_id(6);
    assert!(d6.contains(r#""line":9"#), "def Contact: {d6}");

    // Go to definition: fn label -> line 14 (0-based).
    let d7 = find_id(7);
    assert!(d7.contains(r#""line":14"#), "def label: {d7}");

    // Go to definition: screen Done -> line 29 (0-based).
    let d8 = find_id(8);
    assert!(d8.contains(r#""line":29"#), "def Done: {d8}");

    // Formatting fixes `{   remove   }` -> `{ remove }`.
    let f9 = find_id(9);
    assert!(f9.contains("{ remove }"), "formatting: {f9}");
}

#[test]
fn fmt_never_loses_a_comment() {
    let source = "app A\n\ndata Note {\n  day: public Date // why: first\n  check day >= // why: middle\n    today \"Too early.\"\n}\n\nscreen Open { // why: opening\n  form Note \"Add\"\n  list Note where day == today\n    // why: in the filter\n    and day > 2026-01-01 empty \"None.\" { text \"{day}\" } // why: last\n}\n";
    let formatted = skimra::format::format(source).unwrap();
    for word in ["first", "middle", "opening", "in the filter", "last"] {
        let comment = format!("// why: {word}\n");
        assert_eq!(
            formatted.matches(&comment).count(),
            1,
            "{word}\n{formatted}"
        );
    }
    assert_eq!(skimra::format::format(&formatted).unwrap(), formatted);
}
