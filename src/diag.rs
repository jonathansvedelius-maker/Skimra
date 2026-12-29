use std::fmt::Write;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Span {
    pub line: usize,
    pub col: usize,
    pub len: usize,
}

#[derive(Debug, Clone)]
pub struct Diag {
    pub code: &'static str,
    pub span: Span,
    pub message: String,
    pub hint: String,
}

impl Diag {
    pub fn new(
        code: &'static str,
        span: Span,
        message: impl Into<String>,
        hint: impl Into<String>,
    ) -> Self {
        Diag {
            code,
            span,
            message: message.into(),
            hint: hint.into(),
        }
    }

    pub fn render(&self, file: &str, source: &str) -> String {
        let line = source.lines().nth(self.span.line - 1).unwrap_or("");
        let line = line.replace(|c| c == '\r' || crate::lexer::hidden(c), "?");
        let number = self.span.line.to_string();
        let pad = " ".repeat(number.len());
        let indent: String = line
            .chars()
            .take(self.span.col - 1)
            .map(|c| if c == '\t' { '\t' } else { ' ' })
            .collect();
        format!(
            "{}: {}\n{pad}--> {file}:{}:{}\n{pad} |\n{number} | {line}\n{pad} | {indent}{}\n{pad} = {}\n",
            self.code,
            self.message,
            self.span.line,
            self.span.col,
            "^".repeat(self.span.len.max(1)),
            self.hint
        )
    }

    pub fn json(&self, source: &str) -> String {
        let line = source.lines().nth(self.span.line - 1).unwrap_or("");
        format!(
            "{{\"code\":{},\"line\":{},\"col\":{},\"len\":{},\"message\":{},\"hint\":{},\"source\":{}}}",
            quote(self.code),
            self.span.line,
            self.span.col,
            self.span.len.max(1),
            quote(&self.message),
            quote(&self.hint),
            quote(line)
        )
    }
}

pub fn json_list(diags: &[Diag], source: &str) -> String {
    let items: Vec<_> = diags.iter().map(|d| d.json(source)).collect();
    format!("[{}]", items.join(","))
}

/// Quotes text so that it is valid both as JSON and as JavaScript.
pub fn quote(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            c if (c as u32) < 0x20 || c == '\u{2028}' || c == '\u{2029}' => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}
