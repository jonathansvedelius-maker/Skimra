//! Formats Skimra files from tokens and comments so unseen syntax keeps working.
use std::collections::BTreeMap;

use crate::diag::{Diag, Span};
use crate::lexer::{self, Part, Tok, Token, format_decimal};

/// Maximum line length (in characters, including indentation) for a single-line block.
const MAX_INLINE: usize = 120;

const TOP_LEVEL: &[&str] = &[
    "app", "language", "theme", "roles", "space", "front", "terms", "receiver", "purpose", "data",
    "fn", "screen", "api",
];

const ALWAYS_MULTILINE: &[&str] = &[
    "data", "receiver", "purpose", "fn", "screen", "api", "terms", "front", "list",
];

/// Keywords that expect an expression or clause right after them (so `(` needs a space).
const SPACE_BEFORE_PAREN: &[&str] = &[
    "if", "else", "and", "or", "not", "has", "return", "where", "check", "text", "heading",
    "warning", "phone", "email", "map", "image", "file", "open", "button", "shown",
];

/// Keywords that expect a value or name right after them, so the next token does not start a new statement.
const EXPECTS_NEXT: &[&str] = &[
    "if", "else", "and", "or", "not", "has", "return", "where", "check", "unique", "shown", "text",
    "heading", "warning", "phone", "email", "map", "open", "print", "form", "button", "list",
    "change", "add", "let", "as", "by", "for", "who", "asks", "uses", "to", "empty", "keep",
    "public", "personal", "optional", "data", "fn", "screen", "api", "purpose", "app", "language",
    "roles", "space", "history", "places", "invites", "send", "receiver", "image", "file",
];

/// Words that continue an ongoing statement or expression rather than starting a new one.
const CONTINUATION_WORDS: &[&str] = &[
    "and", "or", "has", "else", "where", "by", "down", "empty", "as", "for", "who", "asks", "uses",
    "keep", "days", "until", "removed", "public", "personal", "optional", "invites",
];

/// Words that start a statement or element inside a block.
const INNER_STARTERS: &[&str] = &[
    "let", "if", "return", "remove", "change", "add", "send", "heading", "text", "warning",
    "phone", "email", "map", "open", "print", "list", "form", "button", "shown", "check", "unique",
    "create", "question", "history", "places", "image", "file",
];

const PURPOSE_STARTERS: &[&str] = &["reason", "basis", "uses", "who", "open", "to"];

#[derive(Clone, Copy, PartialEq)]
enum BlockKind {
    Normal,
    Theme,
    Add,
    Purpose,
    Terms,
    Steps,
    AlwaysMulti,
}

enum Entry {
    Comment { line: usize, text: String },
    Stmt(Stmt),
}

struct Stmt {
    start_line: usize,
    end_line: usize,
    parts: Vec<Piece>,
    trailing_comment: Option<String>,
}

enum Piece {
    Tok(Token),
    Block(Block),
}

struct Block {
    open_line: usize,
    close_line: usize,
    kind: BlockKind,
    open_comment: Option<String>,
    items: Vec<Entry>,
}

pub fn format(source: &str) -> Result<String, Diag> {
    let out = arrange(source)?;
    // Where a statement ends is a guess for words this file has never seen. So nothing but the space
    // between things may differ, or the file is left alone.
    if content(source)? != content(&out)? {
        return Err(Diag::new(
            "E121",
            Span::default(),
            "This file cannot be formatted without changing what it says.",
            "Nothing was changed. Put each statement and comment on a line of its own.",
        ));
    }
    Ok(out)
}

/// The words of a program and its comments, without where they are.
fn content(source: &str) -> Result<(Vec<Tok>, Vec<String>), Diag> {
    let lexed = lexer::lex(source)?;
    let tokens = lexed.tokens.into_iter().map(|t| t.tok).collect();
    let mut comments: Vec<_> = lexed.comments.into_iter().map(|(_, text)| text).collect();
    comments.sort_unstable();
    Ok((tokens, comments))
}

