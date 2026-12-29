//! Shows how much a change touches, declaration by declaration.
//! Whitespace and comments do not count.
use std::collections::HashMap;

use crate::diag::Diag;
use crate::lexer::{self, Tok};

#[derive(Debug, PartialEq)]
pub struct Change {
    pub name: String,
    pub added: usize,
    pub removed: usize,
    /// Less than half of a larger declaration is left.
    pub rewritten: bool,
}

const TOPS: [&str; 12] = [
    "app", "language", "theme", "roles", "space", "terms", "receiver", "purpose", "data", "fn",
    "screen", "api",
];
const SMALL: usize = 30;

fn parts(source: &str) -> Result<Vec<(String, Vec<Tok>)>, Diag> {
    let tokens = lexer::lex(source)?.tokens;
    let mut parts: Vec<(String, Vec<Tok>)> = vec![];
    let mut depth = 0i32;
    let mut previous_top = false;
    for (i, token) in tokens.iter().enumerate() {
        match &token.tok {
            Tok::End => break,
            Tok::Sym("{" | "(") => depth += 1,
            Tok::Sym("}" | ")") => depth -= 1,
            Tok::Ident(word) if depth == 0 && !previous_top && TOPS.contains(&word.as_str()) => {
                let name = match &tokens[i + 1].tok {
                    Tok::Ident(name) if word != "app" && word != "roles" => {
                        format!("{word} {name}")
                    }
                    _ => word.clone(),
                };
                parts.push((name, vec![]));
                previous_top = true;
                if let Some(part) = parts.last_mut() {
                    part.1.push(token.tok.clone());
                }
                continue;
            }
            _ => {}
        }
        previous_top = false;
        if let Some(part) = parts.last_mut() {
            part.1.push(token.tok.clone());
        }
    }
    Ok(parts)
}

pub fn diff(old: &str, new: &str) -> Result<Vec<Change>, Diag> {
    let old = parts(old)?;
    let new = parts(new)?;
    let before: HashMap<_, _> = old.iter().map(|(n, t)| (n, t)).collect();
    let after: HashMap<_, _> = new.iter().map(|(n, t)| (n, t)).collect();
    let mut changes = vec![];
    for (name, tokens) in &new {
        let empty = vec![];
        let previous = before.get(name).copied().unwrap_or(&empty);
        let kept = common(previous, tokens);
        let change = Change {
            name: name.clone(),
            added: tokens.len() - kept,
            removed: previous.len() - kept,
            rewritten: previous.len() >= SMALL && kept * 2 < previous.len(),
        };
        if change.added + change.removed > 0 {
            changes.push(change);
        }
    }
    for (name, tokens) in &old {
        if !after.contains_key(name) {
            changes.push(Change {
                name: name.clone(),
                added: 0,
                removed: tokens.len(),
                rewritten: false,
            });
        }
    }
    Ok(changes)
}

/// Longest common subsequence, after stripping equal starts and ends.
fn common(a: &[Tok], b: &[Tok]) -> usize {
    let start = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let (a, b) = (&a[start..], &b[start..]);
    let end = a
        .iter()
        .rev()
        .zip(b.iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    let (a, b) = (&a[..a.len() - end], &b[..b.len() - end]);
    let mut row = vec![0; b.len() + 1];
    for x in a {
        let mut diagonal = 0;
        for (j, y) in b.iter().enumerate() {
            let above = row[j + 1];
            row[j + 1] = if x == y {
                diagonal + 1
            } else {
                above.max(row[j])
            };
            diagonal = above;
        }
    }
    start + end + row[b.len()]
}
