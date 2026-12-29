//! Rights at the place where a value is used. A name keeps its sources, so
//! printing, counting and logging the same field are different facts.
use crate::ast::{Base, FoldKind, Op};
use crate::diag::quote;
use crate::ir::{Data, Expr, Field, Node, Order, Program, Receipt, Screen, Stmt};
use crate::report::plain;
use std::collections::{BTreeMap, BTreeSet};

/// Not roles, so they are written like no role can be.
pub const HOLDER: &str = "whoever has a receipt";
pub const APP: &str = "the app";
/// The condition for them, who have no account to compare with.
pub const OWN_RECEIPT: &str = "only own receipt";

/// How the name of a row starts when it is not the current one, once for each list around it. Every text is
/// written as seen from the row where it is used, so two texts are the same only when they mean the same.
pub const OUTER: &str = "outer ";

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct Fact {
    pub who: String,
    pub screen: String,
    pub action: String,
    pub field: String,
    pub conditions: Vec<String>,
    /// For each condition, whether it is about the record of `field`. One about the row around it, or about the
    /// app, says when something can be done but not to which records.
    pub here: Vec<bool>,
    /// What the code makes of the field, when it is not shown or stored as it is.
    pub how: String,
    /// The data of the lists around it. Without a record in each of them there is nothing to see or press.
    pub inside: Vec<String>,
    /// One press does it to every record, and not only to the one that the button stands on.
    pub bulk: bool,
    /// The label of the button that does it, as it is written in the code.
    pub button: String,
    pub line: usize,
    /// Which node or statement on the screen it comes from, counted as in `Screen::lines`.
    pub at: usize,
}

/// A right that no node on a screen gives.
pub const NOWHERE: usize = usize::MAX;

/// The screen as it is called in a `Fact`.
pub fn name(screen: &Screen) -> String {
    if screen.api {
        format!("{API}{}", screen.name)
    } else {
        screen.name.clone()
    }
}

/// Those who see the screen, as they are called in a `Fact`.
pub fn people(program: &Program, screen: &Screen) -> Vec<String> {
    if screen.anyone {
        vec!["anyone".into()]
    } else if program.roles.is_empty() {
        vec!["everyone without login".into()]
    } else {
        screen.who.clone()
    }
}

impl Fact {
    /// No more than the other one allows: the same or more to live up to.
    pub fn within(&self, other: &Fact) -> bool {
        other.conditions.iter().all(|c| self.conditions.contains(c))
            && other.inside.iter().all(|d| self.inside.contains(d))
    }

    /// The same right, in whatever order the conditions are written.
    fn same(&self, other: &Fact) -> bool {
        self.bulk == other.bulk && self.within(other) && other.within(self)
    }

    /// The conditions that decide which records it is about.
    fn on_record(&self) -> BTreeSet<&str> {
        let all = self.conditions.iter().zip(&self.here);
        all.filter(|(_, here)| **here)
            .map(|(c, _)| c.as_str())
            .collect()
    }

    pub fn records(&self) -> String {
        if self.conditions.is_empty() {
            "all".into()
        } else {
            self.conditions.join(" and ")
        }
    }

    pub fn json(&self) -> String {
        let how = if self.how.is_empty() {
            String::new()
        } else {
            format!(r#""how":{},"#, quote(&self.how))
        };
        let inside: Vec<_> = self.inside.iter().map(|d| quote(d)).collect();
        let inside = if inside.is_empty() {
            String::new()
        } else {
            format!(r#""inside":[{}],"#, inside.join(","))
        };
        let bulk = if self.bulk {
            r#""all_at_once":true,"#
        } else {
            ""
        };
        format!(
            r#"{{"who":{},"screen":{},"action":{},"field":{},{how}{inside}{bulk}"records":{},"line":{}}}"#,
            quote(&self.who),
            quote(&self.screen),
            quote(&self.action),
            quote(&self.field),
            quote(&self.records()),
            self.line
        )
    }
}

/// How the action of a step starts: `step "New" to "Accepted"`.
pub const STEP: &str = "step ";

/// Where `invites` lets somebody in. It has a space, so no screen can have the name.
pub const PEOPLE: &str = "people page";

/// How the place of a fact starts when it is an api. A screen that becomes an api with the same
/// name gives the data to somebody else's page, so it has to be told.
pub const API: &str = "api ";

/// What somebody gets to know belongs together, because one row or one line of a file holds it.
pub const TOGETHER: [&str; 2] = ["see together", "download together"];
pub const PLUS: &str = " + ";

/// Between the fields that have to be unique and which records it is about.
pub const UNIQUE_WHERE: &str = " where ";

/// A field that this press has changed already.
pub const CHANGED: &str = "changed(";

/// Only the way to a field, and nothing worked out from it.
pub fn is_path(how: &str) -> bool {
    let how = how.trim_start_matches(OUTER);
    how.chars()
        .all(|c| c.is_alphanumeric() || matches!(c, '_' | '.'))
}

/// Every step as from and to.
pub fn ways((from, to): &(String, Vec<String>)) -> impl Iterator<Item = (&String, &String)> {
    to.iter().map(move |to| (from, to))
}

/// The condition that the person logged in is the one in the field.
pub fn only_own(data: &str, field: &str) -> String {
    format!("only own ({data}.{field} == me)")
}

/// Which rows a text is about, counted outwards: 0 is the current one.
type Rows = BTreeSet<usize>;

/// Seen from a list inside the one where it was written.
fn outwards(text: &mut String, rows: &mut Rows) {
    if !rows.is_empty() {
        text.insert_str(0, OUTER);
        *rows = rows.iter().map(|up| up + 1).collect();
    }
}

#[derive(Clone, Default)]
struct Source {
    rows: Rows,
    /// The ways it is used in the value. An empty text is the field as it is.
    how: BTreeSet<String>,
}

#[derive(Clone, Default)]
struct Value {
    text: String,
    /// The way to it, without what this press has done to it.
    way: String,
    rows: Rows,
    fields: BTreeMap<String, Source>,
    /// The data, when the value is a whole record.
    record: Option<String>,
    /// The text is only the way to a field or a record.
    path: bool,
    /// A link to a record or a person, where 0 is stored for none.
    link: bool,
}

impl Value {
    fn new(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            ..Self::default()
        }
    }
    fn record(data: &str, up: usize) -> Self {
        Self {
            record: Some(data.into()),
            rows: [up].into(),
            path: true,
            way: OUTER.repeat(up) + data,
            ..Self::new(OUTER.repeat(up) + data)
        }
    }
    fn include(&mut self, other: Self) {
        self.rows.extend(other.rows);
        for (field, source) in other.fields {
            let known = self.fields.entry(field).or_default();
            known.rows.extend(source.rows);
            known.how.extend(source.how);
        }
    }
    fn source(&mut self, field: String, rows: Rows) {
        let how = [String::new()].into();
        self.fields.insert(field, Source { rows, how });
    }
    /// The fields can no longer be read from the value, only what `text` says about them.
    fn worked(&mut self) {
        for source in self.fields.values_mut() {
            source.how = [self.text.clone()].into();
        }
    }
    fn outwards(&mut self) {
        if !self.way.is_empty() {
            outwards(&mut self.way, &mut self.rows.clone());
        }
        outwards(&mut self.text, &mut self.rows);
        let fields = std::mem::take(&mut self.fields);
        for (mut field, mut source) in fields {
            // What is made of it is about the same rows.
            let mut how = BTreeSet::new();
            for mut text in source.how {
                if !text.is_empty() {
                    outwards(&mut text, &mut source.rows.clone());
                }
                how.insert(text);
            }
            source.how = how;
            outwards(&mut field, &mut source.rows);
            self.fields.insert(field, source);
        }
    }
}

#[derive(Clone)]
struct Condition {
    text: String,
    rows: Rows,
}

#[derive(Clone, Default)]
struct Context {
    who: Vec<String>,
    screen: String,
    item: String,
    /// How many rows there are, each inside the one before.
    depth: usize,
    aliases: BTreeMap<usize, (String, usize)>,
    locals: BTreeMap<usize, Value>,
    conditions: Vec<Condition>,
    around: Vec<String>,
    bulk: bool,
    button: String,
    line: usize,
    /// Like `Fact::at`. In a function it is still the place that calls it.
    at: Option<usize>,
    called: bool,
}

impl Context {
    /// Inside a list, where everything known until now is about the row around it.
    fn row(&self, data: &str, alias: Option<usize>) -> Self {
        let mut next = self.clone();
        if next.depth > 0 {
            next.around.push(next.item.clone());
        }
        next.depth += 1;
        for condition in &mut next.conditions {
            outwards(&mut condition.text, &mut condition.rows);
        }
        for value in next.locals.values_mut() {
            value.outwards();
        }
        next.on(data, alias);
        next
    }

