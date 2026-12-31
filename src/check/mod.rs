//! Type checking and data flow checking.
//!
//! Every value carries a label: protected (`personal`) or not. `raised` is true
//! when a protected value decided that the code runs at all. Then even a logged
//! constant leaks, so the same stop applies there.
//!
//! A screen may only touch the protected fields that its purpose lists. That is
//! why one label is enough: everything protected on a screen has the same purpose.
mod apis;
mod declarations;
mod elements;
mod expressions;
mod flow;
pub mod keep;
mod owners;
mod places;
mod receipts;
mod receivers;
mod space;
mod statements;
mod steps;
mod unused;

use std::collections::{BTreeSet, HashMap, HashSet};

use crate::ast::*;
use crate::detect;
use crate::diag::{Diag, Span};
use crate::ir;
use crate::words::automatic_label;

#[derive(Clone, Copy, PartialEq)]
enum Place {
    Render,
    Action,
    Func(usize),
    /// A rule or a filter in a data declaration. The screens that use it answer for it.
    Rule,
}

struct Var<'a> {
    name: String,
    ty: Ty,
    slot: usize,
    span: Span,
    used: bool,
    /// Protected fields behind a value that was named on the screen.
    reads: Vec<FieldId>,
    /// What it names, and who may see what it depends on.
    term: Option<owners::Term>,
    heard: Vec<owners::Heard>,
    /// The field it names, and whether a link on the way can be empty.
    from: (Option<&'a Field>, bool),
    /// Something protected can make it impossible to work out, also when the value itself is open.
    shaky: bool,
}

/// A record with a name of its own.
struct Alias<'a> {
    name: String,
    data: &'a Data,
    id: usize,
    record: usize,
    span: Span,
    used: bool,
}

/// Data whose records are removed by a protected choice, and the fields behind it.
type Thinned = HashMap<String, BTreeSet<FieldId>>;

/// Data name and field name.
type FieldId = (String, String);

