//! Rules against AI slop. They are errors, not warnings: a warning can be scrolled past.
use std::collections::HashMap;

use crate::ast::*;
use crate::codegen;
use crate::diag::{Diag, Span};
use crate::ir;

const MAX_COMMENT: usize = 100;

pub fn comments(comments: &[(Span, String)]) -> Vec<Diag> {
    let mut diags = vec![];
    let mut last = 0;
    for (span, text) in comments {
        let reason = text.strip_prefix("why:").map(str::trim);
        if reason.is_none_or(str::is_empty) {
            diags.push(Diag::new(
                "S001",
                *span,
                "The comment does not say why.",
                "Remove it. If it is still needed, write // why: and the reason.",
            ));
        } else if last != 0 && last + 1 == span.line {
            diags.push(Diag::new(
                "S002",
                *span,
                "The comment is longer than one line.",
                "Shorten the reason to one line.",
            ));
        } else if text.chars().count() > MAX_COMMENT {
            diags.push(Diag::new(
                "S002",
                *span,
                "The comment is too long.",
                format!("Stay under {MAX_COMMENT} characters."),
            ));
        }
        last = span.line;
    }
    diags
}

pub fn tree(tree: &Tree) -> Vec<Diag> {
    let mut s = Slop { diags: vec![] };
    for receiver in &tree.receivers {
        s.emoji(Some(&receiver.label), receiver.name.span);
    }
    for data in &tree.data {
        s.emoji(data.label.as_deref(), data.name.span);
        for value in data.fields.iter().filter_map(|f| f.default.as_ref()) {
            s.expr(value);
        }
        for field in &data.fields {
            s.emoji(field.label.as_deref(), field.name.span);
            for choice in &field.choices {
                s.emoji(Some(choice), field.ty_span);
            }
        }
        if let Some(filter) = data.places.as_ref().and_then(|p| p.filter.as_ref()) {
            s.condition(filter);
        }
        for rule in &data.rules {
            s.emoji(Some(&rule.message), rule.span);
            if let RuleKind::Check(test) | RuleKind::Unique(_, Some(test)) = &rule.kind {
                s.condition(test);
            }
        }
        if let Some(shown) = &data.shown {
            s.expr(shown);
        }
        for filter in data.fields.iter().filter_map(|f| f.filter.as_ref()) {
            s.condition(filter);
        }
        s.filled(&data.fields, data.name.span, "The declaration");
    }
    for func in &tree.funcs {
        s.filled(&func.body, func.name.span, "The function");
        s.stmts(&func.body);
        s.wrapper(func);
    }
    s.emoji(tree.label.as_deref(), tree.app.span);
    for (role, label) in tree.roles.iter().zip(&tree.role_labels) {
        s.emoji(label.as_deref(), role.span);
    }
    if let Some((space, front)) = tree
        .space
        .as_ref()
        .and_then(|s| Some((s, s.front.as_ref()?)))
    {
        let questions = front.questions.iter().flat_map(|(q, a)| [q, a]);
        for text in [&front.title, &front.intro, &front.create]
            .into_iter()
            .chain(questions)
        {
            s.emoji(Some(text), space.data.span);
        }
    }
    for screen in &tree.screens {
        s.emoji(screen.label.as_deref(), screen.name.span);
        let what = if screen.api { "The api" } else { "The screen" };
        s.filled(&screen.body, screen.name.span, what);
        s.elements(&screen.body);
    }
    s.diags
}

pub fn duplicates(tree: &Tree, program: &ir::Program) -> Vec<Diag> {
    let mut seen: HashMap<String, &Name> = HashMap::new();
    let mut diags = vec![];
    for (func, lowered) in tree.funcs.iter().zip(&program.funcs) {
        // Types are included: the same content on different kinds of values is not a duplicate.
        let types: Vec<_> = func
            .params
            .iter()
            .map(|p| &p.ty)
            .chain([&func.result])
            .collect();
        let key = format!("{types:?}{}", codegen::function(lowered));
        if let Some(first) = seen.get(&key) {
            diags.push(Diag::new(
                "S020",
                func.name.span,
                format!(
                    "{} does exactly the same as {} on line {}.",
                    func.name.text, first.text, first.span.line
                ),
                format!("Remove it and use {}.", first.text),
            ));
        } else {
            seen.insert(key, &func.name);
        }
    }
    diags
}