    fn on(&mut self, data: &str, alias: Option<usize>) {
        self.item = data.into();
        if let Some(id) = alias {
            self.aliases.insert(id, (data.into(), self.depth));
        }
    }

    fn not(&mut self, conditions: &[Condition]) {
        self.conditions.push(Condition {
            text: format!("not ({})", all_of(conditions)),
            rows: conditions.iter().flat_map(|c| c.rows.clone()).collect(),
        });
    }
}

fn all_of(conditions: &[Condition]) -> String {
    let texts: Vec<_> = conditions.iter().map(|c| c.text.as_str()).collect();
    texts.join(" and ")
}

/// About a record that is not there yet, or about no record at all. The conditions only say when.
pub fn fresh(action: &str) -> bool {
    matches!(
        action,
        "add"
            | "send in"
            | "open"
            | "open file"
            | "store openly"
            | "start as"
            | "invite"
            | "set on creation"
            | "choose among all accounts for"
    )
}

struct Walk<'a> {
    program: &'a Program,
    facts: Vec<Fact>,
    budget: usize,
    /// What the button has changed so far: fields, and data that it has added to or removed from.
    written: BTreeSet<String>,
    /// How many nodes and statements the screen has.
    places: usize,
}

type Result<T> = std::result::Result<T, &'static str>;
type Lines<'a> = std::slice::Iter<'a, usize>;

pub fn facts(program: &Program) -> Result<Vec<Fact>> {
    let mut walk = Walk {
        program,
        facts: vec![],
        budget: 16_000_000,
        written: BTreeSet::new(),
        places: 0,
    };
    for screen in &program.screens {
        let ctx = Context {
            who: people(program, screen),
            screen: name(screen),
            line: screen.line,
            ..Context::default()
        };
        walk.fact(&ctx, "open", &screen.name)?;
        walk.places = screen.lines.len();
        let mut lines = screen.lines.iter();
        walk.nodes(ctx, &screen.body, &mut lines)?;
        debug_assert!(lines.next().is_none());
    }
    for data in &program.data {
        if let Some(receipt) = &data.receipt {
            walk.receipt(data, receipt)?;
        }
    }
    for invites in &program.invites {
        let ctx = Context {
            who: vec![invites.role.clone()],
            screen: PEOPLE.into(),
            line: invites.line,
            ..Context::default()
        };
        for role in &invites.may {
            walk.fact(&ctx, "invite", role)?;
        }
    }
    for field in &program.contract.public {
        let (data, name) = field.split_once('.').expect("checked field");
        let stored = walk
            .data(data)
            .fields
            .iter()
            .find(|f| f.name == name)
            .expect("checked field");
        let line = stored.line;
        let ctx = Context {
            who: vec![APP.into()],
            screen: program.app.clone(),
            line,
            ..Context::default()
        };
        let action = if matches!(stored.base, Base::File | Base::Image) {
            "open file"
        } else {
            "store openly"
        };
        walk.fact(&ctx, action, field)?;
    }
    if let Some(space) = &program.space {
        let ctx = Context {
            who: vec!["anyone".into()],
            screen: "new space".into(),
            line: space.line,
            ..Context::default()
        };
        walk.fact(&ctx, "start as", &space.role)?;
        walk.form(&ctx, &space.data)?;
    }
    walk.facts.sort();
    Ok(walk.facts)
}

