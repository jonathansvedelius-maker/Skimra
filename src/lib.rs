pub mod api;
pub mod ast;
pub mod check;
pub mod codegen;
pub mod contract;
pub mod detect;
pub mod diag;
pub mod diff;
pub mod format;
pub mod ir;
pub mod less;
pub mod lexer;
pub mod lsp;
pub mod parser;
pub mod report;
pub mod rights;
pub mod slop;
pub mod typescript;
#[cfg(target_arch = "wasm32")]
mod wasm;
pub mod words;

use diag::Diag;

/// The whole chain: text -> syntax tree -> checked intermediate form.
pub fn compile(source: &str) -> Result<ir::Program, Vec<Diag>> {
    let lexed = lexer::lex(source).map_err(|d| vec![d])?;
    let mut tree = parser::parse(&lexed.tokens).map_err(|d| vec![d])?;
    let mut diags = slop::comments(&lexed.comments);
    diags.extend(detect::apply(&mut tree));
    let (program, found) = check::check(&tree);
    diags.extend(found);
    diags.extend(slop::tree(&tree));
    // Duplicates can only be judged in a program that is otherwise valid.
    if diags.is_empty() {
        diags.extend(slop::duplicates(&tree, &program));
    }
    if diags.is_empty() {
        Ok(program)
    } else {
        diags.sort_by_key(|d| (d.span.line, d.span.col, d.code));
        Err(diags)
    }
}
