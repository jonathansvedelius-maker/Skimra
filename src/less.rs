//! Proves that a new version gives nobody more than the old one. What `rights.rs` finds is a list of rights, and two
//! rights that change places look like no change at all: a name that moves to the row with the address, or an order
//! that moves to a list that shows who it is about. So here every part of a screen has to have a part in the old
//! version that gave as much in the same row, or to be told already. For the rest somebody has to look at the code.
//!
//! It only ever says "I cannot show it", so what it does not know about is asked about and never let through.
use std::collections::{BTreeMap, BTreeSet};

use crate::ast::{Base, Op};
use crate::ir::{Column, Expr, Field, Node, Order, Program, Screen, Stmt};
use crate::rights::{self, Change, Fact, NOWHERE, OUTER, PLUS, TOGETHER};

/// The place of a node or a statement on its screen, in the order they are written.
type At = usize;
type Rules = BTreeSet<String>;

/// What nobody has explained in one place: a line on a screen, and the button that it belongs to.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
pub struct Unproved {
    pub screen: String,
    pub button: Option<String>,
    pub line: usize,
}

/// Takes away what is told as more although it gives exactly what was in the same row before, and finds the rest
/// that nobody has explained.
pub fn check<'a>(
    old: &Program,
    new: &Program,
    facts: &'a [Fact],
    changes: &mut Vec<Change<'a>>,
) -> BTreeSet<Unproved> {
    // First without any help from the report, to find out what is the same as before.
    let mut open = BTreeSet::new();
    missing(old, new, facts, &[], |screen, who, at| {
        open.insert((screen.to_string(), who.to_string(), at));
    });
    changes.retain(|c| {
        let place = (c.fact.screen.clone(), c.fact.who.clone(), c.fact.at);
        !c.repeated() || !c.reads() || c.fact.at == NOWHERE || open.contains(&place)
    });
    let mut found = BTreeSet::new();
    missing(old, new, facts, changes, |name, _, at| {
        let screen = new.screens.iter().find(|s| rights::name(s) == name);
        let screen = screen.expect("a screen that was read");
        let mut buttons = BTreeMap::new();
        name_buttons(&screen.body, new, &mut 0, &mut buttons);
        found.insert(Unproved {
            screen: screen.name.clone(),
            button: buttons.remove(&at),
            line: screen.lines[at],
        });
    });
    found
}

/// Gives every place that nobody has explained, for each of those who see the screen.
fn missing(
    old: &Program,
    new: &Program,
    facts: &[Fact],
    changes: &[Change],
    mut tell: impl FnMut(&str, &str, At),
) {
    for screen in &new.screens {
        let name = rights::name(screen);
        let before = old.screens.iter().find(|s| rights::name(s) == name);
        for who in rights::people(new, screen) {
            // Where nothing changed each fact is the same as an old one, and then it is not in the report.
            let news = changes.iter().filter(|c| c.kind != "LESS");
            let news: BTreeSet<*const Fact> = news.map(|c| std::ptr::from_ref(c.fact)).collect();
            let mut told: BTreeMap<At, Vec<(&Fact, bool)>> = BTreeMap::new();
            for fact in facts.iter().filter(|f| f.screen == name && f.who == who) {
                let new = news.contains(&std::ptr::from_ref(fact));
                told.entry(fact.at).or_default().push((fact, new));
            }
            let before = before.filter(|s| rights::people(old, s).contains(&who));
            let before = before.map(|s| Reader::new(old, &who).screen(s));
            let after = Reader::new(new, &who).screen(screen);
            let mut missing = BTreeSet::new();
            match (before.unwrap_or_else(|| Some(Level::default())), after) {
                (Some(before), Some(after)) => {
                    Proof { told }.level(&after, &before, &[], &mut missing);
                }
                // Too large to compare, so the whole screen has to be looked at.
                _ => missing.extend((!screen.lines.is_empty()).then_some(0)),
            }
            missing.into_iter().for_each(|at| tell(&name, &who, at));
        }
    }
}

/// The label of each button, for every line in it.
fn name_buttons(nodes: &[Node], program: &Program, at: &mut At, found: &mut BTreeMap<At, String>) {
    fn size(body: &[Stmt]) -> usize {
        let one = |s: &Stmt| match s {
            Stmt::If(_, yes, no) => 1 + size(yes) + size(no),
            Stmt::Change { body, .. } => 1 + size(body),
            _ => 1,
        };
        body.iter().map(one).sum()
    }
    for node in nodes {
        let node = match node {
            Node::Named(_, inner) => inner,
            other => other,
        };
        let first = *at;
        *at += 1;
        match node {
            Node::List { body, .. } => name_buttons(body, program, at, found),
            Node::If(_, yes, no) => {
                name_buttons(yes, program, at, found);
                name_buttons(no, program, at, found);
            }
            Node::Button(label, id, _) => {
                *at += size(&program.actions[*id].body);
                if let Expr::Text(label) = label {
                    found.extend((first..*at).map(|at| (at, label.clone())));
                }
            }
            _ => {}
        }
    }
}