impl<'a> Walk<'a> {
    // A small acyclic function can call the next function twice at every level.
    // Refuse the whole report instead of dropping facts or expanding without limit.
    fn spend(&mut self, n: usize) -> Result<()> {
        self.budget = self
            .budget
            .checked_sub(n)
            .ok_or("E080: The rights report is too large to compare safely.")?;
        Ok(())
    }

    fn data(&self, name: &str) -> &'a Data {
        self.program
            .data
            .iter()
            .find(|d| d.name == name)
            .expect("checked data")
    }

    /// A link to a record or a person, where 0 is stored for none.
    fn leads(&self, field: &str) -> bool {
        let (data, name) = field.split_once('.').unwrap_or((field, ""));
        let mut all = self.program.data.iter().filter(|d| d.name == data);
        let mut fields = all.next().into_iter().flat_map(|d| &d.fields);
        fields.any(|f| f.name == name && matches!(f.base, Base::Record(_) | Base::Person))
    }

    fn fact(&mut self, c: &Context, action: &str, field: &str) -> Result<()> {
        self.fact_as(c, action, field, "", &[0].into())
    }

    fn fact_as(
        &mut self,
        c: &Context,
        action: &str,
        field: &str,
        how: &str,
        rows: &Rows,
    ) -> Result<()> {
        let conditions: Vec<_> = c.conditions.iter().map(|c| c.text.clone()).collect();
        let about = |c: &Condition| !fresh(action) && !c.rows.is_disjoint(rows);
        let here: Vec<_> = c.conditions.iter().map(about).collect();
        let mut inside = c.around.clone();
        // Something that is not about the row needs the row to be there too.
        if c.depth > 0 && (fresh(action) || field.starts_with('"')) {
            inside.push(c.item.clone());
        }
        // Whoever finds one knows that there is one.
        let root = field.trim_start_matches(OUTER).split('.').next();
        inside.retain(|data| fresh(action) || Some(data.as_str()) != root);
        for who in &c.who {
            self.spend(
                128 + action.len()
                    + field.len()
                    + how.len()
                    + conditions.iter().map(String::len).sum::<usize>(),
            )?;
            self.facts.push(Fact {
                who: who.clone(),
                screen: c.screen.clone(),
                action: action.into(),
                field: field.into(),
                conditions: conditions.clone(),
                here: here.clone(),
                how: how.into(),
                inside: inside.clone(),
                bulk: c.bulk,
                button: c.button.clone(),
                line: c.line,
                at: c.at.unwrap_or(NOWHERE),
            });
        }
        Ok(())
    }

    fn read(&mut self, c: &Context, action: &str, v: &Value) -> Result<()> {
        for (field, source) in &v.fields {
            // What these are tested for is told as a condition, or with the rule that is saved.
            let tested = matches!(action, "filter by" | "check");
            for how in source.how.iter().take(if tested { 1 } else { usize::MAX }) {
                let how = if tested { "" } else { how };
                self.fact_as(c, action, field, how, &source.rows)?;
            }
        }
        Ok(())
    }

    /// The field that says whose the current record is, when the person logged in has to be that one.
    fn own<'e>(&self, c: &Context, e: &'e Expr) -> Option<&'e str> {
        let owner = |x: &'e Expr| -> Option<&'e str> {
            let Expr::Field(base, name) = x else {
                return None;
            };
            let here = match base.as_ref() {
                Expr::Item => true,
                Expr::Alias(id) => c.aliases[id].1 == c.depth,
                _ => false,
            };
            let written = self.written.contains(&format!("{}.{name}", c.item));
            if !here || c.item.is_empty() || written {
                return None;
            }
            let changed = &self.program.changed;
            let mut fields = self.data(&c.item).fields.iter();
            // A Person is always the account. A stored name only counts when nobody can write another.
            let own = fields.any(|f| {
                f.name == *name
                    && (f.base == Base::Person
                        || matches!(f.default, Some(Expr::Rt("me", _)))
                            && !changed.contains(&(c.item.clone(), name.clone())))
            });
            own.then_some(name.as_str())
        };
        let me = |x: &Expr| matches!(x, Expr::Rt("me" | "self", _));
        let Expr::Bin(Op::Eq, _, l, r) = e else {
            return None;
        };
        if me(r) {
            owner(l)
        } else {
            owner(r).filter(|_| me(l))
        }
    }

    /// Everything that is tested holds together, so the order it is written in makes no difference.
    fn restrict(&mut self, c: &mut Context, e: &Expr) -> Result<()> {
        fn parts<'e>(e: &'e Expr, found: &mut Vec<&'e Expr>) {
            if let Expr::Bin(Op::And, _, a, b) = e {
                parts(a, found);
                parts(b, found);
            } else {
                found.push(e);
            }
        }
        let mut all = vec![];
        parts(e, &mut all);
        let around = c.clone();
        let mut tested = vec![];
        for e in all {
            let v = self.expr(&around, e)?;
            // That a record is one's own tells nothing about anybody else.
            let own = self.own(&around, e).map(|name| only_own(&c.item, name));
            c.conditions.push(Condition {
                text: own.clone().unwrap_or_else(|| v.text.clone()),
                rows: v.rows.clone(),
            });
            if own.is_none() {
                tested.push(v);
            }
        }
        for v in tested {
            self.read(c, "filter by", &v)?;
        }
        Ok(())
    }

    fn rows(
        &mut self,
        c: &Context,
        data: &str,
        alias: Option<usize>,
        filter: Option<&Expr>,
    ) -> Result<Context> {
        let mut row = c.row(data, alias);
        if let Some(e) = filter {
            self.restrict(&mut row, e)?;
        }
        Ok(row)
    }

    fn expr(&mut self, c: &Context, e: &Expr) -> Result<Value> {
        self.spend(64)?;
        let value = match e {
            Expr::Text(s) => Value::new(quote(s)),
            Expr::Int(n) => Value::new(n.to_string()),
            Expr::Decimal(n, scale) => Value::new(decimal(*n, usize::from(*scale))),
            Expr::Bool(b) => Value::new(b.to_string()),
            Expr::Item => Value::record(&c.item, 0),
            Expr::Alias(id) => {
                let (data, depth) = &c.aliases[id];
                Value::record(data, c.depth - depth)
            }
            Expr::Local(id) => c.locals[id].clone(),
            Expr::Field(base, name) => {
                let mut v = self.expr(c, base)?;
                let data = v
                    .record
                    .take()
                    .ok_or("E081: Cannot resolve the source of a record.")?;
                let target = format!("{data}.{name}");
                if v.way.is_empty() {
                    v.way.clone_from(&v.text);
                }
                if name != "_id" {
                    v.text.push_str(&format!(".{name}"));
                    v.way.push_str(&format!(".{name}"));
                    v.link = self.leads(&target);
                }
                // Any change can decide who has a place, also one of how many there are.
                let place =
                    matches!(name.as_str(), "placed" | "waiting") && !self.written.is_empty();
                let written = place || self.written.contains(&target);
                if written {
                    v.text = format!("{CHANGED}{})", v.text);
                }
                let rows = v.rows.clone();
                v.source(v.way.clone(), rows);
                if !v.path || written {
                    v.worked();
                }
                v
            }
            Expr::Mask(a) | Expr::Not(a) | Expr::Neg(a) => {
                let mut v = self.expr(c, a)?;
                let op = if matches!(e, Expr::Mask(_)) {
                    "mask"
                } else if matches!(e, Expr::Not(_)) {
                    "not"
                } else {
                    "-"
                };
                if op == "mask" {
                    self.read(c, "see masked", &v)?;
                    v.fields.clear();
                }
                v.text = format!("{op}({})", v.text);
                (v.path, v.link) = (false, false);
                v.worked();
                v
            }
            Expr::Bin(op, text, l, r) => {
                let joined = *text && *op == Op::Add;
                let op = match op {
                    Op::Or => "or",
                    Op::And => "and",
                    Op::Eq => "==",
                    Op::Ne => "!=",
                    Op::Lt => "<",
                    Op::Le => "<=",
                    Op::Gt => ">",
                    Op::Ge => ">=",
                    Op::Add => "+",
                    Op::Sub => "-",
                    Op::Mul => "*",
                    Op::Div => "/",
                    Op::Rem => "%",
                    Op::Has => "has",
                };
                let mut a = self.expr(c, l)?;
                let mut b = self.expr(c, r)?;
                for (side, link) in [(&mut a.text, b.link), (&mut b.text, a.link)] {
                    if side == "0" && link {
                        *side = "none".into();
                    }
                }
                let mut v = Value::new(format!("({} {op} {})", a.text, b.text));
                v.include(a);
                v.include(b);
                if !joined {
                    v.worked();
                }
                v
            }
            Expr::Rt(name, args) => {
                let mut v = Value::default();
                let mut parts = vec![];
                // One value that is only written in another way.
                let same = matches!(
                    *name,
                    "get" | "person" | "decimal" | "apiDecimal" | "choices" | "apiChoices"
                );
                for arg in args {
                    let part = self.expr(c, arg)?;
                    parts.push(part.text.clone());
                    v.path |= same && part.path;
                    if same && !part.way.is_empty() {
                        v.way.clone_from(&part.way);
                    }
                    v.link |= same && part.link;
                    v.include(part);
                }
                let sign = match *name {
                    "before" => "<",
                    "until" => "<=",
                    "later" | "clock" => "+",
                    "days" | "minutes" => "-",
                    "divide" | "divRound" => "/",
                    "rest" => "%",
                    "hasText" | "hasChoice" => "has",
                    _ => "",
                };
                v.text = if let ([a, b], false) = (parts.as_slice(), sign.is_empty()) {
                    format!("({a} {sign} {b})")
                } else if *name == "self" {
                    "me".into()
                } else if let ("person" | "choices" | "apiChoices", [who]) =
                    (*name, parts.as_slice())
                {
                    who.clone()
                } else if let ("decimal" | "apiDecimal", [val, _]) = (*name, parts.as_slice()) {
                    val.clone()
                } else if let ("choiceCount", [val]) = (*name, parts.as_slice()) {
                    format!("length({val})")
                } else if let ("round", [val, _, to]) = (*name, parts.as_slice()) {
                    format!("round({val}, {to})")
                } else if args.is_empty() {
                    name.to_string()
                } else {
                    format!("{name}({})", parts.join(", "))
                };
                if let ("get", [Expr::Text(data), _], [_, link]) =
                    (*name, args.as_slice(), parts.as_slice())
                {
                    v.record = Some(data.clone());
                    v.text.clone_from(link);
                    if v.way.is_empty() {
                        v.way.clone_from(link);
                    }
                }
                if !same && *name != "join" {
                    v.worked();
                }
                v
            }
            Expr::Call(id, args) => {
                let f = &self.program.funcs[*id];
                let mut call = c.clone();
                call.locals.clear();
                call.called = true;
                for (slot, arg) in f.params.iter().zip(args) {
                    call.locals.insert(*slot, self.expr(c, arg)?);
                }
                let mut returns = Value::default();
                self.block(call, &f.body, &mut f.lines.iter(), &mut returns)?;
                returns.text = format!("{}({})", f.name, returns.text);
                (returns.path, returns.link) = (false, false);
                returns.way.clear();
                // What comes out can depend on more than the value itself.
                if f.body.iter().any(|s| matches!(s, Stmt::If(..))) {
                    returns.worked();
                }
                if !returns.fields.is_empty() {
                    self.fact(c, "calculate", &returns.text)?;
                }
                returns
            }
            Expr::Fold {
                kind,
                data,
                value,
                filter,
                other,
                ..
            } => {
                let row = self.rows(c, data, None, filter.as_deref())?;
                let mut v = Value::default();
                let name = match kind {
                    FoldKind::Count => "count",
                    FoldKind::Sum => "sum",
                    FoldKind::Least => "least",
                    FoldKind::Most => "most",
                    FoldKind::Average => "average",
                };
                if let Some(e) = value {
                    v = self.expr(&row, e)?;
                    self.read(&row, name, &v)?;
                } else {
                    self.fact(&row, "count", data)?;
                }
                let conditions = &row.conditions[c.conditions.len()..];
                let mut expression = if value.is_some() {
                    v.text
                } else {
                    data.clone()
                };
                if !conditions.is_empty() {
                    expression.push_str(&format!(" where {}", all_of(conditions)));
                }
                // The rows around the records that are counted.
                let mut rows: Rows = v.rows;
                rows.extend(conditions.iter().flat_map(|c| c.rows.clone()));
                rows = rows.iter().filter_map(|up| up.checked_sub(1)).collect();
                let mut v = Value::new(format!("{name}({expression})"));
                if self.written.contains(data) {
                    v.text = format!("{CHANGED}{})", v.text);
                }
                v.rows = rows;
                if let Some(fallback) = other {
                    let fb = self.expr(c, fallback)?;
                    v.text.push_str(&format!(" else {}", fb.text));
                    v.include(fb);
                }
                let rows = v.rows.clone();
                v.source(v.text.clone(), rows);
                v
            }
        };
        self.spend(value.text.len())?;
        Ok(value)
    }

    fn nodes(&mut self, mut c: Context, nodes: &[Node], lines: &mut Lines) -> Result<()> {
        for node in nodes {
            c.at = Some(self.places - lines.len());
            c.line = *lines.next().expect("checked node");
            // The name and what it names share a line.
            let node = match node {
                Node::Named(_, inner) => inner,
                other => other,
            };
            match node {
                Node::Named(..) => unreachable!("a name never holds a name"),
                Node::Heading(e)
                | Node::Text(e)
                | Node::Warning(e)
                | Node::Value(e, ..)
                | Node::Open(_, e)
                | Node::Link(_, e) => {
                    let v = self.expr(&c, e)?;
                    self.read(&c, "see", &v)?;
                    if matches!(node, Node::Link("map", _)) {
                        self.read(&c, "send to map", &v)?;
                    }
                }
                Node::File(_, e, ..) => {
                    let v = self.expr(&c, e)?;
                    self.read(&c, "download file", &v)?;
                }
                Node::Print(_) => {} // Prints only what is already visible.
                Node::History(data, field, person) => {
                    let target = format!("{data}.{field}");
                    self.fact(&c, "see history of", &target)?;
                    if *person {
                        self.fact(&c, "see who took steps in", &target)?;
                    }
                }
                Node::Let(id, e) => {
                    c.locals.insert(*id, self.expr(&c, e)?);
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
                    let row = self.rows(&c, data, *alias, filter.as_ref())?;
                    self.fact(&row, "list", data)?;
                    self.order(&row, data, order)?;
                    for column in search.iter().flat_map(|s| &s.columns) {
                        let v = self.expr(&row, &column.value)?;
                        self.read(&row, "search in", &v)?;
                    }
                    let start = self.facts.len();
                    self.nodes(row.clone(), body, lines)?;
                    let seen = self.facts[start..].iter().filter(|f| {
                        f.action == "see"
                            && f.inside == row.around
                            && f.button.is_empty()
                            && Some(&f.who) == row.who.first()
                    });
                    let seen: BTreeSet<_> = seen.map(|f| f.field.clone()).collect();
                    self.together(&row, TOGETHER[0], &seen)?;
                }
                Node::Form { data, .. } => self.form(&c, data)?,
                Node::Export(_, id) => {
                    let export = &self.program.exports[*id];
                    let mut button = c.clone();
                    if !export.who.is_empty() {
                        button.who.clone_from(&export.who);
                    }
                    let filter = export.filter.as_ref();
                    let row = self.rows(&button, &export.data, export.alias, filter)?;
                    self.order(&row, &export.data, &export.order)?;
                    let mut held = BTreeSet::new();
                    for column in &export.columns {
                        let v = self.expr(&row, &column.value)?;
                        self.read(&row, "download", &v)?;
                        held.extend(v.fields.into_keys());
                    }
                    self.together(&row, TOGETHER[1], &held)?;
                }
                Node::Button(e, id, _) => {
                    let action = &self.program.actions[*id];
                    let mut button = c.clone();
                    if !action.who.is_empty() {
                        button.who.clone_from(&action.who);
                    }
                    let label = self.expr(&button, e)?;
                    self.read(&button, "see", &label)?;
                    button.button.clone_from(&label.text);
                    for name in &action.asks {
                        let data = self.data(&c.item);
                        let field = data
                            .fields
                            .iter()
                            .find(|f| f.name == *name)
                            .expect("checked ask");
                        if !matches!(field.base, Base::File | Base::Image) {
                            self.fact(&button, "see", &format!("{}.{}", data.name, name))?;
                        }
                        self.input(&button, data, field, "change")?;
                        for (from, to) in field.steps.iter().flat_map(ways) {
                            self.step(&button, &format!("{}.{name}", data.name), from, to)?;
                        }
                        self.rules(&button, data, Some(name))?;
                    }
                    // What is typed in is there before the rest is done.
                    let asked = action.asks.iter().map(|name| format!("{}.{name}", c.item));
                    self.written = asked.collect();
                    // IR action guards and lets repeat the enclosing nodes, already in c.
                    self.block(button.clone(), &action.body, lines, &mut Value::default())?;
                    self.written.clear();
                }
                Node::If(e, yes, no) => {
                    let mut then = c.clone();
                    self.restrict(&mut then, e)?;
                    let mut other = c.clone();
                    other.not(&then.conditions[c.conditions.len()..]);
                    self.nodes(then, yes, lines)?;
                    self.nodes(other, no, lines)?;
                }
            }
        }
        Ok(())
    }

    fn step(&mut self, c: &Context, field: &str, from: &str, to: &str) -> Result<()> {
        let action = format!("{STEP}{} to {}", quote(from), quote(to));
        self.fact(c, &action, field)
    }

    fn order(&mut self, row: &Context, data: &str, order: &[Order]) -> Result<()> {
        // One that comes later only decides between those that are the same in the ones before.
        let mut first = vec![];
        for by in order {
            let field = format!("{data}.{}", by.field);
            self.fact_as(row, "sort by", &field, &first.join(", "), &[0].into())?;
            first.push(field);
        }
        Ok(())
    }

    fn together(&mut self, row: &Context, action: &str, fields: &BTreeSet<String>) -> Result<()> {
        if fields.len() < 2 {
            return Ok(());
        }
        let fields: Vec<_> = fields.iter().map(String::as_str).collect();
        self.fact(row, action, &fields.join(PLUS))
    }

    fn form(&mut self, c: &Context, name: &str) -> Result<()> {
        let data = self.data(name);
        self.fact(c, "add", name)?;
        for field in &data.fields {
            if field.default.is_none() {
                self.input(c, data, field, "send in")?;
            }
        }
        self.starts(c, name, |_| false)?;
        self.rules(c, data, None)
    }

    /// What nobody types in, except those that are `given`.
    fn starts(&mut self, c: &Context, name: &str, given: impl Fn(&str) -> bool) -> Result<()> {
        for field in &self.data(name).fields {
            let Some(e) = field.default.as_ref().filter(|_| !given(&field.name)) else {
                continue;
            };
            let target = format!("{name}.{}", field.name);
            let mut v = self.expr(c, e)?;
            if v.text == "0" && self.leads(&target) {
                v.text = "none".into();
            }
            self.fact(c, "set on creation", &format!("{target} = {}", v.text))?;
        }
        Ok(())
    }

    /// Somebody without an account and what they sent, which is all that their code leads to.
    fn receipt(&mut self, data: &'a Data, receipt: &Receipt) -> Result<()> {
        let c = Context {
            who: vec![HOLDER.into()],
            screen: "receipt".into(),
            line: receipt.line,
            conditions: vec![Condition {
                text: OWN_RECEIPT.into(),
                rows: [0].into(),
            }],
            ..Context::default()
        };
        for field in data.sent() {
            let action = if matches!(field.base, Base::File | Base::Image) {
                "download file"
            } else {
                "see"
            };
            self.fact(&c, action, &format!("{}.{}", data.name, field.name))?;
        }
        for name in &receipt.changes {
            self.fact(&c, "change", &format!("{}.{name}", data.name))?;
            self.rules(&c, data, Some(name))?;
        }
        if receipt.cancel {
            self.fact(&c, "remove", &data.name)?;
        }
        Ok(())
    }

    fn input(&mut self, c: &Context, data: &Data, field: &Field, action: &str) -> Result<()> {
        let target = format!("{}.{}", data.name, field.name);
        self.fact(c, action, &target)?;
        if matches!(field.base, Base::File | Base::Image) {
            self.fact(
                c,
                if field.base == Base::Image {
                    "upload image"
                } else {
                    "upload file"
                },
                &target,
            )?;
        }
        if let Base::Record(link) = &field.base {
            let row = self.rows(c, link, None, field.filter.as_ref())?;
            let source = self.data(link);
            if let Some(e) = &source.shown {
                let v = self.expr(&row, e)?;
                self.read(&row, "see", &v)?;
            } else {
                self.fact(&row, "see", &format!("{link}.{}", source.fields[0].name))?;
            }
            self.fact(&row, &format!("choose for {target}"), link)?;
        }
        if field.base == Base::Person {
            self.fact(c, "choose among all accounts for", &target)?;
        }
        Ok(())
    }

    fn rules(&mut self, c: &Context, data: &Data, changed: Option<&str>) -> Result<()> {
        // What is changed is the current row already. What is added is a record of its own.
        let mut row = c.clone();
        if changed.is_some() {
            row.on(&data.name, data.alias);
        } else {
            row = c.row(&data.name, data.alias);
        }
        // Who can do it is told by what they do, so only the rules are left here.
        let mut save = row.clone();
        save.line = c.line;
        save.conditions.clear();
        save.around.clear();
        let target = changed.map_or_else(
            || data.name.clone(),
            |field| format!("{}.{field}", data.name),
        );
        for rule in &data.rules {
            if changed.is_some_and(|s| !rule.fields.iter().any(|f| f == s)) {
                continue;
            }
            row.line = rule.line;
            let mut check = String::new();
            let mut rows: Rows = [0].into();
            if let Some(e) = &rule.test {
                let v = self.expr(&row, e)?;
                self.read(&row, "check", &v)?;
                check = v.text;
                rows.extend(v.rows);
            }
            if !rule.unique.is_empty() {
                for name in &rule.unique {
                    self.fact(
                        &row,
                        "check uniqueness of",
                        &format!("{}.{name}", data.name),
                    )?;
                }
                check = if check.is_empty() {
                    format!("unique {}", rule.unique.join(", "))
                } else {
                    format!("unique {}{UNIQUE_WHERE}{check}", rule.unique.join(", "))
                };
            }
            save.conditions.push(Condition { text: check, rows });
        }
        // Keep the unconditional case too, so dropping the last rule widens a save.
        self.fact(&save, "save", &target)
    }

    fn write(&mut self, c: &Context, data: &str, name: &str, e: &Expr, action: &str) -> Result<()> {
        let target = format!("{data}.{name}");
        let mut v = self.expr(c, e)?;
        if v.fields.is_empty() {
            // Always the same value, so which one it is matters.
            if v.text == "0" && self.leads(&target) {
                v.text = "none".into();
            }
            let action = if action == "add" {
                "set on creation"
            } else {
                "set"
            };
            return self.fact(c, action, &format!("{target} = {}", v.text));
        }
        // Without what it is made of it would be the same as typing in anything.
        self.fact_as(c, action, &target, &v.text, &[0].into())?;
        // A new record is another one, so its field is never the source.
        v.fields
            .retain(|field, _| action == "add" || *field != target);
        self.read(c, &format!("move to {target}"), &v)
    }

    /// Gives the conditions of each `return` in it, since what comes after is not done then.
    fn block(
        &mut self,
        mut c: Context,
        body: &[Stmt],
        lines: &mut Lines,
        returns: &mut Value,
    ) -> Result<Vec<Vec<Condition>>> {
        let base = c.conditions.len();
        let mut exits = vec![];
        for stmt in body {
            if !c.called {
                c.at = Some(self.places - lines.len());
            }
            c.line = *lines.next().expect("checked statement");
            match stmt {
                Stmt::Let(id, e) => {
                    c.locals.insert(*id, self.expr(&c, e)?);
                }
                Stmt::Assign {
                    field: name,
                    value: e,
                    from,
                    ..
                } => {
                    self.write(&c, &c.item, name, e, "change")?;
                    if let Expr::Text(to) = e {
                        for from in from {
                            self.step(&c, &format!("{}.{name}", c.item), from, to)?;
                        }
                    }
                    self.rules(&c, self.data(&c.item), Some(name))?;
                    self.written.insert(format!("{}.{name}", c.item));
                }
                Stmt::Send(name, values) => {
                    let receiver = self
                        .program
                        .contract
                        .receivers
                        .iter()
                        .find(|r| &r.name.text == name)
                        .expect("checked receiver");
                    for (field, e) in values {
                        let action = format!("send to {name}.{field} ({})", plain(&receiver.label));
                        let v = self.expr(&c, e)?;
                        if v.fields.is_empty() {
                            self.fact(&c, &action, &v.text)?;
                        }
                        self.read(&c, &action, &v)?;
                    }
                }
                Stmt::Log(e) => {
                    let v = self.expr(&c, e)?;
                    if v.fields.is_empty() {
                        self.fact(&c, "log", &v.text)?;
                    }
                    self.read(&c, "log", &v)?;
                }
                Stmt::Call(e) => {
                    self.expr(&c, e)?;
                }
                Stmt::Remove => {
                    self.fact(&c, "remove", &c.item)?;
                    self.written.insert(c.item.clone());
                }
                Stmt::Change {
                    data,
                    alias,
                    filter,
                    body,
                } => {
                    let mut row = self.rows(&c, data, *alias, filter.as_ref())?;
                    row.bulk = true;
                    self.block(row, body, lines, returns)?;
                }
                Stmt::RemoveAll {
                    data,
                    alias,
                    filter,
                } => {
                    let mut row = self.rows(&c, data, *alias, filter.as_ref())?;
                    row.bulk = true;
                    self.fact(&row, "remove", data)?;
                    self.written.insert(data.clone());
                }
                Stmt::Add(data, values) => {
                    self.fact(&c, "add", data)?;
                    for (name, e) in values {
                        self.write(&c, data, name, e, "add")?;
                    }
                    self.starts(&c, data, |name| values.iter().any(|(n, _)| n == name))?;
                    self.rules(&c, self.data(data), None)?;
                    self.written.insert(data.clone());
                }
                Stmt::Return(None) => {
                    exits.push(c.conditions[base..].to_vec());
                }
                Stmt::Return(Some(e)) => {
                    let v = self.expr(&c, e)?;
                    returns.text.push_str(&format!("return {} ", v.text));
                    returns.record.clone_from(&v.record);
                    returns.include(v);
                    exits.push(c.conditions[base..].to_vec());
                }
                Stmt::If(e, yes, no) => {
                    let mut then = c.clone();
                    self.restrict(&mut then, e)?;
                    let tested = then.conditions[c.conditions.len()..].to_vec();
                    let mut other = c.clone();
                    other.not(&tested);
                    let otherwise = other.conditions[c.conditions.len()..].to_vec();
                    let cond = all_of(&tested);
                    returns.text.push_str(&format!("if {cond} {{"));
                    // Only one of the two is done, and after that either can have been.
                    let before = self.written.clone();
                    let first = self.block(then, yes, lines, returns)?;
                    let written = std::mem::replace(&mut self.written, before);
                    returns.text.push_str("} else {");
                    let second = self.block(other, no, lines, returns)?;
                    self.written.extend(written);
                    returns.text.push('}');
                    let first = first.into_iter().map(|left| [&tested[..], &left].concat());
                    let second = second
                        .into_iter()
                        .map(|left| [&otherwise[..], &left].concat());
                    let around = c.conditions[base..].to_vec();
                    for left in first.chain(second) {
                        exits.push([&around[..], &left].concat());
                        c.not(&left);
                    }
                }
            }
        }
        Ok(exits)
    }
}