fn arrange(source: &str) -> Result<String, Diag> {
    let lexed = lexer::lex(source)?;
    let tokens: Vec<Token> = lexed
        .tokens
        .into_iter()
        .filter(|t| t.tok != Tok::End)
        .collect();
    if tokens.is_empty() && lexed.comments.is_empty() {
        return Ok(String::new());
    }

    let mut token_lines = std::collections::HashSet::new();
    for tok in &tokens {
        token_lines.insert(tok.span.line);
    }

    let mut standalone = BTreeMap::new();
    let mut trailing = BTreeMap::new();
    for (span, text) in lexed.comments {
        if token_lines.contains(&span.line) {
            trailing.insert(span.line, text);
        } else {
            standalone.insert(span.line, text);
        }
    }

    let mut builder = Builder {
        tokens: &tokens,
        pos: 0,
        standalone,
        trailing,
    };
    let items = builder.parse_items(None, 0, BlockKind::Normal)?;
    if builder.pos < builder.tokens.len() {
        let span = builder.tokens[builder.pos].span;
        return Err(Diag::new(
            "E120",
            span,
            "There is a closing } without a matching {.",
            "Remove the extra } or add the missing {.",
        ));
    }

    let mut out = String::new();
    emit_entries(&items, 0, true, &mut out);
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
    Ok(out)
}

struct Builder<'a> {
    tokens: &'a [Token],
    pos: usize,
    standalone: BTreeMap<usize, String>,
    trailing: BTreeMap<usize, String>,
}

impl<'a> Builder<'a> {
    fn take_comments_before(&mut self, before_line: usize, out: &mut Vec<Entry>) {
        let lines: Vec<usize> = self
            .standalone
            .range(..before_line)
            .map(|(line, _)| *line)
            .collect();
        for line in lines {
            if let Some(text) = self.standalone.remove(&line) {
                out.push(Entry::Comment { line, text });
            }
        }
    }

    fn take_remaining_comments(&mut self, out: &mut Vec<Entry>) {
        let rest = std::mem::take(&mut self.standalone);
        for (line, text) in rest {
            out.push(Entry::Comment { line, text });
        }
    }

    fn parse_items(
        &mut self,
        open_span: Option<Span>,
        depth: usize,
        parent_kind: BlockKind,
    ) -> Result<Vec<Entry>, Diag> {
        let mut entries = Vec::new();
        while self.pos < self.tokens.len() {
            if matches!(self.tokens[self.pos].tok, Tok::Sym("}")) {
                if open_span.is_some() {
                    let close_line = self.tokens[self.pos].span.line;
                    self.take_comments_before(close_line, &mut entries);
                    return Ok(entries);
                }
                return Err(Diag::new(
                    "E120",
                    self.tokens[self.pos].span,
                    "There is a closing } without a matching {.",
                    "Remove the extra } or add the missing {.",
                ));
            }
            let next_line = self.tokens[self.pos].span.line;
            self.take_comments_before(next_line, &mut entries);
            let stmt = self.parse_stmt(depth, parent_kind)?;
            // A comment in the middle of a statement that becomes one line goes before it.
            let inside: Vec<usize> = self
                .trailing
                .range(stmt.start_line..stmt.end_line)
                .map(|(line, _)| *line)
                .collect();
            for line in inside {
                if let Some(text) = self.trailing.remove(&line) {
                    entries.push(Entry::Comment { line, text });
                }
            }
            entries.push(Entry::Stmt(stmt));
        }
        if let Some(span) = open_span {
            return Err(Diag::new(
                "E120",
                span,
                "This { is never closed.",
                "Add a matching }.",
            ));
        }
        self.take_remaining_comments(&mut entries);
        Ok(entries)
    }

    fn parse_stmt(&mut self, depth: usize, parent_kind: BlockKind) -> Result<Stmt, Diag> {
        let start_line = self.tokens[self.pos].span.line;
        let mut end_line = start_line;
        let mut parts: Vec<Piece> = Vec::new();
        let mut paren_depth: usize = 0;

        while self.pos < self.tokens.len() {
            let tok = &self.tokens[self.pos];
            if matches!(tok.tok, Tok::Sym("}")) {
                break;
            }
            if !parts.is_empty()
                && paren_depth == 0
                && self.is_stmt_boundary(&parts, end_line, depth, parent_kind)
            {
                break;
            }

            if matches!(tok.tok, Tok::Sym("{")) {
                let open = tok.span;
                let block_kind = classify_block(&parts, depth);
                self.pos += 1;
                let items = self.parse_items(Some(open), depth + 1, block_kind)?;
                let close = self.tokens[self.pos].span;
                self.pos += 1;
                // Only attach the line's trailing comment to `{` when the block spans multiple lines.
                let open_comment = if open.line != close.line {
                    self.trailing.remove(&open.line)
                } else {
                    None
                };
                end_line = close.line;
                parts.push(Piece::Block(Block {
                    open_line: open.line,
                    close_line: close.line,
                    kind: block_kind,
                    open_comment,
                    items,
                }));
                continue;
            }

            if matches!(tok.tok, Tok::Sym("(")) {
                paren_depth += 1;
            } else if matches!(tok.tok, Tok::Sym(")")) {
                paren_depth = paren_depth.saturating_sub(1);
            }
            end_line = tok.span.line;
            parts.push(Piece::Tok(tok.clone()));
            self.pos += 1;
        }

        // Attach a trailing comment on the closing line of the statement if it wasn't consumed by `{`.
        let trailing_comment = self.trailing.remove(&end_line);
        Ok(Stmt {
            start_line,
            end_line,
            parts,
            trailing_comment,
        })
    }