/// What stands on a screen, or in a row of a list.
#[derive(Default)]
struct Level {
    /// How many rows it is in.
    depth: usize,
    items: Vec<Item>,
    tests: Vec<Test>,
}

/// One part of a screen, or of a row in a list.
struct Item {
    at: At,
    /// The rules of every `if` around it. For an `else` there is one, that they do not all hold.
    rules: Rules,
    /// Exactly what it is.
    exact: String,
    /// What it looks like to somebody who does not know which value is which, with those that stand in it.
    looks: Vec<String>,
    kind: Kind,
}

/// An `if`. What is there and what is not tells whether its rules hold.
struct Test {
    at: At,
    around: Rules,
    rules: Rules,
    /// Exactly what is in it, with the rules.
    exact: String,
    looks: Vec<String>,
}

impl Test {
    fn holds(&self) -> Rules {
        &self.around | &self.rules
    }
    fn fails(&self) -> Rules {
        &self.around | &[opposite(&self.rules)].into()
    }
}

impl Item {
    /// The value stands there by itself, as it is.
    fn shows(&self, value: &str) -> bool {
        let one = |group: &Vec<String>| group.len() == 1 && group[0] == value;
        matches!(&self.kind, Kind::Shown(all) if all.iter().any(one))
    }
}

fn opposite(rules: &Rules) -> String {
    format!("not {rules:?}")
}

enum Kind {
    /// The values in a text. Those in the same group have nothing between them, so nobody can tell where one
    /// of them ends.
    Shown(Vec<Vec<String>>),
    /// Something else that is compared as a whole, and what tells about it when it is new.
    Other(String),
    /// Always the same text, which only tells that its rules hold.
    Fixed,
    List(Rows),
    Button {
        asks: BTreeSet<String>,
        /// Those that ask for another record or a person, who has to be there.
        links: BTreeSet<String>,
        body: Vec<Step>,
    },
}

struct Rows {
    /// The data, and whether it is a file.
    of: String,
    rules: Rules,
    search: BTreeSet<String>,
    /// The fields, and whether each is backwards.
    order: Vec<(String, bool)>,
    body: Level,
}

/// One statement in a button.
struct Step {
    at: At,
    text: String,
    /// It only tells somebody something, so the button does no more without it.
    tells: bool,
    /// What it writes to, for something that is written over later or not at all.
    writes: Option<String>,
    /// For `if` and `change`, whose parts can be compared by themselves.
    head: Option<String>,
    parts: Vec<Vec<Step>>,
}

/// Writes code so that the same meaning is the same text, whatever names and numbers it has.
struct Reader<'a> {
    program: &'a Program,
    /// The role that reads it. What others get is left out.
    who: &'a str,
    names: BTreeMap<usize, String>,
    values: BTreeMap<usize, String>,
    depth: usize,
    /// The data of the row, and of those around it.
    rows: Vec<String>,
    at: At,
    /// How many times each value has been kept with `let` in this button.
    kept: BTreeMap<String, usize>,
    /// How much text there may still be. Functions that call each other can make it grow without end.
    left: usize,
}

impl<'a> Reader<'a> {
    fn new(program: &'a Program, who: &'a str) -> Self {
        Self {
            program,
            who,
            names: BTreeMap::new(),
            values: BTreeMap::new(),
            depth: 0,
            rows: vec![],
            at: 0,
            kept: BTreeMap::new(),
            left: 4_000_000,
        }
    }

    /// None when it is too large to compare.
    fn screen(mut self, screen: &Screen) -> Option<Level> {
        let mut level = Level::default();
        self.nodes(&screen.body, "", &Rules::new(), &mut level);
        debug_assert_eq!(self.at, screen.lines.len());
        (self.left > 0).then_some(level)
    }

    fn next(&mut self) -> At {
        self.at += 1;
        self.at - 1
    }

    fn row(&mut self, data: &str, alias: Option<usize>) {
        self.depth += 1;
        self.rows.push(format!("row{}@{data}", self.depth));
        if let Some(id) = alias {
            self.names.insert(id, self.here());
        }
    }

    fn leave(&mut self) {
        self.depth -= 1;
        self.rows.pop();
    }

    fn here(&self) -> String {
        self.rows.last().cloned().unwrap_or_default()
    }

    fn expr(&mut self, e: &Expr) -> String {
        if self.left == 0 {
            return String::new();
        }
        let text = self.text(e);
        self.left = self.left.saturating_sub(16 + text.len());
        text
    }