#[derive(Debug)]
pub struct Change<'a> {
    pub kind: &'static str,
    pub fact: &'a Fact,
    pub before: Option<&'a Fact>,
    /// The same right in other places, for what comes or goes: in the old version for something new, and in the
    /// new version for something that is gone. Without them "can no longer see" could be false.
    pub others: Vec<&'a Fact>,
}

impl Change<'_> {
    /// Something new that the same people could do as much of somewhere else.
    pub fn repeated(&self) -> bool {
        let wide = |f: &&Fact| self.fact.within(f);
        self.kind == "MORE" && self.before.is_none() && self.others.iter().any(wide)
    }

    /// It only shows something, which is more when it stands next to something else.
    pub fn reads(&self) -> bool {
        let reads = [
            "see",
            "list",
            "download",
            "download file",
            "count",
            "sum",
            "least",
            "most",
            "average",
            "filter by",
            "sort by",
            "search in",
            "calculate",
        ];
        reads.contains(&self.fact.action.as_str())
    }
}

/// Drawn by Skimra, or given to a page that somebody else has made. Whoever sees a field as it is can work out
/// anything from it, but not the other way around.
fn same_right(fact: &Fact, other: &Fact) -> bool {
    fact.who == other.who
        && fact.action == other.action
        && fact.field == other.field
        && (fact.how == other.how || other.how.is_empty())
        && (other.bulk || !fact.bulk)
        && fact.screen.starts_with(API) == other.screen.starts_with(API)
}