    fn is_stmt_boundary(
        &self,
        parts: &[Piece],
        prev_line: usize,
        depth: usize,
        parent_kind: BlockKind,
    ) -> bool {
        let curr = &self.tokens[self.pos];
        let same_line = curr.span.line == prev_line;

        // A comment between two lines always splits them into separate entries.
        if !same_line
            && self
                .standalone
                .range((prev_line + 1)..curr.span.line)
                .next()
                .is_some()
        {
            return true;
        }

        // Right after a `{ ... }` block: only `else` continues the same statement.
        if matches!(parts.last(), Some(Piece::Block(_))) {
            return !matches!(&curr.tok, Tok::Ident(w) if w == "else");
        }

        // Opening `{` always belongs to the preceding header, even on the next line.
        if matches!(curr.tok, Tok::Sym("{")) {
            return false;
        }

        // Inside `theme { ... }`, keep tokens on the same line together.
        if parent_kind == BlockKind::Theme {
            return !same_line;
        }

        let prev_tok = match parts.last() {
            Some(Piece::Tok(t)) => &t.tok,
            _ => return false,
        };

        let next = self.tokens.get(self.pos + 1).map(|t| &t.tok);
        // The steps of a field belong to it, also on a line of their own.
        if matches!(&curr.tok, Tok::Ident(w) if w == "steps") && matches!(next, Some(Tok::Sym("{")))
        {
            return false;
        }

        if !same_line {
            return !continues_across_newline(prev_tok, &curr.tok);
        }

        // Never split right after an operator or connector symbol.
        if matches!(
            prev_tok,
            Tok::Sym(
                "=" | "=="
                    | "!="
                    | "<"
                    | "<="
                    | ">"
                    | ">="
                    | "+"
                    | "-"
                    | "*"
                    | "/"
                    | ":"
                    | ","
                    | "."
                    | "->"
                    | "("
            )
        ) {
            return false;
        }

        // Never split right before an operator, punctuation, or closing delimiter.
        if matches!(curr.tok, Tok::Sym(_)) {
            return false;
        }

        // `receipt may change phone`: a line of its own, where change is not a statement.
        let is = |tok: &Tok, word: &str| matches!(tok, Tok::Ident(w) if w == word);
        if is(prev_tok, "may") {
            return false;
        }
        if is(&curr.tok, "receipt")
            && self
                .tokens
                .get(self.pos + 1)
                .is_some_and(|t| is(&t.tok, "may"))
        {
            return true;
        }

        // Same line: check whether `curr` starts a new statement.
        let first_word = first_ident(parts);
        let next2 = self.tokens.get(self.pos + 2).map(|t| &t.tok);

        // Field declaration: `name: Type` or `name "Label": Type`
        if matches!(curr.tok, Tok::Ident(_)) {
            if matches!(next, Some(Tok::Sym(":"))) {
                return true;
            }
            if matches!(next, Some(Tok::Text(_))) && matches!(next2, Some(Tok::Sym(":"))) {
                return true;
            }
            // Assignment: `name = expr` (not `let x = ...` and not `field: public Type = default`).
            if matches!(next, Some(Tok::Sym("=")))
                && !matches!(
                    prev_tok,
                    Tok::Ident(w) if matches!(w.as_str(), "let" | "public" | "personal" | "optional")
                )
            {
                return true;
            }
        }

        // Inside `add Data { a = 1 b = 2 }`, only assignments split (handled above).
        if parent_kind == BlockKind::Add {
            return false;
        }

        // Inside `terms`, adjacent string literals are separate paragraphs.
        if parent_kind == BlockKind::Terms && matches!(curr.tok, Tok::Text(_)) {
            return true;
        }

        // Inside `steps`, each value that can change starts a line.
        if parent_kind == BlockKind::Steps
            && matches!(prev_tok, Tok::Text(_))
            && matches!(curr.tok, Tok::Text(_))
        {
            return true;
        }

        // Top-level declaration keywords split when written on one line.
        if depth == 0
            && let Tok::Ident(word) = &curr.tok
            && TOP_LEVEL.contains(&word.as_str())
            && !matches!(prev_tok, Tok::Ident(p) if matches!(p.as_str(), "app" | "roles" | "space" | "as" | "who"))
        {
            return true;
        }

        // Inside a block: check statement/element/clause starters and bare function calls.
        if depth > 0 {
            if let Tok::Ident(p) = prev_tok
                && expects_next(p, parts.len())
            {
                return false;
            }
            if let Tok::Ident(word) = &curr.tok {
                if CONTINUATION_WORDS.contains(&word.as_str()) {
                    // `who` and `uses` can start clauses inside `purpose`, nowhere else.
                    if parent_kind == BlockKind::Purpose
                        && PURPOSE_STARTERS.contains(&word.as_str())
                    {
                        return true;
                    }
                    return false;
                }
                if parent_kind == BlockKind::Purpose && PURPOSE_STARTERS.contains(&word.as_str()) {
                    return true;
                }
                if INNER_STARTERS.contains(&word.as_str()) {
                    return true;
                }
                // Bare function call statement like `done = true log("ok")` or `f(1) g(2)`.
                if matches!(next, Some(Tok::Sym("(")))
                    && !matches!(
                        first_word,
                        Some("check" | "unique" | "shown" | "if" | "list")
                    )
                {
                    return true;
                }
            }
        }

        false
    }
}