    fn text(&mut self, e: &Expr) -> String {
        match e {
            Expr::Text(text) => format!("{text:?}"),
            Expr::Int(n) => n.to_string(),
            Expr::Decimal(n, scale) => format!("{n}e{scale}"),
            Expr::Bool(yes) => yes.to_string(),
            Expr::Item => self.here(),
            Expr::Local(id) => self.values.get(id).cloned().unwrap_or(format!("?{id}")),
            Expr::Alias(id) => self.names.get(id).cloned().unwrap_or(format!("?{id}")),
            Expr::Field(of, name) => format!("{}.{name}", self.expr(of)),
            Expr::Call(id, args) => {
                let args: Vec<_> = args.iter().map(|a| self.expr(a)).collect();
                let function = &self.program.funcs[*id];
                let outside = self.values.clone();
                for (slot, arg) in function.params.iter().zip(args) {
                    self.values.insert(*slot, arg);
                }
                let (at, kept) = (self.at, std::mem::take(&mut self.kept));
                let body = self.steps(&function.body);
                (self.at, self.kept, self.values) = (at, kept, outside);
                let body: Vec<_> = body.into_iter().map(|s| s.text).collect();
                format!("call{{{}}}", body.join(";"))
            }
            // The record that a link leads to is written as the link.
            Expr::Rt("get", args) if args.len() == 2 => self.expr(&args[1]),
            // How a value is written out does not make it another one.
            Expr::Rt("person" | "choices" | "apiChoices" | "decimal" | "apiDecimal", args) => {
                self.expr(&args[0])
            }
            Expr::Rt(name, args) => {
                let args: Vec<_> = args.iter().map(|a| self.expr(a)).collect();
                format!("{name}({})", args.join(","))
            }
            Expr::Fold {
                kind,
                data,
                value,
                filter,
                other,
                date,
            } => {
                self.row(data, None);
                let value = value.as_ref().map(|e| self.expr(e));
                let filter = filter.as_ref().map(|e| self.rules(e));
                self.leave();
                let other = other.as_ref().map(|e| self.expr(e));
                format!("{kind:?}({data},{value:?},{filter:?},{other:?},{date})")
            }
            Expr::Mask(a) => format!("mask({})", self.expr(a)),
            Expr::Not(a) => format!("not({})", self.expr(a)),
            Expr::Neg(a) => format!("neg({})", self.expr(a)),
            Expr::Bin(op, text, a, b) => {
                format!("({} {op:?}{text} {})", self.expr(a), self.expr(b))
            }
        }
    }

    /// Everything that has to hold, one by one.
    fn rules(&mut self, e: &Expr) -> Rules {
        if let Expr::Bin(Op::And, _, a, b) = e {
            let mut all = self.rules(a);
            all.extend(self.rules(b));
            return all;
        }
        [self.expr(e)].into()
    }