pub fn compare<'a>(old: &'a [Fact], new: &'a [Fact]) -> Vec<Change<'a>> {
    // Cancel equal occurrences before pairing changed conditions. Another list
    // on the same screen may already have exactly the new condition.
    let mut groups = BTreeMap::new();
    // Without steps every change was allowed, and "change" tells about that. `report::notes` tells the rest.
    let stepped = |facts: &'a [Fact]| -> BTreeSet<&str> {
        let steps = facts.iter().filter(|f| f.action.starts_with(STEP));
        steps.map(|f| f.field.as_str()).collect()
    };
    let (before, after) = (stepped(old), stepped(new));
    for (side, facts) in [old, new].into_iter().enumerate() {
        for f in facts {
            if TOGETHER.contains(&f.action.as_str()) {
                continue;
            }
            let both = before.contains(f.field.as_str()) && after.contains(f.field.as_str());
            if f.action.starts_with(STEP) && !both {
                continue;
            }
            let key = (&f.who, &f.screen, &f.action, &f.field, &f.how);
            let pair = groups.entry(key).or_insert_with(|| [vec![], vec![]]);
            pair[side].push(f);
        }
    }
    let others =
        |all: &'a [Fact], fact: &Fact| all.iter().filter(|f| same_right(fact, f)).collect();
    let mut changes = vec![];
    for [mut left, right] in groups.into_values() {
        let mut added = vec![];
        for f in right {
            if let Some(i) = left.iter().position(|g| g.same(f)) {
                left.remove(i);
            } else {
                added.push(f);
            }
        }
        for f in added {
            // One that has the same conditions and more, so that a wider list is told as more.
            let near = left.iter().position(|g| g.within(f));
            let near = near.or_else(|| left.iter().position(|g| f.within(g)));
            let before = match near {
                Some(i) => Some(left.remove(i)),
                None => left.pop(),
            };
            let wider = |g: &Fact| g.screen == f.screen && same_right(f, g) && f.within(g);
            // Another place on the screen gave as much already, so the one that changed says nothing about what is new.
            let known = f.action != "save" && !f.action.starts_with(STEP) && old.iter().any(wider);
            let before = before.filter(|g| !known || f.within(g));
            let kind = if let Some(previous) = before {
                // Fewer conditions on the records themselves let in more of them, whatever is said about when.
                let (a, b) = (previous.on_record(), f.on_record());
                if f.bulk != previous.bulk && (f.bulk || f.within(previous)) {
                    if f.bulk { "MORE" } else { "LESS" }
                } else if previous.within(f) || (b.is_subset(&a) && b != a) {
                    "MORE"
                } else if f.within(previous) {
                    "LESS"
                } else {
                    "CHANGED"
                }
            } else {
                "MORE"
            };
            changes.push(Change {
                kind,
                fact: f,
                before,
                others: match before {
                    Some(_) => vec![],
                    None => others(old, f),
                },
            });
        }
        for f in left {
            changes.push(Change {
                kind: "LESS",
                fact: f,
                before: None,
                others: others(new, f),
            });
        }
    }
    let more = joined(old, new, &changes);
    changes.extend(more);
    changes
}

