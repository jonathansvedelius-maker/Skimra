use crate::diag::{Diag, Span};

#[derive(Debug, Clone, PartialEq)]
pub enum Tok {
    Ident(String),
    Text(String),
    Template(Vec<Part>),
    Date(String),
    Time(String),
    Int(i64),
    /// Scaled whole number and how many decimal places it has (1 to 6).
    Decimal(i64, u8),
    Sym(&'static str),
    End,
}

/// A piece of a text with values inside.
#[derive(Debug, Clone, PartialEq)]
pub enum Part {
    Text(String),
    Code(Vec<Token>),
}

#[derive(Debug, Clone)]
pub struct Token {
    pub tok: Tok,
    pub span: Span,
}

/// Where a token stands does not matter when code is compared.
impl PartialEq for Token {
    fn eq(&self, other: &Self) -> bool {
        self.tok == other.tok
    }
}

pub struct Lexed {
    pub tokens: Vec<Token>,
    pub comments: Vec<(Span, String)>,
}

/// The largest integer that JavaScript can represent exactly.
pub const MAX_INT: i64 = 9_007_199_254_740_991;
/// The most decimal places a Decimal may have.
pub const MAX_DECIMALS: u8 = 6;

/// Formats a scaled integer with its decimal point, for example (1250, 2) -> "12.50".
pub fn format_decimal(value: i64, scale: u8) -> String {
    let neg = value < 0;
    let factor = 10_i64.pow(u32::from(scale));
    let abs = value.unsigned_abs();
    let whole = abs / factor as u64;
    let frac = abs % factor as u64;
    let width = usize::from(scale);
    let sign = if neg { "-" } else { "" };
    format!("{sign}{whole}.{frac:0width$}")
}

const SYMBOLS: [&str; 20] = [
    "->", "==", "!=", "<=", ">=", "{", "}", "(", ")", ":", ",", ".", "=", "<", ">", "+", "-", "*",
    "/", "%",
];

pub fn lex(source: &str) -> Result<Lexed, Diag> {
    let chars: Vec<char> = source
        .strip_prefix('\u{feff}')
        .unwrap_or(source)
        .chars()
        .collect();
    // Some editors show a lone \r as a new line, which would end a comment there but not here.
    let odd =
        |at: &usize| hidden(chars[*at]) || (chars[*at] == '\r' && chars.get(at + 1) != Some(&'\n'));
    if let Some(at) = (0..chars.len()).find(odd) {
        let before = &chars[..at];
        let start = before.iter().rposition(|c| *c == '\n').map_or(0, |n| n + 1);
        return Err(Diag::new(
            "E007",
            Span {
                line: before.iter().filter(|c| **c == '\n').count() + 1,
                col: at - start + 1,
                len: 1,
            },
            format!(
                "There is a hidden character here: {}.",
                chars[at].escape_unicode()
            ),
            "Remove it. It can make the code look different from what it does.",
        ));
    }
    scan(&chars, 0, 1, 0)
}

/// Characters that a person reading the code cannot see, or that change the order of the others.
pub fn hidden(c: char) -> bool {
    (c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        || matches!(c, '\u{ad}' | '\u{61c}' | '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{2060}'..='\u{2064}' | '\u{e0000}'..='\u{e007f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
}

/// `start` is where the line begins, so that values inside a text keep their real position.
fn scan(chars: &[char], from: usize, first_line: usize, first: usize) -> Result<Lexed, Diag> {
    let (mut i, mut line, mut start) = (from, first_line, first);
    let mut tokens = Vec::new();
    let mut comments = Vec::new();
    while i < chars.len() {
        let c = chars[i];
        let begin = i;
        let span = |end: usize| Span {
            line,
            col: begin - start + 1,
            len: end - begin,
        };
        if c == '\n' {
            i += 1;
            line += 1;
            start = i;
        } else if c.is_whitespace() {
            i += 1;
        } else if c == '/' && chars.get(i + 1) == Some(&'/') {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            let text: String = chars[begin + 2..i].iter().collect();
            comments.push((span(i), text.trim().to_string()));
        } else if c == '"' {
            i += 1;
            let mut text = String::new();
            let mut parts = vec![];
            loop {
                match chars.get(i) {
                    Some('"') => break,
                    Some('\\') => {
                        i += 1;
                        match chars.get(i) {
                            Some('n') => text.push('\n'),
                            Some(e @ ('"' | '\\' | '{')) => text.push(*e),
                            _ => {
                                return Err(Diag::new(
                                    "E002",
                                    span(i),
                                    "Unknown character after \\ in the text.",
                                    "Use \\n, \\\", \\{ or \\\\.",
                                ));
                            }
                        }
                        i += 1;
                    }
                    None | Some('\n') => {
                        return Err(Diag::new(
                            "E001",
                            span(i),
                            "The text never ends.",
                            "Add a \" at the end of the text.",
                        ));
                    }
                    Some('{') => {
                        let open = i;
                        let close = closing(chars, open + 1);
                        let inner = close
                            .map(|n| scan(&chars[..n], open + 1, line, start))
                            .transpose()?
                            .filter(|l| l.tokens.len() > 1 && l.comments.is_empty());
                        let (Some(close), Some(inner)) = (close, inner) else {
                            return Err(Diag::new(
                                "E005",
                                Span {
                                    line,
                                    col: open - start + 1,
                                    len: 1,
                                },
                                "The value in the text cannot be read.",
                                "Write for example {title}. For a real brace, write \\{.",
                            ));
                        };
                        if !text.is_empty() {
                            parts.push(Part::Text(std::mem::take(&mut text)));
                        }
                        parts.push(Part::Code(inner.tokens));
                        i = close + 1;
                    }
                    Some(&other) => {
                        text.push(other);
                        i += 1;
                    }
                }
            }
            i += 1;
            tokens.push(Token {
                tok: if parts.is_empty() {
                    Tok::Text(text)
                } else {
                    if !text.is_empty() {
                        parts.push(Part::Text(text));
                    }
                    Tok::Template(parts)
                },
                span: span(i),
            });
        } else if c.is_ascii_digit() && matches(&chars[i..], "dddd-dd-dd") {
            i += 10;
            let text: String = chars[begin..i].iter().collect();
            if !real_day(&text) {
                return Err(Diag::new(
                    "E006",
                    span(i),
                    "There is no such day.",
                    "Write year-month-day, for example 2026-12-24.",
                ));
            }
            tokens.push(Token {
                tok: Tok::Date(text),
                span: span(i),
            });
        } else if c.is_ascii_digit() && matches(&chars[i..], "dd:dd") {
            i += 5;
            let text: String = chars[begin..i].iter().collect();
            if !(text[..2] < *"24" && text[3..] < *"60") {
                return Err(Diag::new(
                    "E008",
                    span(i),
                    "There is no such time.",
                    "Write hours and minutes, from 00:00 to 23:59.",
                ));
            }
            tokens.push(Token {
                tok: Tok::Time(text),
                span: span(i),
            });
        } else if c.is_ascii_digit() {
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            if chars.get(i) == Some(&'.') && chars.get(i + 1).is_some_and(char::is_ascii_digit) {
                let whole: String = chars[begin..i].iter().collect();
                i += 1;
                let frac_start = i;
                while i < chars.len() && chars[i].is_ascii_digit() {
                    i += 1;
                }
                let frac: String = chars[frac_start..i].iter().collect();
                if frac.len() > usize::from(MAX_DECIMALS) {
                    return Err(Diag::new(
                        "E201",
                        span(i),
                        format!("A decimal number can have at most {MAX_DECIMALS} decimals."),
                        "Use at most 6 decimals, for example 12.50.",
                    ));
                }
                let digits = format!("{whole}{frac}");
                match digits.parse::<i64>() {
                    Ok(n) if n <= MAX_INT => tokens.push(Token {
                        tok: Tok::Decimal(n, frac.len() as u8),
                        span: span(i),
                    }),
                    _ => {
                        return Err(Diag::new(
                            "E003",
                            span(i),
                            "The number is too large.",
                            format!(
                                "A Decimal({}) can be at most {}.",
                                frac.len(),
                                format_decimal(MAX_INT, frac.len() as u8)
                            ),
                        ));
                    }
                }
            } else {
                let digits: String = chars[begin..i].iter().collect();
                match digits.parse::<i64>() {
                    Ok(n) if n <= MAX_INT => tokens.push(Token {
                        tok: Tok::Int(n),
                        span: span(i),
                    }),
                    _ => {
                        return Err(Diag::new(
                            "E003",
                            span(i),
                            "The number is too large.",
                            format!("The largest allowed integer is {MAX_INT}."),
                        ));
                    }
                }
            }
        } else if c.is_alphabetic() {
            while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            tokens.push(Token {
                tok: Tok::Ident(chars[begin..i].iter().collect()),
                span: span(i),
            });
        } else {
            let found = SYMBOLS.iter().find(|s| {
                s.chars()
                    .enumerate()
                    .all(|(k, ch)| chars.get(i + k) == Some(&ch))
            });
            let Some(symbol) = found else {
                return Err(Diag::new(
                    "E004",
                    span(i + 1),
                    format!("Skimra has no character {c:?}."),
                    "Remove the character or put it inside quotes.",
                ));
            };
            i += symbol.len();
            tokens.push(Token {
                tok: Tok::Sym(symbol),
                span: span(i),
            });
        }
    }
    let end = Span {
        line,
        col: i - start + 1,
        len: 1,
    };
    tokens.push(Token {
        tok: Tok::End,
        span: end,
    });
    Ok(Lexed { tokens, comments })
}

/// The brace that ends a value inside a text. Texts inside the value are skipped.
fn closing(chars: &[char], from: usize) -> Option<usize> {
    let mut quoted = false;
    let mut i = from;
    loop {
        match chars.get(i)? {
            '\n' => return None,
            '\\' if quoted => i += 1,
            '"' => quoted = !quoted,
            '}' if !quoted => return Some(i),
            _ => {}
        }
        i += 1;
    }
}

/// Digits where the shape says d, without spaces and not followed by more digits.
fn matches(chars: &[char], shape: &str) -> bool {
    chars.len() >= shape.len()
        && !chars.get(shape.len()).is_some_and(char::is_ascii_digit)
        && chars.iter().zip(shape.chars()).all(|(c, s)| match s {
            'd' => c.is_ascii_digit(),
            _ => *c == s,
        })
}

fn real_day(text: &str) -> bool {
    let number = |from: usize, to: usize| text[from..to].parse::<u32>().unwrap_or(0);
    let (year, month, day) = (number(0, 4), number(5, 7), number(8, 10));
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        2 => 28 + u32::from(leap),
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    };
    year > 0 && (1..=days).contains(&day)
}