    fn shown(&mut self, e: &Expr) -> Kind {
        fn parts<'e>(e: &'e Expr, found: &mut Vec<&'e Expr>) {
            match e {
                Expr::Bin(Op::Add, true, a, b) => {
                    parts(a, found);
                    parts(b, found);
                }
                Expr::Rt("join", all) => all.iter().for_each(|e| parts(e, found)),
                e => found.push(e),
            }
        }
        let mut all = vec![];
        parts(e, &mut all);
        let mut groups = vec![vec![]];
        for part in all {
            match part {
                Expr::Text(text) if text.is_empty() => {}
                Expr::Text(_) | Expr::Int(_) | Expr::Decimal(..) | Expr::Bool(_) => {
                    groups.push(vec![]);
                }
                e => {
                    let value = self.expr(e);
                    groups.last_mut().expect("never empty").push(value);
                }
            }
        }
        groups.retain(|group| !group.is_empty());
        if groups.is_empty() {
            Kind::Fixed
        } else {
            Kind::Shown(groups)
        }
    }

    /// What is shown of the records that can be chosen. Which ones they are is a right for that field alone, so
    /// it is always told.
    fn offered(&mut self, field: &Field) -> Option<Kind> {
        let Base::Record(link) = &field.base else {
            return None;
        };
        let data = self.program.data.iter().find(|d| d.name == *link)?;
        self.row(link, data.alias);
        let shown = data.shown.as_ref().map(|e| self.shown(e));
        self.leave();
        let shown = match shown {
            Some(Kind::Shown(groups)) => format!("{groups:?}"),
            _ => data.fields[0].name.clone(),
        };
        let what = format!("choose {link} {shown}");
        Some(Kind::Other(what))
    }

    /// Whether it is for the role that reads, where an empty list is everybody on the screen.
    fn gets(&self, who: &[String]) -> bool {
        who.is_empty() || who.iter().any(|w| w == self.who)
    }

    fn order(order: &[Order]) -> Vec<(String, bool)> {
        order.iter().map(|by| (by.field.clone(), by.down)).collect()
    }

    fn columns(&mut self, columns: &[Column]) -> BTreeSet<String> {
        columns.iter().map(|c| self.expr(&c.value)).collect()
    }

    fn nodes(&mut self, nodes: &[Node], data: &str, rules: &Rules, out: &mut Level) {
        for node in nodes {
            let at = self.next();
            let (name, node) = match node {
                Node::Named(name, inner) => (Some(format!("{name:?}")), &**inner),
                other => (None, other),
            };
            // In an api the name says which value it is.
            let looks = |text: &Expr| match (&name, node) {
                (Some(name), _) => format!("name {name}"),
                (_, Node::Button(..)) => format!("button {}", look_of(text)),
                _ => format!("text {}", look_of(text)),
            };
            let (look, exact) = match node {
                Node::Heading(e) => (looks(e), format!("heading {}", self.expr(e))),
                Node::Warning(e) => (looks(e), format!("warning {}", self.expr(e))),
                Node::Text(e) | Node::Value(e, ..) => (looks(e), format!("text {}", self.expr(e))),
                Node::Open(to, e) => (looks(e), format!("open {to:?} {}", self.expr(e))),
                Node::Link(kind, e) => (looks(e), format!("{kind} {}", self.expr(e))),
                Node::Button(e, ..) => (looks(e), format!("button {}", self.expr(e))),
                Node::Print(label) | Node::Export(label, _) | Node::Form { label, .. } => {
                    // Without a label each has a text of its own.
                    let said = label.clone().unwrap_or(ANY.into());
                    (format!("button {said}"), format!("button {label:?}"))
                }
                Node::List { empty, .. } => (
                    format!("text {}", empty.as_deref().unwrap_or_default()),
                    format!("list {empty:?}"),
                ),
                _ => ("text \u{0}".into(), String::new()),
            };
            let mut add = |kind| {
                let mut looks = vec![name.as_ref().map_or(look.clone(), |n| format!("name {n}"))];
                let more = match &kind {
                    Kind::Shown(..) | Kind::Fixed => String::new(),
                    Kind::Other(what) => {
                        looks.push(what.clone());
                        what.clone()
                    }
                    Kind::List(rows) => {
                        let inner = rows.body.items.iter().flat_map(|i| &i.looks);
                        looks.extend(inner.cloned());
                        let body = exact_of(&rows.body.items);
                        format!(
                            "{} {:?} {:?} {:?} {body}",
                            rows.of, rows.rules, rows.search, rows.order
                        )
                    }
                    Kind::Button { asks, body, .. } => {
                        let body: Vec<_> = body.iter().map(|s| s.text.as_str()).collect();
                        format!("{asks:?} {body:?}")
                    }
                };
                out.items.push(Item {
                    at,
                    rules: rules.clone(),
                    exact: format!("{name:?} {exact} {more}"),
                    looks,
                    kind,
                });
            };
            match node {
                Node::Named(..) => unreachable!("a name never holds a name"),
                Node::Heading(e)
                | Node::Text(e)
                | Node::Warning(e)
                | Node::Value(e, ..)
                | Node::Open(_, e) => add(self.shown(e)),
                Node::Link(kind, e) => {
                    add(self.shown(e));
                    if *kind == "map" {
                        let sent = self.expr(e);
                        add(Kind::Other(format!("map {sent}")));
                    }
                }
                Node::File(_, e, ..) => {
                    let file = self.expr(e);
                    add(Kind::Other(format!("file {file}")));
                }
                // It prints only what is already visible, but it can be there or not.
                Node::Print(_) => add(Kind::Fixed),
                Node::History(data, field, person) => {
                    let row = self.depth;
                    let what = format!("history {row} {data}.{field}");
                    add(Kind::Other(what));
                    if *person {
                        let what = format!("steps by {row} {data}.{field}");
                        add(Kind::Other(what));
                    }
                }
                Node::Let(id, e) => {
                    let value = self.expr(e);
                    self.values.insert(*id, value);
                }
                Node::Form { data, .. } => {
                    add(Kind::Other(format!("form {data}")));
                    let data = self.program.data.iter().find(|d| d.name == *data);
                    for field in data.iter().flat_map(|d| d.sent()) {
                        self.offered(field).into_iter().for_each(&mut add);
                    }
                }
                Node::List {
                    data,
                    alias,
                    filter,
                    search,
                    order,
                    body,
                    ..
                } => {
                    self.row(data, *alias);
                    let rules = filter.as_ref().map_or(Rules::new(), |e| self.rules(e));
                    let search = search
                        .as_ref()
                        .map_or(BTreeSet::new(), |s| self.columns(&s.columns));
                    let mut rows = Level {
                        depth: self.depth,
                        ..Level::default()
                    };
                    self.nodes(body, data, &Rules::new(), &mut rows);
                    self.leave();
                    add(Kind::List(Rows {
                        of: data.clone(),
                        rules,
                        search,
                        order: Self::order(order),
                        body: rows,
                    }));
                }
                Node::Export(_, id) => {
                    let export = &self.program.exports[*id];
                    self.row(&export.data, export.alias);
                    let filter = export.filter.as_ref();
                    let rules = filter.map_or(Rules::new(), |e| self.rules(e));
                    let columns = self.columns(&export.columns).into_iter();
                    let body = columns.map(|value| Item {
                        at,
                        rules: Rules::new(),
                        exact: value.clone(),
                        looks: vec![],
                        kind: Kind::Shown(vec![vec![value]]),
                    });
                    let body = Level {
                        depth: self.depth,
                        items: body.collect(),
                        tests: vec![],
                    };
                    self.leave();
                    if !self.gets(&export.who) {
                        continue;
                    }
                    add(Kind::List(Rows {
                        of: format!("file {}", export.data),
                        rules,
                        search: BTreeSet::new(),
                        order: Self::order(&export.order),
                        body,
                    }));
                }
                Node::Button(label, id, _) => {
                    let action = &self.program.actions[*id];
                    let label = self.shown(label);
                    let row = self.here();
                    self.kept.clear();
                    // What the screen has worked out is from before the button was pressed.
                    let values = self.values.clone();
                    for value in self.values.values_mut() {
                        *value = format!("before[{value}]");
                    }
                    let body = self.steps(&action.body);
                    self.values = values;
                    if !self.gets(&action.who) {
                        continue;
                    }
                    add(label);
                    let own = self.program.data.iter().find(|d| d.name == data);
                    let fields = own.iter().flat_map(|d| &d.fields);
                    for field in fields.filter(|f| action.asks.contains(&f.name)) {
                        self.offered(field).into_iter().for_each(&mut add);
                    }
                    let link = |f: &&Field| matches!(f.base, Base::Record(_) | Base::Person);
                    let links = own.iter().flat_map(|d| d.fields.iter().filter(link));
                    let links = links.map(|f| format!("{row}.{}", f.name)).collect();
                    add(Kind::Button {
                        links,
                        asks: action
                            .asks
                            .iter()
                            .map(|name| format!("{row}.{name}"))
                            .collect(),
                        body,
                    });
                }
                Node::If(e, yes, no) => {
                    let mut test = Test {
                        at,
                        around: rules.clone(),
                        rules: self.rules(e),
                        exact: String::new(),
                        looks: vec![],
                    };
                    let start = out.items.len();
                    self.nodes(yes, data, &test.holds(), out);
                    let middle = out.items.len();
                    self.nodes(no, data, &test.fails(), out);
                    let items = &out.items[start..];
                    if items.is_empty() {
                        continue;
                    }
                    let (yes, no) = items.split_at(middle - start);
                    test.exact = format!(
                        "{:?} {:?} {} else {}",
                        test.around,
                        test.rules,
                        exact_of(yes),
                        exact_of(no)
                    );
                    test.looks = items.iter().flat_map(|i| i.looks.clone()).collect();
                    out.tests.push(test);
                }
            }
        }
    }

    fn steps(&mut self, body: &[Stmt]) -> Vec<Step> {
        let mut found = vec![];
        for stmt in body {
            let at = self.next();
            let mut tells = false;
            let mut writes = None;
            let (text, head, parts) = match stmt {
                Stmt::Let(id, e) => {
                    let value = self.expr(e);
                    // Worked out here, and not where it is used: what is in between can change it.
                    let times = self.kept.entry(value.clone()).or_default();
                    *times += 1;
                    self.values.insert(*id, format!("let{times}[{value}]"));
                    (format!("let {value}"), None, vec![])
                }
                Stmt::Assign { field, value, .. } => {
                    let row = self.depth;
                    writes = Some(format!("{row}.{field}"));
                    (format!("{row}.{field}={}", self.expr(value)), None, vec![])
                }
                Stmt::Log(e) => {
                    // Something that is worked out can fail, and stop the button.
                    tells = match self.shown(e) {
                        Kind::Shown(groups) => !groups
                            .iter()
                            .flatten()
                            .any(|v| v.contains([' ', '(', '{', '['])),
                        _ => true,
                    };
                    (format!("log {}", self.expr(e)), None, vec![])
                }
                Stmt::Send(name, values) => {
                    let values: Vec<_> = values.iter().map(|(n, e)| (n, self.expr(e))).collect();
                    (format!("send {name} {values:?}"), None, vec![])
                }
                Stmt::Call(e) => (self.expr(e), None, vec![]),
                Stmt::Remove => (format!("remove {}", self.depth), None, vec![]),
                Stmt::Change {
                    data,
                    alias,
                    filter,
                    body,
                } => {
                    self.row(data, *alias);
                    let rules = filter.as_ref().map(|e| self.rules(e));
                    let body = self.steps(body);
                    self.leave();
                    (
                        String::new(),
                        Some(format!("change {data} {rules:?}")),
                        vec![body],
                    )
                }
                Stmt::RemoveAll {
                    data,
                    alias,
                    filter,
                } => {
                    self.row(data, *alias);
                    let rules = filter.as_ref().map(|e| self.rules(e));
                    self.leave();
                    (format!("remove all {data} {rules:?}"), None, vec![])
                }
                Stmt::Add(data, values) => {
                    let mut values: Vec<_> =
                        values.iter().map(|(n, e)| (n, self.expr(e))).collect();
                    values.sort();
                    (format!("add {data} {values:?}"), None, vec![])
                }
                Stmt::Return(e) => {
                    let value = e.as_ref().map(|e| self.expr(e));
                    (format!("return {value:?}"), None, vec![])
                }
                Stmt::If(e, yes, no) => {
                    let head = format!("if {:?}", self.rules(e));
                    let parts = vec![self.steps(yes), self.steps(no)];
                    (String::new(), Some(head), parts)
                }
            };
            let text = head.as_ref().map_or(text, |head| {
                let part = |part: &Vec<Step>| {
                    let all: Vec<_> = part.iter().map(|s| s.text.as_str()).collect();
                    format!("{{{}}}", all.join(";"))
                };
                head.clone() + &parts.iter().map(part).collect::<String>()
            });
            found.push(Step {
                at,
                text,
                tells,
                writes,
                head,
                parts,
            });
        }
        found
    }
}