fn first_ident(parts: &[Piece]) -> Option<&str> {
    match parts.first() {
        Some(Piece::Tok(Token {
            tok: Tok::Ident(w), ..
        })) => Some(w.as_str()),
        _ => None,
    }
}

/// The word that says what a block is. In an api a name comes before it: `trips: list Trip`.
fn what(parts: &[Piece]) -> Option<&str> {
    let named = matches!(parts.get(1), Some(Piece::Tok(t)) if t.tok == Tok::Sym(":"));
    first_ident(if named { &parts[2..] } else { parts })
}

fn classify_block(parts: &[Piece], depth: usize) -> BlockKind {
    if let Some(Piece::Tok(last)) = parts.last()
        && depth > 0
        && last.tok == Tok::Ident("steps".into())
    {
        return BlockKind::Steps;
    }
    match what(parts) {
        Some("theme") => BlockKind::Theme,
        Some("add" | "send") => BlockKind::Add,
        Some("purpose") => BlockKind::Purpose,
        Some("terms") => BlockKind::Terms,
        Some(w) if ALWAYS_MULTILINE.contains(&w) => BlockKind::AlwaysMulti,
        _ if depth == 0 && parts.iter().any(|p| matches!(p, Piece::Block(_))) => {
            BlockKind::AlwaysMulti
        }
        _ => BlockKind::Normal,
    }
}

/// Keywords that expect an argument/clause right after them.
/// Non-reserved statement starters (`text`, `phone`, `email`, ...) only expect an argument when they begin the statement.
fn expects_next(word: &str, parts_so_far: usize) -> bool {
    if matches!(
        word,
        "if" | "let"
            | "return"
            | "and"
            | "or"
            | "not"
            | "has"
            | "else"
            | "where"
            | "as"
            | "by"
            | "for"
            | "who"
            | "asks"
            | "uses"
            | "to"
            | "empty"
            | "keep"
            | "public"
            | "personal"
            | "optional"
    ) {
        return true;
    }
    parts_so_far == 1 && EXPECTS_NEXT.contains(&word)
}