struct Checker<'a> {
    tree: &'a Tree,
    diags: Vec<Diag>,
    vars: Vec<Var<'a>>,
    lines: Vec<usize>,
    slots: usize,
    item: Option<&'a Data>,
    /// The data name that means the record being added in a sum.
    row: Option<&'a str>,
    /// The list being drawn, and the one around it.
    level: Option<ir::Level>,
    outer: Option<ir::Level>,
    aliases: Vec<Alias<'a>>,
    alias_count: usize,
    place: Place,
    screen: usize,
    /// The names on the way in an api.
    path: Vec<String>,
    raised: bool,
    /// How many lists there are down to the first one where a protected value has decided which
    /// records there are.
    gone: Option<Depth>,
    /// The line of the protected value behind `raised`.
    raised_line: usize,
    /// Why a field is used, when the code there does not show it.
    why: String,
    /// Like `raised`, but only for conditions inside the button. What decides
    /// that the button is there at all is in `chosen_by`.
    decided: bool,
    per_person: bool,
    /// How many changes to many records surround the statement.
    many: usize,
    /// Who sees the current screen.
    who: Vec<String>,
    lets: Vec<(usize, ir::Expr, Depth)>,
    forms: Vec<ir::Form>,
    searches: Vec<usize>,
    exports: Vec<ir::Export>,
    guard: Vec<(ir::Expr, Depth)>,
    actions: Vec<ir::Action>,
    /// Calls from functions, and calls from screens with their position.
    inner_calls: Vec<(usize, usize)>,
    screen_calls: Vec<(usize, usize, Span)>,
    read: HashSet<FieldId>,
    changed: HashSet<FieldId>,
    /// Those that something other than none is written to, or that a button asks for.
    filled: HashSet<FieldId>,
    /// Which protected fields P007 requires for each target.
    dependencies: BTreeSet<(FieldId, FieldId)>,
    /// The same changed fields from the pass before, where the set is complete.
    all_changed: HashSet<FieldId>,
    /// Fields where someone chooses a record, and what decides which ones there are to choose from.
    choosable: BTreeSet<FieldId>,
    choice_sources: HashMap<FieldId, BTreeSet<FieldId>>,
    /// Protected fields read by the current button, and by the conditions around it.
    button_reads: BTreeSet<FieldId>,
    condition_reads: Vec<FieldId>,
    /// Whether something protected can make the button fail: a rule, a link to what it removes, or a value that
    /// becomes too large or too long.
    stopped: bool,
    /// Whether something that only some people may see can make it fail.
    unsure: bool,
    /// The same for the value or condition that is read on the screen or in a rule. It is worked out again when a button is pressed.
    shaky: bool,
    /// What the button tells others when it succeeds, without anything protected around it.
    told: Vec<(Span, Told)>,
    in_condition: bool,
    /// Like `condition_reads`. A record that has to be the person's own, `owner == me`, also has
    /// how many lists there are around it.
    chosen_by: Vec<(FieldId, Option<Depth>)>,
    /// Those comparisons in the condition being read, and whether one of them is being read now.
    own: Vec<&'a Expr>,
    mine: bool,
    /// A form is being looked at, which is how protected values come in.
    collecting: bool,
    writes: Vec<Write>,
    /// Fields read by the rule being checked, and functions that rules call.
    rule_reads: BTreeSet<FieldId>,
    rule_calls: Vec<usize>,
    /// What a form for each data declaration reveals through its choices.
    form_reads: HashMap<String, BTreeSet<FieldId>>,
    /// The same for one field where the person chooses a record.
    choice_reads: HashMap<FieldId, BTreeSet<FieldId>>,
    /// What the name of a record reveals, where the data says how it is shown.
    shown_reads: HashMap<String, BTreeSet<FieldId>>,
    /// For each rule: the data, its own fields, and everything it reads.
    rules: Vec<Reads>,
    /// Protected fields that each function touches through a record.
    touched: Vec<BTreeSet<FieldId>>,
    /// Every field that each function reads. A rule that calls it depends on them.
    func_reads: Vec<BTreeSet<FieldId>>,
    /// Functions where something protected, also `me`, can make it fail.
    func_stops: HashSet<usize>,
    /// Data whose records a screen shows or counts, so that a removal is noticed there.
    watched: BTreeSet<(usize, String)>,
    thinned: Thinned,
    /// Data that the rule or filter being checked counts, and the same for each choice and shown text.
    rule_watch: BTreeSet<String>,
    choice_watch: HashMap<FieldId, BTreeSet<String>>,
    shown_watch: HashMap<String, BTreeSet<String>>,
    /// Records that go, or come, because of protected fields.
    removals: Vec<Removal>,
    listed: HashSet<String>,
    /// Data whose records some button or receipt removes, and fields that a button can give another value.
    removable: HashSet<String>,
    /// The same when the conditions around it can never hold, and when it does not have to be whoever the record names.
    blocked: HashSet<String>,
    handled: HashSet<String>,
    reassigned: HashSet<FieldId>,
    owners: owners::Owners,
    steps: steps::Steps,
    contract: ir::Contract,
}

/// A protected value written to a protected field, and the fields it can come from.
struct Write {
    target: FieldId,
    span: Span,
    /// For a field that is asked for: what decided that the button is there. The value itself
    /// comes from the person. Without it, everything the button reads counts.
    asked: Option<BTreeSet<FieldId>>,
    /// It is part of a new record, which nobody has a receipt for.
    added: bool,
}

/// A receiver that is sent to, or how the button logs.
enum Told {
    Send(String),
    Log(String),
}

struct Removal {
    data: String,
    sources: BTreeSet<FieldId>,
    span: Span,
    /// Added or removed, for the message.
    what: &'static str,
}

/// A rule: its data, the fields in it, everything it reads and its line.
#[derive(Clone)]
struct Reads {
    data: String,
    fields: Vec<String>,
    reads: BTreeSet<FieldId>,
    /// The answer depends on who is logged in, or on something else that is protected.
    secret: bool,
    /// Data whose records the answer depends on.
    watched: BTreeSet<String>,
    line: usize,
}