struct Proof<'a> {
    /// Everything that the new version gives there, and whether the report says it.
    told: BTreeMap<At, Vec<(&'a Fact, bool)>>,
}

impl<'a> Proof<'a> {
    /// The report tells about all of these that are there, so that one thing never hides another.
    fn says(&self, at: At, actions: &[&str]) -> bool {
        let told = self.told.get(&at).into_iter().flatten();
        let mut told = told
            .filter(|(f, _)| actions.contains(&f.action.as_str()))
            .peekable();
        told.peek().is_some() && told.all(|(_, new)| *new)
    }

    /// The report tells about everything there, except fields that could be read in the row before, or that it
    /// tells about for the whole row.
    fn all(&self, at: At, old: &[Item], rules: &Rules, depth: usize, together: &[&Fact]) -> bool {
        let known = |fact: &Fact| {
            let field = fact.field.trim_start_matches(OUTER);
            let up = (fact.field.len() - field.len()) / OUTER.len();
            let value = format!("row{}@{field}", depth.saturating_sub(up));
            let reads = matches!(fact.action.as_str(), "see" | "download") && fact.how.is_empty();
            let mut there = old.iter().filter(|o| o.rules.is_subset(rules));
            let whole = |f: &&Fact| f.field.split(PLUS).any(|f| f == fact.field);
            reads && (there.any(|o| o.shows(&value)) || together.iter().any(whole))
        };
        let told = self.told.get(&at).into_iter().flatten();
        let mut told = told.peekable();
        told.peek().is_some() && told.all(|(fact, new)| *new || known(fact))
    }