fn continues_across_newline(prev: &Tok, curr: &Tok) -> bool {
    if matches!(
        prev,
        Tok::Sym(
            "+" | "-"
                | "*"
                | "/"
                | "=="
                | "!="
                | "<"
                | "<="
                | ">"
                | ">="
                | "="
                | ":"
                | ","
                | "."
                | "->"
        )
    ) {
        return true;
    }
    if matches!(prev, Tok::Ident(w) if matches!(w.as_str(), "and" | "or" | "not" | "has" | "else"))
    {
        return true;
    }
    matches!(
        curr,
        Tok::Sym("+" | "*" | "/" | "==" | "!=" | "<" | "<=" | ">" | ">=" | "->" | "." | ",")
    ) || matches!(curr, Tok::Ident(w) if matches!(w.as_str(), "and" | "or" | "has" | "else"))
}

fn emit_entries(entries: &[Entry], indent: usize, top_level: bool, out: &mut String) {
    let mut prev_end: Option<usize> = None;
    let mut prev_was_comment = false;
    let mut prev_first_word: Option<&str> = None;

    for entry in entries {
        let (start_line, end_line, is_comment, first_word) = match entry {
            Entry::Comment { line, .. } => (*line, *line, true, None),
            Entry::Stmt(s) => (s.start_line, s.end_line, false, first_ident(&s.parts)),
        };

        if let Some(prev) = prev_end {
            let had_blank = start_line > prev + 1;
            let need_blank = if top_level {
                if prev_was_comment {
                    had_blank
                } else {
                    !(prev_first_word == Some("space") && first_word == Some("front"))
                }
            } else {
                had_blank
            };
            if need_blank {
                out.push('\n');
            }
        }

        match entry {
            Entry::Comment { text, .. } => {
                push_indent(out, indent);
                emit_comment(text, out);
                out.push('\n');
            }
            Entry::Stmt(stmt) => {
                emit_stmt(stmt, indent, out);
                out.push('\n');
            }
        }

        prev_end = Some(end_line);
        prev_was_comment = is_comment;
        prev_first_word = first_word;
    }
}

fn emit_stmt(stmt: &Stmt, indent: usize, out: &mut String) {
    if let Some(inline) = try_inline_stmt(stmt, indent) {
        push_indent(out, indent);
        out.push_str(&inline);
        if let Some(comment) = &stmt.trailing_comment {
            out.push(' ');
            emit_comment(comment, out);
        }
        return;
    }

    push_indent(out, indent);
    let mut prev_tok: Option<Tok> = None;
    let mut prev_prev_tok: Option<Tok> = None;

    for (idx, piece) in stmt.parts.iter().enumerate() {
        let is_last = idx + 1 == stmt.parts.len();
        match piece {
            Piece::Tok(token) => {
                if let Some(prev) = &prev_tok
                    && need_space(prev, prev_prev_tok.as_ref(), &token.tok)
                {
                    out.push(' ');
                }
                emit_tok(&token.tok, out);
                prev_prev_tok = prev_tok;
                prev_tok = Some(token.tok.clone());
            }
            Piece::Block(block) => {
                if prev_tok.is_some() {
                    out.push(' ');
                }
                out.push('{');
                if let Some(comment) = &block.open_comment {
                    out.push(' ');
                    emit_comment(comment, out);
                }
                out.push('\n');
                emit_entries(&block.items, indent + 1, false, out);
                push_indent(out, indent);
                out.push('}');
                prev_prev_tok = prev_tok;
                prev_tok = Some(Tok::Sym("}"));
            }
        }
        if is_last && let Some(comment) = &stmt.trailing_comment {
            out.push(' ');
            emit_comment(comment, out);
        }
    }
}

fn try_inline_stmt(stmt: &Stmt, indent: usize) -> Option<String> {
    let mut buf = String::new();
    let mut prev_tok: Option<Tok> = None;
    let mut prev_prev_tok: Option<Tok> = None;
    let mut has_block = false;

    for piece in &stmt.parts {
        match piece {
            Piece::Tok(token) => {
                if let Some(prev) = &prev_tok
                    && need_space(prev, prev_prev_tok.as_ref(), &token.tok)
                {
                    buf.push(' ');
                }
                emit_tok(&token.tok, &mut buf);
                prev_prev_tok = prev_tok;
                prev_tok = Some(token.tok.clone());
            }
            Piece::Block(block) => {
                has_block = true;
                let inline = try_inline_block(block, indent)?;
                if prev_tok.is_some() {
                    buf.push(' ');
                }
                buf.push_str(&inline);
                prev_prev_tok = prev_tok;
                prev_tok = Some(Tok::Sym("}"));
            }
        }
    }

    if has_block {
        let extra = stmt
            .trailing_comment
            .as_ref()
            .map_or(0, |c| comment_len(c) + 1);
        if indent * 2 + buf.chars().count() + extra > MAX_INLINE {
            return None;
        }
    }
    Some(buf)
}