/// How many lists surround a condition.
type Depth = usize;

type Typed = Option<(ir::Expr, Ty)>;

fn public(base: Base) -> Ty {
    Ty {
        base,
        personal: false,
    }
}

fn show(base: &Base) -> String {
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

/// How many records are left tells which ones were removed. So when a protected value
/// chooses what to remove, everything that counts that data is protected too.
pub fn check(tree: &Tree) -> (ir::Program, Vec<Diag>) {
    let mut before = (Thinned::new(), HashSet::new());
    loop {
        let (program, diags, found) = pass(tree, before.clone());
        // It only grows, and there is a limited number of fields.
        if found == before {
            return (program, diags);
        }
        before = found;
    }
}

/// What one pass over the program found out, for the next one.
type Found = (Thinned, HashSet<FieldId>);

fn pass(tree: &Tree, (thinned, all_changed): Found) -> (ir::Program, Vec<Diag>, Found) {
    let (mut found, known) = (thinned.clone(), all_changed.clone());
    let mut c = Checker {
        thinned,
        tree,
        diags: vec![],
        vars: vec![],
        lines: vec![],
        slots: 0,
        item: None,
        row: None,
        level: None,
        outer: None,
        aliases: vec![],
        alias_count: 0,
        place: Place::Render,
        screen: 0,
        path: vec![],
        raised: false,
        gone: None,
        raised_line: 0,
        why: String::new(),
        decided: false,
        per_person: false,
        many: 0,
        who: vec![],
        lets: vec![],
        guard: vec![],
        forms: vec![],
        searches: vec![],
        exports: vec![],
        actions: vec![],
        inner_calls: vec![],
        screen_calls: vec![],
        read: HashSet::new(),
        changed: HashSet::new(),
        filled: HashSet::new(),
        dependencies: BTreeSet::new(),
        all_changed,
        choosable: BTreeSet::new(),
        choice_sources: HashMap::new(),
        button_reads: BTreeSet::new(),
        stopped: false,
        unsure: false,
        shaky: false,
        told: vec![],
        condition_reads: vec![],
        chosen_by: vec![],
        own: vec![],
        mine: false,
        in_condition: false,
        collecting: false,
        writes: vec![],
        rule_reads: BTreeSet::new(),
        rule_calls: vec![],
        form_reads: HashMap::new(),
        choice_reads: HashMap::new(),
        shown_reads: HashMap::new(),
        rules: vec![],
        touched: vec![BTreeSet::new(); tree.funcs.len()],
        func_reads: vec![BTreeSet::new(); tree.funcs.len()],
        func_stops: HashSet::new(),
        watched: BTreeSet::new(),
        removals: vec![],
        rule_watch: BTreeSet::new(),
        choice_watch: HashMap::new(),
        shown_watch: HashMap::new(),
        listed: HashSet::new(),
        removable: HashSet::new(),
        blocked: HashSet::new(),
        handled: HashSet::new(),
        reassigned: HashSet::new(),
        owners: owners::Owners::new(tree.funcs.len()),
        steps: steps::Steps::default(),
        contract: ir::Contract::default(),
    };
    c.unique(tree.data.iter().map(|d| &d.name));
    c.unique(tree.purposes.iter().map(|p| &p.name));
    c.unique(tree.funcs.iter().map(|f| &f.name));
    c.unique(tree.screens.iter().map(|s| &s.name));
    c.unique(tree.roles.iter());
    c.label(&tree.app, tree.label.as_ref());
    for (role, label) in tree.roles.iter().zip(&tree.role_labels) {
        c.label(role, label.as_ref());
    }
    for data in &tree.data {
        c.label(&data.name, data.label.as_ref());
    }
    c.invites();
    c.receivers();
    c.purposes();
    c.owned();
    let mut data: Vec<_> = tree.data.iter().map(|d| c.data(d)).collect();
    let funcs = tree
        .funcs
        .iter()
        .enumerate()
        .map(|(i, f)| c.func(i, f))
        .collect();
    c.recursion();
    c.settle();
    // Rules can call functions, so they come after them.
    c.place = Place::Rule;
    for (source, lowered) in tree.data.iter().zip(&mut data) {
        lowered.shown = c.shown_as(source);
    }
    for (source, lowered) in tree.data.iter().zip(&mut data) {
        c.rules(source, lowered);
    }
    c.place = Place::Render;
    let mut screens = vec![];
    for (index, screen) in tree.screens.iter().enumerate() {
        c.screen = index;
        screens.push(c.screen(screen));
    }
    let space = c.space();
    if tree.screens.is_empty() {
        c.error(
            "E020",
            tree.app.span,
            "The app has no screen.",
            "Add screen Start { ... }, or an api if another page shows it.",
        );
    }
    c.receipts();
    c.calls_touch();
    c.choices();
    c.removed_in_time();
    c.removed_by_hand();
    for removal in &c.removals {
        let known = found.entry(removal.data.clone()).or_default();
        known.extend(removal.sources.iter().cloned());
    }
    c.vanished();
    c.unused();
    c.contract.logs.sort_unstable();
    c.contract.logs.dedup();
    c.contract.masks.sort_unstable();
    c.contract.masks.dedup();
    let program = ir::Program {
        changed: c.changed.iter().cloned().collect(),
        app: tree.app.text.clone(),
        label: tree.label.clone(),
        language: tree.language.clone(),
        roles: texts(&tree.roles),
        role_labels: tree.role_labels.clone(),
        invites: tree
            .invites
            .iter()
            .map(|(role, may)| ir::Invites {
                line: role.span.line,
                role: role.text.clone(),
                may: texts(may),
            })
            .collect(),
        per_person: c.per_person || c.owners.active,
        space,
        terms: tree.terms.clone(),
        theme: tree.theme.clone(),
        data,
        funcs,
        screens,
        forms: c.forms,
        searches: c.searches,
        exports: c.exports,
        actions: c.actions,
        contract: c.contract,
    };
    c.changed.extend(known);
    (program, c.diags, (found, c.changed))
}

impl<'a> Checker<'a> {
    fn error(
        &mut self,
        code: &'static str,
        span: Span,
        message: impl Into<String>,
        hint: impl Into<String>,
    ) {
        self.diags.push(Diag::new(code, span, message, hint));
    }

    fn unique<'n>(&mut self, names: impl Iterator<Item = &'n Name>) {
        // SQLite treats A and a as the same name, so Skimra does too.
        let mut seen = HashMap::new();
        for name in names {
            if let Some(line) = seen.insert(name.text.to_ascii_lowercase(), name.span.line) {
                self.error(
                    "E021",
                    name.span,
                    format!("The name {} is already used on line {line}.", name.text),
                    "Rename or remove one of them. Upper and lower case count as the same.",
                );
            }
        }
    }

    fn name_record(&mut self, name: Option<&'a Name>, data: &'a Data) -> Option<usize> {
        let name = name?;
        let taken = self.aliases.iter().any(|a| a.name == name.text)
            || data.fields.iter().any(|f| f.name.text == name.text);
        if taken {
            self.error(
                "E021",
                name.span,
                format!("The name {} is already used here.", name.text),
                "Choose another name, so it is always clear which one is meant.",
            );
        }
        let id = self.alias_count;
        self.alias_count += 1;
        self.aliases.push(Alias {
            name: name.text.clone(),
            data,
            id,
            record: self.owners.current(),
            span: name.span,
            used: false,
        });
        Some(id)
    }

    /// `keep` is the number of names that outlive the block.
    fn end_names(&mut self, keep: usize) {
        for alias in self.aliases.split_off(keep) {
            if !alias.used {
                self.error(
                    "S010",
                    alias.span,
                    format!("{} is never used.", alias.name),
                    "Remove as and the name.",
                );
            }
        }
    }

    fn declare(&mut self, name: &Name, ty: Ty) -> usize {
        let taken = self.vars.iter().any(|v| v.name == name.text)
            || self.aliases.iter().any(|a| a.name == name.text)
            || self
                .item
                .is_some_and(|d| d.fields.iter().any(|f| f.name.text == name.text));
        if taken {
            self.error(
                "E021",
                name.span,
                format!("The name {} is already used here.", name.text),
                "Choose another name, so it is always clear which one is meant.",
            );
        }
        let slot = self.slots;
        self.slots += 1;
        self.vars.push(Var {
            name: name.text.clone(),
            ty,
            slot,
            span: name.span,
            used: false,
            reads: vec![],
            term: None,
            heard: vec![],
            from: (None, false),
            shaky: false,
        });
        slot
    }

    fn find_data(&mut self, name: &Name) -> Option<&'a Data> {
        let found = self.tree.data.iter().find(|d| d.name.text == name.text);
        if found.is_none() {
            self.error(
                "E030",
                name.span,
                format!("{} does not exist.", name.text),
                format!("Add data {} {{ ... }}.", name.text),
            );
        }
        found
    }
}