    /// Everything here has to be in the same row in the old version too. `together` is what the report says about
    /// the row as a whole.
    fn level(&self, new: &Level, old: &Level, together: &[&Fact], missing: &mut BTreeSet<At>) {
        // Something that could be taken for it, and has gone away, says which of them this is. How many there are
        // of the same counts too.
        let times = |level: &Level| {
            let mut times: BTreeMap<String, usize> = BTreeMap::new();
            for test in &level.tests {
                *times.entry(test.exact.clone()).or_default() += 1;
            }
            times
        };
        let (before, after) = (times(old), times(new));
        let gone = |t: &&Test| before[&t.exact] > after.get(&t.exact).copied().unwrap_or(0);
        let gone: BTreeSet<_> = old
            .tests
            .iter()
            .filter(gone)
            .flat_map(|t| &t.looks)
            .collect();
        for test in &new.tests {
            let taken = |look: &String| gone.iter().any(|g| alike(g, look));
            let same = || {
                before.get(&test.exact) == after.get(&test.exact) && !test.looks.iter().any(taken)
            };
            let known = |rule: &String| harmless(rule) || visible(rule, old);
            let known = test.rules.iter().all(known) || self.says(test.at, &["filter by"]);
            if !known && !same() && !evident(test, old) {
                missing.insert(test.at);
            }
        }
        for item in &new.items {
            self.item(item, new.depth, &old.items, together, missing);
        }
    }