struct Slop {
    diags: Vec<Diag>,
}

impl Slop {
    fn add(&mut self, code: &'static str, span: Span, message: &str, hint: &str) {
        self.diags.push(Diag::new(code, span, message, hint));
    }

    fn filled<T>(&mut self, items: &[T], span: Span, what: &str) {
        if items.is_empty() {
            self.add(
                "S030",
                span,
                &format!("{what} is empty."),
                "Remove it or put something in it.",
            );
        }
    }

    fn wrapper(&mut self, func: &Func) {
        let [Stmt::Return(_, Some(value))] = func.body.as_slice() else {
            return;
        };
        let ExprKind::Call(target, args) = &value.kind else {
            return;
        };
        let same = args.len() == func.params.len()
            && args
                .iter()
                .zip(&func.params)
                .all(|(a, p)| matches!(&a.kind, ExprKind::Name(n) if *n == p.name.text));
        if same && target.text != "mask" {
            self.add(
                "S021",
                func.name.span,
                &format!("{} only passes on to {}.", func.name.text, target.text),
                &format!("Remove it and call {} directly.", target.text),
            );
        }
    }

    fn condition(&mut self, cond: &Expr) {
        self.expr(cond);
        if constant(cond) {
            self.add(
                "S031",
                cond.span,
                "The condition always has the same answer.",
                "Remove the condition.",
            );
        }
    }

    fn branch<T>(&mut self, branch: &If<T>) {
        self.condition(&branch.cond);
        self.filled(&branch.then, branch.span, "The branch");
        if let Some(other) = &branch.other {
            self.filled(other, branch.span, "The else branch");
        }
    }

    fn stmts(&mut self, stmts: &[Stmt]) {
        for stmt in stmts {
            match stmt {
                Stmt::Let(_, e) | Stmt::Assign(_, e) | Stmt::Call(e) | Stmt::Return(_, Some(e)) => {
                    self.expr(e)
                }
                Stmt::Remove(_) | Stmt::Return(_, None) => {}
                Stmt::Change(many, body) => {
                    self.many(many);
                    self.filled(body, many.data.span, "The change");
                    self.stmts(body);
                }
                Stmt::RemoveAll(many) => self.many(many),
                Stmt::Send(_, values) | Stmt::Add { values, .. } => {
                    values.iter().for_each(|(_, e)| self.expr(e))
                }
                Stmt::If(branch) => {
                    self.branch(branch);
                    self.stmts(&branch.then);
                    self.stmts(branch.other.as_deref().unwrap_or_default());
                    if returns_bool(&branch.then)
                        && branch.other.as_deref().is_some_and(returns_bool)
                    {
                        self.add(
                            "S032",
                            branch.span,
                            "The condition is already the answer.",
                            "Write return and the condition directly.",
                        );
                    }
                }
            }
        }
    }

    fn many(&mut self, many: &Many) {
        if let Some(filter) = &many.filter {
            self.condition(filter);
        }
    }

    fn elements(&mut self, elements: &[Element]) {
        for element in elements {
            let element = match element {
                Element::Named(_, inner) => inner,
                other => other,
            };
            match element {
                // A name never holds another name.
                Element::Named(..) => {}
                Element::Heading(e)
                | Element::File(_, e)
                | Element::Text(e)
                | Element::Warning(e)
                | Element::Link(_, e)
                | Element::Open(_, e)
                | Element::Let(_, e) => self.expr(e),
                Element::Print(label, span) => self.emoji(label.as_deref(), *span),
                Element::History { .. } => {}
                Element::Export(export) => {
                    if let Some(filter) = &export.filter {
                        self.condition(filter);
                    }
                    self.emoji(export.label.as_deref(), export.span);
                }
                Element::Form { data, label } => self.emoji(label.as_deref(), data.span),
                Element::Button {
                    span,
                    label,
                    asks,
                    body,
                    ..
                } => {
                    self.expr(label);
                    if asks.is_empty() {
                        self.filled(body, *span, "The button");
                    }
                    self.stmts(body);
                }
                Element::List(list) => {
                    if let Some(filter) = &list.filter {
                        self.condition(filter);
                    }
                    self.emoji(list.empty.as_deref(), list.data.span);
                    self.filled(&list.body, list.data.span, "The list");
                    self.elements(&list.body);
                }
                Element::If(branch) => {
                    self.branch(branch);
                    self.elements(&branch.then);
                    self.elements(branch.other.as_deref().unwrap_or_default());
                }
            }
        }
    }