/// What is news to somebody because it stands together, when each part of it could be seen before.
fn joined<'a>(old: &'a [Fact], new: &'a [Fact], changes: &[Change]) -> Vec<Change<'a>> {
    let parts = |f: &'a Fact| -> BTreeSet<&str> { f.field.split(PLUS).collect() };
    let mut found = vec![];
    for f in new.iter().filter(|f| TOGETHER.contains(&f.action.as_str())) {
        // These are told already, and they are new also by themselves.
        let told = |field: &str| {
            changes.iter().any(|c| {
                let (g, wider) = (c.fact, |o: &&Fact| c.fact.within(o));
                c.kind != "LESS"
                    && (c.before.is_some() || !c.others.iter().any(wider))
                    && (&g.who, &g.screen, g.field.as_str()) == (&f.who, &f.screen, field)
                    && f.action.starts_with(&g.action)
            })
        };
        let new_ones: BTreeSet<_> = parts(f).into_iter().filter(|p| told(p)).collect();
        let rest = &parts(f) - &new_ones;
        let before = old.iter().filter(|g| same_kind(f, g));
        let covered = before
            .filter(|g| f.within(g))
            .any(|g| rest.is_subset(&parts(g)));
        if rest.len() > 1 && !covered {
            found.push(Change {
                kind: "MORE",
                fact: f,
                before: None,
                others: vec![],
            });
        }
    }
    found
}