    fn item(
        &self,
        item: &Item,
        depth: usize,
        old: &[Item],
        together: &[&Fact],
        missing: &mut BTreeSet<At>,
    ) {
        // Not there more often than before.
        let there = |o: &&Item| o.rules.is_subset(&item.rules);
        let mut before = old.iter().filter(there);
        let told = || self.all(item.at, old, &item.rules, depth, together);
        match &item.kind {
            Kind::Fixed => {}
            Kind::Shown(groups) => {
                for group in groups {
                    let same =
                        |o: &Item| matches!(&o.kind, Kind::Shown(all) if all.contains(group));
                    let split = |value: &String| old.iter().filter(there).any(|o| o.shows(value));
                    let known = old.iter().filter(there).any(same) || group.iter().all(split);
                    if !known && !told() {
                        missing.insert(item.at);
                    }
                }
            }
            Kind::Other(what) => {
                let same = |o: &Item| matches!(&o.kind, Kind::Other(before) if before == what);
                if !before.any(same) && !told() {
                    missing.insert(item.at);
                }
            }
            Kind::List(rows) => {
                // The one that leaves the least to explain is the one that it was.
                let mut best = self.rows(item.at, rows, None);
                for before in old {
                    if let Kind::List(o) = &before.kind
                        && o.of == rows.of
                    {
                        let left = self.rows(item.at, rows, Some((o, there(&before))));
                        if left.len() < best.len() {
                            best = left;
                        }
                    }
                }
                missing.extend(best);
            }
            Kind::Button { asks, body, .. } => {
                // As if it was not there before, and then as each one that was.
                let mut best = BTreeSet::new();
                if !asks.is_empty() && !told() {
                    best.insert(item.at);
                }
                self.explained(body, &mut best);
                for before in before {
                    let Kind::Button {
                        asks: o_asks,
                        links,
                        body: o_body,
                    } = &before.kind
                    else {
                        continue;
                    };
                    let mut left = BTreeSet::new();
                    if !asks.is_subset(o_asks) && !told() {
                        left.insert(item.at);
                    }
                    // What was asked for and is not any more was saved before the rest was done, and nothing
                    // could be done without a record to choose.
                    let mut gone = o_asks.difference(asks).peekable();
                    if gone.peek().is_some()
                        && (!body.is_empty() || gone.any(|a| links.contains(a)))
                    {
                        left.insert(item.at);
                    }
                    self.steps(item.at, body, o_body, (true, false), &mut left);
                    if left.len() < best.len() {
                        best = left;
                    }
                }
                missing.extend(best);
            }
        }
    }

    /// What is left to explain when these are the rows of an old list, which was there as often or not.
    fn rows(&self, at: At, rows: &Rows, before: Option<(&Rows, bool)>) -> BTreeSet<At> {
        let mut missing = BTreeSet::new();
        let nothing = Rows {
            of: String::new(),
            rules: Rules::new(),
            search: BTreeSet::new(),
            order: vec![],
            body: Level::default(),
        };
        let old = before.map_or(&nothing, |(old, _)| old);
        let as_many = before.is_some_and(|(o, there)| there && o.rules.is_subset(&rows.rules));
        // Without an order they stand as they were added, which is an order too. One that is backwards also
        // tells which are the same.
        let same = rows.order.iter().zip(&old.order);
        let same = same.take_while(|(a, b)| a == b).count();
        let ordered = rows.order == old.order
            || !(as_many && same == rows.order.len()) && self.says(at, &["sort by"])
            || !as_many && rows.order.is_empty();
        // Fewer to search in tells which of them it was.
        let searched =
            rows.search.is_empty() || rows.search == old.search || self.says(at, &["search in"]);
        if !(as_many || self.says(at, &["list", "download"]))
            || !(rows
                .rules
                .iter()
                .all(|r| old.rules.contains(r) || harmless(r))
                || self.says(at, &["filter by"]))
            || !ordered
            || !searched
        {
            missing.insert(at);
        }
        let together = self.told.get(&at).into_iter().flatten();
        let together = together.filter(|(_, new)| *new).map(|(f, _)| *f);
        let together: Vec<_> = together
            .filter(|f| TOGETHER.contains(&f.action.as_str()))
            .collect();
        // With more rows than before, each thing in them is about more records and has to be told.
        let body = if as_many { &old.body } else { &nothing.body };
        self.level(&rows.body, body, &together, &mut missing);
        missing
    }

    /// All of it is told, each statement for itself.
    fn explained(&self, body: &[Step], missing: &mut BTreeSet<At>) {
        for step in body {
            if step.head.is_some() {
                step.parts.iter().for_each(|p| self.explained(p, missing));
            } else if !silent(&step.text) && !self.all(step.at, &[], &Rules::new(), 0, &[]) {
                missing.insert(step.at);
            }
        }
    }