    fn expr(&mut self, expr: &Expr) {
        match &expr.kind {
            ExprKind::Text(text) => self.emoji(Some(text), expr.span),
            ExprKind::Int(_)
            | ExprKind::Decimal(..)
            | ExprKind::Bool(_)
            | ExprKind::Date(_)
            | ExprKind::Time(_)
            | ExprKind::Name(_) => {}
            ExprKind::Join(parts) => parts.iter().for_each(|p| self.expr(p)),
            ExprKind::Share(_, a, b, other) => {
                if constant(b) {
                    self.add(
                        "S036",
                        b.span,
                        "A written-out number is never 0 by surprise.",
                        "Remove else and what follows it.",
                    );
                }
                [a, b, other].into_iter().for_each(|e| self.expr(e));
            }
            ExprKind::Fold {
                value,
                filter,
                other,
                ..
            } => {
                if let Some(value) = value {
                    self.expr(value);
                }
                if let Some(filter) = filter {
                    self.condition(filter);
                }
                if let Some(other) = other {
                    self.expr(other);
                }
            }
            ExprKind::Field(inner, _) | ExprKind::Neg(inner) => self.expr(inner),
            ExprKind::Not(inner) => {
                if matches!(inner.kind, ExprKind::Not(_) | ExprKind::Bool(_)) {
                    self.add(
                        "S033",
                        expr.span,
                        "not cancels itself out.",
                        "Write the value directly.",
                    );
                }
                self.expr(inner);
            }
            ExprKind::Call(_, args) => args.iter().for_each(|a| self.expr(a)),
            ExprKind::Bin(op, left, right) => {
                let constant = |e: &Expr| matches!(e.kind, ExprKind::Bool(_));
                if matches!(op, Op::Eq | Op::Ne | Op::And | Op::Or)
                    && (constant(left) || constant(right))
                {
                    self.add(
                        "S033",
                        expr.span,
                        "Comparing with true or false is not needed.",
                        "Write done or not done.",
                    );
                }
                self.expr(left);
                self.expr(right);
            }
        }
    }

    fn emoji(&mut self, text: Option<&str>, span: Span) {
        let hit = text.unwrap_or("").chars().any(
            |c| matches!(c as u32, 0x1F000..=0x1FAFF | 0x2600..=0x27BF | 0x2B00..=0x2BFF | 0xFE0F),
        );
        if hit {
            self.add(
                "S040",
                span,
                "The text contains an emoji.",
                "Say it in words.",
            );
        }
    }
}

/// Built from written-out values only.
fn constant(expr: &Expr) -> bool {
    match &expr.kind {
        ExprKind::Text(_)
        | ExprKind::Int(_)
        | ExprKind::Decimal(..)
        | ExprKind::Bool(_)
        | ExprKind::Date(_)
        | ExprKind::Time(_) => true,
        ExprKind::Join(parts) => parts.iter().all(constant),
        ExprKind::Not(inner) | ExprKind::Neg(inner) => constant(inner),
        ExprKind::Bin(_, left, right) => constant(left) && constant(right),
        ExprKind::Share(_, a, b, _) => constant(a) && constant(b),
        ExprKind::Name(_) | ExprKind::Field(..) | ExprKind::Call(..) | ExprKind::Fold { .. } => {
            false
        }
    }
}

fn returns_bool(stmts: &[Stmt]) -> bool {
    matches!(
        stmts,
        [Stmt::Return(
            _,
            Some(Expr {
                kind: ExprKind::Bool(_),
                ..
            })
        )]
    )
}
