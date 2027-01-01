//! The proofs in `proof/` are about models of the check, and this keeps them together with it.
//! The files there hold random programs, and whether the model accepts them. What the compiler
//! accepts, the model must accept too, or the proof says nothing about that program.
//! With MODEL=<file> or OWNERS=<file> it reads others, made with `proof/Compare.lean` and
//! `proof/CompareOwners.lean`.
use std::collections::BTreeMap;

use skimra::{check, detect, lexer, parser};

/// The errors about protection. Anything else that is wrong could hide one, so it says that instead.
fn stopped(source: &str) -> Result<Vec<&'static str>, String> {
    let lexed = lexer::lex(source).map_err(|d| d.message)?;
    let mut tree = parser::parse(&lexed.tokens).map_err(|d| d[0].message.clone())?;
    let mut diags = detect::apply(&mut tree);
    diags.extend(check::check(&tree).1);
    if let Some(other) = diags.iter().find(|d| d.code.starts_with('E')) {
        return Err(format!("{} {}", other.code, other.message));
    }
    let codes = diags.iter().map(|d| d.code);
    Ok(codes.filter(|c| c.starts_with('P')).collect())
}

/// `about` gives the codes that a kind of program is about. The model says nothing about the others.
fn compare(variable: &str, file: &str, about: impl Fn(&str) -> &'static [&'static str]) {
    let own = format!("{}/proof/{file}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(std::env::var(variable).unwrap_or(own)).unwrap();
    let text = text.replace("\r\n", "\n");
    let mut seen = BTreeMap::new();
    let mut worse = vec![];
    for program in text.split("=== ").skip(1) {
        let (head, source) = program.split_once('\n').unwrap();
        let (model, kind) = head.split_once(' ').unwrap_or((head, ""));
        let mut codes = stopped(source).unwrap_or_else(|other| panic!("{other}\n{source}"));
        let wanted = about(kind);
        codes.retain(|c| wanted.is_empty() || wanted.contains(c));
        let compiler = if codes.is_empty() { "accept" } else { "stop" };
        *seen.entry((kind, model, compiler)).or_insert(0) += 1;
        if model == "stop" && compiler == "accept" {
            worse.push(source);
        }
        if model == "accept" && compiler == "stop" && std::env::var("SHOW").is_ok() {
            println!("{codes:?}\n{source}");
        }
    }
    println!("(kind, model, compiler): {seen:?}");
    if let Some(source) = worse.first() {
        panic!(
            "{} that only the compiler accepts, such as\n{source}",
            worse.len()
        );
    }
    assert!(!seen.is_empty());
    for kind in seen.keys().map(|k| k.0) {
        let of = |both| seen.get(&(kind, both, both)).copied().unwrap_or(0);
        assert!(of("accept") > 20 && of("stop") > 20);
    }
}

#[test]
fn the_model_accepts_what_the_compiler_accepts() {
    compare("MODEL", "programs.txt", |_| &[]);
}

#[test]
fn the_model_of_owners_accepts_what_the_compiler_accepts() {
    compare("OWNERS", "owners.txt", |kind| match kind {
        "read" => &["P015", "P016"],
        "change" => &["P017"],
        _ => panic!("{kind}"),
    });
}