fn texts(names: &[Name]) -> Vec<String> {
    names.iter().map(|n| n.text.clone()).collect()
}

/// A field that points to another record gives that record.
fn follow(value: ir::Expr, ty: &Ty) -> ir::Expr {
    match &ty.base {
        Base::Record(data) => ir::Expr::Rt("get", vec![ir::Expr::Text(data.clone()), value]),
        _ => value,
    }
}

/// Records are the same when they have the same identity.
fn identity(record: ir::Expr) -> ir::Expr {
    match record {
        ir::Expr::Rt("get", mut args) => args.remove(1),
        ir::Expr::Int(none) => ir::Expr::Int(none),
        other => ir::Expr::Field(Box::new(other), "_id".into()),
    }
}

/// People see the name of a person, a formatted Decimal or joined Choices, never the stored form.
fn worded(value: ir::Expr, ty: &Ty) -> ir::Expr {
    match ty.base {
        Base::Person => ir::Expr::Rt("person", vec![value]),
        Base::Decimal(scale) => {
            ir::Expr::Rt("decimal", vec![value, ir::Expr::Int(i64::from(scale))])
        }
        Base::Choices => ir::Expr::Rt("choices", vec![value]),
        _ => value,
    }
}

/// `me` is the name of the person in a Text, and the person in a Person.
fn as_person(want: &Base, value: &Expr, typed: Typed) -> Typed {
    if *want != Base::Person || !owners::is_me(value) {
        return typed;
    }
    typed.map(|(_, ty)| {
        let base = Base::Person;
        (ir::Expr::Rt("self", vec![]), Ty { base, ..ty })
    })
}

fn none(expr: &Expr) -> bool {
    matches!(&expr.kind, ExprKind::Name(name) if name == "none")
}

/// How a missing value is stored.
fn empty(base: &Base) -> Option<ir::Expr> {
    match base {
        Base::Date | Base::Time | Base::Image | Base::File => Some(ir::Expr::Text(String::new())),
        Base::Record(_) | Base::Person => Some(ir::Expr::Int(0)),
        _ => None,
    }
}

/// The label the screen makes from a field name.
fn has_return(stmts: &[Stmt]) -> bool {
    stmts.iter().any(|s| match s {
        Stmt::Return(..) => true,
        Stmt::If(i) => has_return(&i.then) || i.other.as_deref().is_some_and(has_return),
        _ => false,
    })
}

fn fields_hint(data: &Data) -> String {
    let names: Vec<_> = data.fields.iter().map(|f| f.name.text.as_str()).collect();
    format!(
        "The fields in {} are: {}.",
        data.name.text,
        names.join(", ")
    )
}
