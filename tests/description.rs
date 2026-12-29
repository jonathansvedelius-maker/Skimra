use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

const BOOK: &str = include_str!("../docs/language.md");

fn is_code(word: &str) -> bool {
    matches!(
        word.as_bytes(),
        [
            b'E' | b'P' | b'S' | b'R',
            b'0'..=b'9',
            b'0'..=b'9',
            b'0'..=b'9'
        ]
    )
}

fn collect(dir: &Path, codes: &mut BTreeSet<String>) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            collect(&path, codes);
        } else if matches!(
            path.extension().and_then(|s| s.to_str()),
            Some("rs" | "js" | "mjs")
        ) {
            let text = fs::read_to_string(path).unwrap();
            for word in text.split(|c: char| !(c.is_alphanumeric() || c == '_')) {
                // S256 is how a login is protected on the way to an issuer, and no error.
                if is_code(word) && word != "S256" {
                    codes.insert(word.to_string());
                }
            }
        }
    }
}

#[test]
fn diagnostic_table() {
    let mut codes = BTreeSet::new();
    for dir in ["src", "runtime"] {
        collect(Path::new(dir), &mut codes);
    }
    let mut listed = BTreeSet::new();
    for line in BOOK.lines().filter(|l| l.starts_with("| ")) {
        let mut cells = line.split('|').skip(1).map(str::trim);
        let code = cells.next().unwrap();
        if is_code(code) {
            assert!(!cells.next().unwrap().is_empty(), "{line}");
            assert!(listed.insert(code.to_string()), "duplicate {code}");
        }
    }
    assert_eq!(codes, listed);
}

#[test]
fn examples() {
    let mut lines = BOOK.lines().enumerate();
    let mut source = String::new();
    let mut failures = vec![];
    let mut accepted = 0;
    let mut rejected = 0;
    while let Some((at, line)) = lines.next() {
        let Some(kind) = line.strip_prefix("```") else {
            continue;
        };
        let mut body = vec![];
        loop {
            let (i, s) = lines.next().expect("unclosed fence");
            if s == "```" {
                break;
            }
            body.push((i + 1, s));
        }
        assert!(!body.is_empty());
        match kind {
            "ebnf" => continue,
            "skimra" => {
                source = body.iter().map(|(_, s)| *s).collect::<Vec<_>>().join("\n");
                if let Err(errors) = skimra::compile(&source) {
                    failures.push(format!("line {}: {errors:?}", at + 1));
                }
                accepted += 1;
            }
            "reject" => {
                for (i, change) in body {
                    let (code, edit) = change.split_once(" | ").unwrap();
                    let (old, new) = edit.split_once(" => ").unwrap();
                    assert!(
                        is_code(code) && !old.is_empty() && source.matches(old).count() == 1,
                        "line {i}: {change}"
                    );
                    let trial = source.replacen(old, if new == "DELETE" { "" } else { new }, 1);
                    let errors = skimra::compile(&trial).err().unwrap_or_default();
                    if !errors.iter().any(|e| e.code == code) {
                        failures.push(format!("line {i}: expected {code}, got {errors:?}"));
                    }
                    rejected += 1;
                }
            }
            _ => panic!("unknown example at line {}", at + 1),
        }
    }
    assert!(accepted > 0 && rejected > 0);
    assert!(failures.is_empty(), "{}", failures.join("\n"));
    println!("{accepted} accepted, {rejected} rejected");
}