fn same_kind(fact: &Fact, other: &Fact) -> bool {
    fact.who == other.who
        && fact.action == other.action
        && fact.screen.starts_with(API) == other.screen.starts_with(API)
}

/// Who can do what, for `skimra contract`.
pub fn table(facts: &[Fact]) -> String {
    let mut rows = BTreeMap::new();
    for f in facts {
        // In the short table omit duplicate summaries of unconstrained saves
        // and calculations whose inputs are listed beside them.
        if (f.action == "save" && f.conditions.is_empty())
            || matches!(f.action.as_str(), "calculate" | "open")
            || TOGETHER.contains(&f.action.as_str())
        {
            continue;
        }
        let written = matches!(f.action.as_str(), "change" | "add");
        let how = if f.how.is_empty() || written && is_path(&f.how) {
            String::new()
        } else if f.action == "sort by" {
            format!(" after {}", f.how)
        } else {
            format!(" as {}", f.how)
        };
        rows.entry((&f.who, &f.screen, &f.action, how, f.records()))
            .or_insert_with(BTreeSet::new)
            .insert(f.field.as_str());
    }
    let mut out = String::new();
    for ((who, screen, action, how, records), fields) in rows {
        let fields = fields.into_iter().collect::<Vec<_>>().join(", ");
        out += &format!(
            "  {who} | {screen} | {action} {}{} | {}\n",
            plain(&fields),
            plain(&how),
            plain(&records)
        );
    }
    out
}

/// Decimals are kept as whole numbers.
fn decimal(value: i64, scale: usize) -> String {
    let digits = value.unsigned_abs().to_string();
    let padded = format!("{digits:0>width$}", width = scale + 1);
    let (whole, part) = padded.split_at(padded.len() - scale);
    let sign = if value < 0 { "-" } else { "" };
    let dot = if scale > 0 { "." } else { "" };
    format!("{sign}{whole}{dot}{part}")
}