    /// The statements have to come in the same order as before, except those that are told. `always` is whether
    /// they are done at every press, and `more` whether anything is done after them.
    fn steps(
        &self,
        at: At,
        new: &[Step],
        old: &[Step],
        (always, more): (bool, bool),
        missing: &mut BTreeSet<At>,
    ) {
        // Somebody who gets a message only sometimes knows why.
        let always = always && !old.iter().any(|s| s.text.contains("return "));
        // How many statements that are the same from here on.
        let mut same = vec![vec![0usize; old.len() + 1]; new.len() + 1];
        let alike = |a: &Step, b: &Step| a.text == b.text || a.head.is_some() && a.head == b.head;
        for i in (0..new.len()).rev() {
            for j in (0..old.len()).rev() {
                same[i][j] = if alike(&new[i], &old[j]) {
                    same[i + 1][j + 1] + 1
                } else {
                    same[i + 1][j].max(same[i][j + 1])
                };
            }
        }
        let (mut i, mut j) = (0, 0);
        // Those that came and went since the last pair.
        let (mut came, mut gone): (Vec<&Step>, Vec<&Step>) = (vec![], vec![]);
        loop {
            let pair = i < new.len() && j < old.len() && alike(&new[i], &old[j]);
            if pair || (i == new.len() && j == old.len()) {
                // Without a statement that wrote something, what was there before it is left, and what comes
                // after it can do something else.
                let over =
                    |s: &&Step| s.writes.is_some() && came.iter().any(|n| n.writes == s.writes);
                let last = !pair && !more;
                if !gone.iter().all(|s| s.tells && always || last && over(s)) {
                    missing.insert(new.get(i).map_or(at, |s| s.at));
                }
                came.clear();
                gone.clear();
                if !pair {
                    return;
                }
                if new[i].text != old[j].text {
                    let more = more || i + 1 < new.len();
                    for (a, b) in new[i].parts.iter().zip(&old[j].parts) {
                        self.steps(new[i].at, a, b, (false, more), missing);
                    }
                }
                (i, j) = (i + 1, j + 1);
            } else if j == old.len() || i < new.len() && same[i + 1][j] >= same[i][j + 1] {
                self.explained(&new[i..=i], missing);
                came.push(&new[i]);
                i += 1;
            } else {
                gone.push(&old[j]);
                j += 1;
            }
        }
    }
}

/// The text without its values, since a value can be anything.
fn look_of(e: &Expr) -> String {
    match e {
        Expr::Text(text) => text.clone(),
        Expr::Bin(Op::Add, true, a, b) => look_of(a) + &look_of(b),
        Expr::Rt("join", all) => all.iter().map(look_of).collect(),
        _ => ANY.into(),
    }
}

/// Stands for a value in what something looks like.
const ANY: char = '\u{0}';

fn exact_of(items: &[Item]) -> String {
    let one = |i: &Item| format!("[{:?} {}]", i.rules, i.exact);
    items.iter().map(one).collect()
}

/// Whether one could be taken for the other, since a value can be anything.
fn alike(a: &str, b: &str) -> bool {
    let ends = |text: &str| {
        let (first, last) = (text.find(ANY)?, text.rfind(ANY)?);
        Some((text[..first].to_string(), text[last + 1..].to_string()))
    };
    let both = |(start, end): (String, String), (other, tail): (String, String)| {
        (start.starts_with(&other) || other.starts_with(&start))
            && (end.ends_with(&tail) || tail.ends_with(&end))
    };
    match (ends(a), ends(b)) {
        (None, None) => a == b,
        (Some(a), None) => both(a, (b.into(), b.into())),
        (None, Some(b)) => both((a.into(), a.into()), b),
        (Some(a), Some(b)) => both(a, b),
    }
}

/// Every field in the rule could be read in the same row, always.
fn visible(rule: &str, old: &Level) -> bool {
    let row = |word: &str| word.starts_with("row") && word.contains('.');
    let mut fields = rule
        .split(|c: char| !c.is_alphanumeric() && c != '_' && c != '.' && c != '@')
        .filter(|word| row(word));
    let always = |i: &&Item| i.rules.is_empty();
    let shown = |field: &str| old.items.iter().filter(always).any(|i| i.shows(field));
    // A count, or a value from another moment, is not something that stands there.
    !rule.contains(['{', ',', '[', '?']) && fields.all(shown)
}

/// Something that could not be taken for anything else was there exactly when the rules hold, or exactly when
/// they do not.
fn evident(test: &Test, old: &Level) -> bool {
    let sides = [test.holds(), test.fails()];
    let own =
        |i: &&Item| sides.contains(&i.rules) && matches!(i.kind, Kind::Fixed | Kind::Shown(_));
    old.items.iter().filter(own).any(|item| {
        let others = old
            .items
            .iter()
            .filter(|o| !o.rules.is_empty() && o.rules != item.rules);
        let mut others = others.flat_map(|o| &o.looks);
        let look = &item.looks[0];
        let words = look.split_once(' ').map_or("", |(_, words)| words);
        words.chars().any(|c| c.is_alphanumeric()) && !others.any(|other| alike(look, other))
    })
}

/// A rule without a field says nothing about the data.
fn harmless(rule: &str) -> bool {
    !rule.contains("row") && !rule.contains('{') && !rule.contains(',')
}

/// It does nothing by itself.
fn silent(text: &str) -> bool {
    text.starts_with("let ") || text.starts_with("return ")
}