fn try_inline_block(block: &Block, indent: usize) -> Option<String> {
    if block.open_line != block.close_line || block.open_comment.is_some() {
        return None;
    }
    if matches!(
        block.kind,
        BlockKind::AlwaysMulti | BlockKind::Purpose | BlockKind::Terms | BlockKind::Steps
    ) {
        return None;
    }
    let allow_many = matches!(block.kind, BlockKind::Theme | BlockKind::Add);
    if !allow_many && block.items.len() > 1 {
        return None;
    }

    let mut inner = Vec::new();
    for entry in &block.items {
        let Entry::Stmt(stmt) = entry else {
            return None;
        };
        if stmt.trailing_comment.is_some() {
            return None;
        }
        inner.push(try_inline_stmt(stmt, indent)?);
    }

    if inner.is_empty() {
        Some("{}".into())
    } else {
        Some(format!("{{ {} }}", inner.join(" ")))
    }
}

fn push_indent(out: &mut String, indent: usize) {
    for _ in 0..indent {
        out.push_str("  ");
    }
}

fn emit_comment(text: &str, out: &mut String) {
    if text.is_empty() {
        out.push_str("//");
    } else {
        out.push_str("// ");
        out.push_str(text);
    }
}

fn comment_len(text: &str) -> usize {
    if text.is_empty() {
        2
    } else {
        3 + text.chars().count()
    }
}

fn emit_tok(tok: &Tok, out: &mut String) {
    match tok {
        Tok::Ident(s) | Tok::Date(s) | Tok::Time(s) => out.push_str(s),
        Tok::Int(n) => out.push_str(&n.to_string()),
        Tok::Decimal(v, s) => out.push_str(&format_decimal(*v, *s)),
        Tok::Sym(s) => out.push_str(s),
        Tok::Text(s) => {
            out.push('"');
            emit_escaped(s, out);
            out.push('"');
        }
        Tok::Template(parts) => {
            out.push('"');
            for part in parts {
                match part {
                    Part::Text(s) => emit_escaped(s, out),
                    Part::Code(tokens) => {
                        out.push('{');
                        emit_inline_tokens(tokens, out);
                        out.push('}');
                    }
                }
            }
            out.push('"');
        }
        Tok::End => {}
    }
}

fn emit_escaped(text: &str, out: &mut String) {
    for c in text.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '{' => out.push_str("\\{"),
            other => out.push(other),
        }
    }
}

fn emit_inline_tokens(tokens: &[Token], out: &mut String) {
    let mut prev: Option<&Tok> = None;
    let mut prev_prev: Option<&Tok> = None;
    for token in tokens {
        if token.tok == Tok::End {
            break;
        }
        if let Some(p) = prev
            && need_space(p, prev_prev, &token.tok)
        {
            out.push(' ');
        }
        emit_tok(&token.tok, out);
        prev_prev = prev;
        prev = Some(&token.tok);
    }
}

fn need_space(prev: &Tok, prev_prev: Option<&Tok>, curr: &Tok) -> bool {
    if matches!(curr, Tok::Sym("," | ":" | "." | ")")) {
        return false;
    }
    if matches!(prev, Tok::Sym("(" | ".")) {
        return false;
    }
    if matches!(prev, Tok::Sym("{")) && matches!(curr, Tok::Sym("}")) {
        return false;
    }
    if matches!(prev, Tok::Sym("-")) && is_unary_minus(prev_prev) {
        return false;
    }
    if matches!(curr, Tok::Sym("("))
        && let Tok::Ident(word) = prev
    {
        return SPACE_BEFORE_PAREN.contains(&word.as_str());
    }
    true
}

fn is_unary_minus(before: Option<&Tok>) -> bool {
    match before {
        None => true,
        Some(Tok::Sym(s)) => matches!(
            *s,
            "(" | ","
                | "="
                | "=="
                | "!="
                | "<"
                | "<="
                | ">"
                | ">="
                | "+"
                | "-"
                | "*"
                | "/"
                | "{"
                | ":"
                | "->"
        ),
        Some(Tok::Ident(w)) => SPACE_BEFORE_PAREN.contains(&w.as_str()) || w == "empty",
        _ => false,
    }
}
