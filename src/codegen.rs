//! Intermediate form -> JavaScript. The result is the body of a function that receives `rt`.
use std::collections::{BTreeMap, BTreeSet};

use crate::api;
use crate::ast::{Base, FoldKind, Op};
use crate::diag::quote;
use crate::ir::*;

pub fn program(p: &Program) -> String {
    let mut indexes: BTreeMap<&str, BTreeSet<String>> = BTreeMap::new();
    for data in &p.data {
        for field in &data.fields {
            if let Base::Record(target) = &field.base {
                collect_filter(target, None, field.filter.as_ref(), &mut indexes);
            }
            if let Some(filter) = &field.filter {
                collect_expr_indexes(filter, &mut indexes);
            }
        }
        for rule in &data.rules {
            if let Some(test) = &rule.test {
                collect_expr_indexes(test, &mut indexes);
            }
        }
    }
    for screen in &p.screens {
        collect_indexes(&screen.body, &mut indexes);
    }
    for export in &p.exports {
        collect_filter(
            &export.data,
            export.alias,
            export.filter.as_ref(),
            &mut indexes,
        );
        if let Some(filter) = &export.filter {
            collect_expr_indexes(filter, &mut indexes);
        }
    }
    for action in &p.actions {
        for part in &action.guard {
            collect_expr_indexes(&part.value, &mut indexes);
        }
        for (_, part) in &action.lets {
            collect_expr_indexes(&part.value, &mut indexes);
        }
        collect_stmt_indexes(&action.body, &mut indexes);
    }
    // Drawing has no ctx. The checker guarantees that nothing there logs.
    let mut out = String::from("\"use strict\";\nconst ctx = null;\n");
    for (index, func) in p.funcs.iter().enumerate() {
        out += &format!("const f{index} = {};\n", function(func));
    }
    out += &format!("return {{\nname: {},\n", quote(&p.app));
    out += &format!("receivers: {},\n", crate::contract::receivers(&p.contract));
    out += &format!("label: {},\n", optional(&p.label));
    out += &format!(
        "language: {},\n",
        quote(p.language.as_deref().unwrap_or("en"))
    );
    out += &format!(
        "theme: {{design: {}, color: {}, font: {}, compact: {}}},\n",
        optional(&p.theme.design),
        optional(&p.theme.color),
        optional(&p.theme.font),
        p.theme.compact
    );
    out += &format!("roles: {},\n", texts(&p.roles));
    // Only those that somebody has to open. A screen without `opens` is there all the time.
    let opened = |name: &str| {
        let mut all = p.contract.purposes.iter();
        all.find(|p| p.name == name)
            .and_then(|p| p.open.map(|h| (p, h)))
    };
    let purposes = p.contract.purposes.iter();
    let purposes: Vec<_> = purposes
        .filter_map(|p| opened(&p.name))
        .map(|(p, hours)| {
            let (name, reason) = (quote(&p.name), quote(&p.reason));
            format!("{{name: {name}, reason: {reason}, hours: {hours}}}")
        })
        .collect();
    out += &format!("purposes: [{}],\n", purposes.join(", "));
    let labels: Vec<_> = p.role_labels.iter().map(optional).collect();
    out += &format!("roleLabels: [{}],\n", labels.join(", "));
    let invites = p.invites.iter();
    let invites: Vec<_> = invites
        .map(|i| format!("{}: {}", quote(&i.role), texts(&i.may)))
        .collect();
    out += &format!("invites: {{{}}},\n", invites.join(", "));
    out += &format!("perPerson: {},\n", p.per_person);
    let space = p.space.as_ref().map_or("null".into(), |s| {
        format!(
            "{{data: {}, role: {}, days: {}}}",
            quote(&s.data),
            quote(&s.role),
            s.days
        )
    });
    out += &format!("space: {space},\n");
    if let Some(front) = p.space.as_ref().and_then(|s| s.front.as_ref()) {
        let questions: Vec<_> = front
            .questions
            .iter()
            .map(|(q, a)| format!("[{}, {}]", quote(q), quote(a)))
            .collect();
        out += &format!(
            "front: {{title: {}, intro: {}, create: {}, questions: [{}]}},\n",
            quote(&front.title),
            quote(&front.intro),
            quote(&front.create),
            questions.join(", ")
        );
    }
    let terms = p.terms.as_ref().map_or("null".into(), |t| {
        format!("{{title: {}, body: {}}}", quote(&t.title), texts(&t.body))
    });
    out += &format!("terms: {terms},\n");
    out += "data: [\n";
    for data in &p.data {
        let filtered = indexes.get(data.name.as_str());
        let is_target = |f: &&Field| matches!(f.base, Base::Record(_) | Base::Person);
        let cols: Vec<String> = data
            .fields
            .iter()
            .filter(|f| is_target(f) || filtered.is_some_and(|set| set.contains(&f.name)))
            .map(|f| f.name.clone())
            .collect();
        out += &format!(
            "{{name: {}, label: {}, seen: {}, changed: {}, receipt: {}, shown: {}, places: {}, keep: {}, indexes: {}, fields: [\n",
            quote(&data.name),
            optional(&data.label),
            audience(data.seen.as_ref()),
            audience(data.changed.as_ref()),
            data.receipt.as_ref().map_or("null".into(), |r| format!(
                "{{changes: {}, cancel: {}}}",
                texts(&r.changes),
                r.cancel
            )),
            data.shown.as_ref().map_or("null".into(), |s| test(None, s)),
            data.places.as_ref().map_or("null".into(), places),
            data.keep.as_ref().map_or("null".into(), |k| format!(
                "{{days: {}, after: {}}}",
                k.days,
                optional(&k.after)
            )),
            texts(&cols)
        );
        for f in &data.fields {
            let ty = match f.base {
                Base::Bool => "Bool",
                Base::Int => "Int",
                Base::Decimal(_) => "Decimal",
                Base::Date => "Date",
                Base::Time => "Time",
                Base::Choices => "Choices",
                Base::Image => "Image",
                Base::File => "File",
                Base::Record(_) => "Record",
                Base::Person => "Person",
                _ => "Text",
            };
            let decimals = match f.base {
                Base::Decimal(n) => format!(", decimals: {n}"),
                _ => String::new(),
            };
            let target = match &f.base {
                Base::Record(name) => format!(
                    "{{data: {}, query: () => ({})}}",
                    quote(name),
                    query(None, f.filter.as_ref(), &[], BTreeSet::new(), true)
                ),
                _ => "null".into(),
            };
            // `me`, `today` and `now` have no meaning until the record is created.
            let (default, fill) = match &f.default {
                None => ("undefined".into(), "null".into()),
                Some(Expr::Rt("me", _)) => ("\"\"".into(), "() => rt.me()".to_string()),
                Some(Expr::Rt("self", _)) => ("0".into(), "() => rt.self()".to_string()),
                Some(e) => (expr(e), format!("() => {}", expr(e))),
            };
            out += &format!(
                "{{name: {}, type: \"{ty}\"{decimals}, label: {}, choices: {}, optional: {}, personal: {}, open: {}, steps: {}, default: {default}, fill: {fill}, target: {target}}},\n",
                quote(&f.name),
                optional(&f.label),
                texts(&f.choices),
                f.optional,
                f.personal,
                f.open,
                steps(&f.steps)
            );
        }
        out += "], rules: [\n";
        for rule in &data.rules {
            let test = rule
                .test
                .as_ref()
                .map_or("null".into(), |t| test(data.alias, t));
            out += &format!(
                "{{fields: {}, unique: {}, message: {}, test: {test}}},\n",
                texts(&rule.fields),
                texts(&rule.unique),
                quote(&rule.message)
            );
        }
        out += "]},\n";
    }
    out += "],\n";
    if p.screens.iter().any(|s| s.api) {
        out += &format!("contract: {},\n", quote(&api::schema(p).contract));
    }
    out += "screens: [\n";
    for screen in &p.screens {
        let api = if screen.api { "api: true, " } else { "" };
        let opens = screen.purpose.as_deref().and_then(opened);
        let opens = opens.map_or(String::new(), |(p, _)| {
            format!("opens: {}, ", quote(&p.name))
        });
        out += &format!(
            "{{{api}{opens}name: {}, label: {}, anyone: {}, who: {}, render: (ui) => {{\n{}}}}},\n",
            quote(&screen.name),
            optional(&screen.label),
            screen.anyone,
            texts(&screen.who),
            nodes(&screen.body)
        );
    }
    out += "],\nforms: [\n";
    for form in &p.forms {
        out += &format!(
            "{{screen: {}, {}data: {}, guard: () => {{\n{}return {};\n}}}},\n",
            form.screen,
            path(&form.path),
            quote(&form.data),
            lets(&form.lets, &all(&form.guard)),
            all(&form.guard)
        );
    }
    out += "],\nexports: [\n";
    for export in &p.exports {
        out += &exported(export);
    }
    out += &format!("],\nsearches: {:?},\nactions: [\n", p.searches);
    for action in &p.actions {
        let alias = |level: &Option<Level>| level.as_ref().and_then(|l| l.1);
        let outer = alias(&action.outer);
        let mut names = outer.map_or(String::new(), |a| format!("const r{a} = outer;\n"));
        names += &named(alias(&action.own));
        let guard = all(&action.guard);
        let body = stmts(&action.body);
        let mut allowed = BTreeSet::new();
        destinations(&action.body, &mut allowed);
        let sends = if allowed.is_empty() {
            String::new()
        } else {
            format!(
                "sends: [{}], ",
                allowed.into_iter().collect::<Vec<_>>().join(", ")
            )
        };
        let seen = lets(&action.lets, &guard);
        let used = lets(&action.lets, &body);
        // Names on the screen mean what the person saw, before the answers are stored.
        let ask = if action.asks.is_empty() {
            ""
        } else {
            "ctx.ask();\n"
        };
        out += &format!(
            "{{screen: {}, {}data: {}, outer: {}, asks: {}, who: {}, guard: (it, outer) => {{\n{names}{seen}return {guard};\n}}, redact: {}, removes: {}, adds: {}, {sends}run: (it, ctx, outer) => {{\n{names}{used}{ask}{body}}}}},\n",
            action.screen,
            path(&action.path),
            optional(&action.own.as_ref().map(|l| l.0.clone())),
            optional(&action.outer.as_ref().map(|l| l.0.clone())),
            texts(&action.asks),
            texts(&action.who),
            action.redact,
            action.removes,
            adds(&action.body)
        );
    }
    out + "]};\n"
}

/// What an api calls a button or a form. Nothing on a screen.
fn path(path: &str) -> String {
    if path.is_empty() {
        return String::new();
    }
    format!("path: {}, ", quote(path))
}

/// Which values may follow each value. A Map, since a choice can be called anything.
fn steps(steps: &[(String, Vec<String>)]) -> String {
    if steps.is_empty() {
        return "null".into();
    }
    let all: Vec<_> = steps
        .iter()
        .map(|(from, to)| format!("[{}, {}]", quote(from), texts(to)))
        .collect();
    format!("new Map([{}])", all.join(", "))
}

fn places(places: &Places) -> String {
    let limit = match &places.limit {
        Limit::Number(number) => number.to_string(),
        Limit::Field(path) => texts(path),
    };
    format!(
        "{{limit: {limit}, each: {}, fields: {}, open: {}, test: {}}}",
        texts(&places.each),
        texts(&places.fields),
        places.open,
        places
            .filter
            .as_ref()
            .map_or("null".into(), |f| test(None, f))
    )
}

fn audience(who: Option<&Audience>) -> String {
    who.map_or("null".into(), |who| {
        let people: Vec<_> = who.people.iter().map(|p| texts(p)).collect();
        format!(
            "{{roles: {}, people: [{}]}}",
            texts(&who.roles),
            people.join(", ")
        )
    })
}

/// The server checks the destination again for this particular button.
fn destinations(body: &[Stmt], names: &mut BTreeSet<String>) {
    for stmt in body {
        match stmt {
            Stmt::Send(name, _) => {
                names.insert(quote(name));
            }
            Stmt::Change { body, .. } => destinations(body, names),
            Stmt::If(_, yes, no) => {
                destinations(yes, names);
                destinations(no, names);
            }
            _ => {}
        }
    }
}

/// A button that also adds something moves it on, so removing there does not look like a loss.
fn adds(body: &[Stmt]) -> bool {
    body.iter().any(|stmt| match stmt {
        Stmt::Add(..) => true,
        Stmt::Change { body, .. } => adds(body),
        Stmt::If(_, then, other) => adds(then) || adds(other),
        _ => false,
    })
}

/// Only the names that `code` needs, so that a value nobody asked for cannot stop it.
fn lets(names: &[(usize, Scoped)], code: &str) -> String {
    let mut out = String::new();
    for (slot, value) in names.iter().rev() {
        let name = format!("v{slot}");
        if holds(&out, &name) || holds(code, &name) {
            out = format!("const {name} = {};\n{out}", scoped(value));
        }
    }
    out
}

/// Whether the code uses the name. What stands in a text is somebody's own words.
fn holds(code: &str, name: &str) -> bool {
    let mut chars = code.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        if c == '"' {
            while let Some((_, c)) = chars.next().filter(|(_, c)| *c != '"') {
                if c == '\\' {
                    chars.next();
                }
            }
        } else if c.is_alphanumeric() || c == '_' {
            let mut end = at + c.len_utf8();
            while let Some((_, c)) = chars.next_if(|(_, c)| c.is_alphanumeric() || *c == '_') {
                end += c.len_utf8();
            }
            if code[at..end] == *name {
                return true;
            }
        }
    }
    false
}

/// A name for a whole record keeps the record as it was.
fn kept(value: &Expr) -> String {
    match value {
        Expr::Item | Expr::Alias(_) => format!("({{...{}}})", expr(value)),
        _ => expr(value),
    }
}

fn all(guard: &[Scoped]) -> String {
    if guard.is_empty() {
        return "true".into();
    }
    guard.iter().map(scoped).collect::<Vec<_>>().join(" && ")
}

fn scoped(part: &Scoped) -> String {
    if part.outer {
        format!("((it) => {})(outer)", kept(&part.value))
    } else {
        kept(&part.value)
    }
}

/// Names are gone here, so two functions with the same content give the same text.
pub fn function(func: &Func) -> String {
    let params: String = func.params.iter().map(|p| format!(", v{p}")).collect();
    format!("(ctx{params}) => {{\n{}}}", stmts(&func.body))
}

fn texts(items: &[String]) -> String {
    let items: Vec<_> = items.iter().map(|i| quote(i)).collect();
    format!("[{}]", items.join(", "))
}

fn optional(text: &Option<String>) -> String {
    text.as_deref().map_or("null".into(), quote)
}

pub fn stmts(stmts: &[Stmt]) -> String {
    stmts
        .iter()
        .map(|s| match s {
            Stmt::Let(slot, e) => format!("const v{slot} = {};\n", kept(e)),
            Stmt::Assign {
                field, value, now, ..
            } => {
                let save = if *now { "ctx.save();\n" } else { "" };
                format!("it[{}] = {};\n{save}", quote(field), expr(value))
            }
            Stmt::Log(e) => format!("ctx.log({});\n", expr(e)),
            Stmt::Call(e) => format!("{};\n", expr(e)),
            Stmt::Remove => "ctx.remove();\n".into(),
            Stmt::Change {
                data,
                alias,
                filter,
                body,
            } => format!(
                "ctx.change({}, {}, (it) => {{\n{}{}}});\n",
                quote(data),
                query(*alias, filter.as_ref(), &[], BTreeSet::new(), true),
                named(*alias),
                self::stmts(body)
            ),
            Stmt::RemoveAll {
                data,
                alias,
                filter,
            } => format!(
                "ctx.removeAll({}, {});\n",
                quote(data),
                query(
                    *alias,
                    filter.as_ref(),
                    &[],
                    BTreeSet::new(),
                    alias.is_some()
                )
            ),
            Stmt::Send(name, values) => {
                let pairs = values
                    .iter()
                    .map(|(n, e)| format!("[{},{}]", quote(n), expr(e)))
                    .collect::<Vec<_>>();
                format!("ctx.send({}, [{}]);\n", quote(name), pairs.join(","))
            }
            Stmt::Add(data, values) => {
                let values: Vec<_> = values
                    .iter()
                    .map(|(name, e)| format!("{}: {}", quote(name), expr(e)))
                    .collect();
                format!("ctx.add({}, {{{}}});\n", quote(data), values.join(", "))
            }
            Stmt::Return(None) => "return;\n".into(),
            Stmt::Return(Some(e)) => format!("return {};\n", expr(e)),
            Stmt::If(c, then, other) => {
                format!(
                    "if ({}) {{\n{}}} else {{\n{}}}\n",
                    expr(c),
                    self::stmts(then),
                    self::stmts(other)
                )
            }
        })
        .collect()
}

fn nodes(nodes: &[Node]) -> String {
    nodes
        .iter()
        .map(|n| match n {
            Node::Heading(e) => format!("ui.heading({});\n", expr(e)),
            Node::Text(e) => format!("ui.text({});\n", expr(e)),
            Node::Warning(e) => format!("ui.warning({});\n", expr(e)),
            Node::Link(kind, e) => format!("ui.link({}, {});\n", quote(kind), expr(e)),
            Node::File(image, e, data, field, _) => format!(
                "ui.file({}, {}, {}, {});\n",
                image,
                expr(e),
                quote(data),
                quote(field)
            ),
            Node::Open(to, e) => format!("ui.open({}, {});\n", quote(to), expr(e)),
            Node::Print(label) => format!("ui.print({});\n", optional(label)),
            Node::Export(label, id) => format!("ui.export({}, {id});\n", optional(label)),
            Node::History(data, field, person) => format!(
                "ui.history(it._id, {}, {}, {person});\n",
                quote(data),
                quote(field)
            ),
            Node::Let(slot, e) => format!("const v{slot} = {};\n", expr(e)),
            Node::Named(name, inner) => format!(
                "ui.named({});\n{}",
                quote(name),
                self::nodes(std::slice::from_ref(inner))
            ),
            // An empty text behind a link that is there is an empty text, and not something missing.
            Node::Value(e, _, empty, behind) => match linked(e) {
                Some(record) if *behind => format!(
                    "ui.value({}[\"_id\"] ? {} : null, {empty});\n",
                    expr(record),
                    expr(e)
                ),
                _ => format!("ui.value({}, {});\n", expr(e), *empty || *behind),
            },
            Node::Button(e, id, asks) => {
                let values: Vec<_> = asks.iter().map(|a| format!("it[{}]", quote(a))).collect();
                format!("ui.button({}, {id}, [{}]);\n", expr(e), values.join(", "))
            }
            Node::Form {
                data,
                label,
                anyone,
            } => {
                let reason = anyone.as_ref().map(|r| format!(", {}", quote(r)));
                format!(
                    "ui.form({}, {}{});\n",
                    quote(data),
                    optional(label),
                    reason.unwrap_or_default()
                )
            }
            Node::List {
                data,
                alias,
                filter,
                search,
                order,
                empty,
                body,
            } => {
                let mut used = BTreeSet::new();
                let whole = !collect_node_fields(body, &mut used) || alias.is_some();
                used.extend(order.iter().map(|o| o.field.clone()));
                let columns = search.iter().flat_map(|s| &s.columns);
                used.extend(columns.map(|c| c.reads[0].1.clone()));
                format!(
                    "ui.list({}, {}, {}, (it) => {{\n{}{}}}{});\n",
                    quote(data),
                    query(*alias, filter.as_ref(), order, used, whole),
                    optional(empty),
                    named(*alias),
                    self::nodes(body),
                    search.as_ref().map_or(String::new(), searched)
                )
            }
            Node::If(c, then, other) => {
                format!(
                    "if ({}) {{\n{}}} else {{\n{}}}\n",
                    expr(c),
                    self::nodes(then),
                    self::nodes(other)
                )
            }
        })
        .collect()
}

/// The record that a value is read from, when a link leads to it.
fn linked(value: &Expr) -> Option<&Expr> {
    match value {
        Expr::Rt("person" | "apiDecimal" | "apiChoices", args) => linked(&args[0]),
        Expr::Field(record, _) if matches!(**record, Expr::Rt("get", _) | Expr::Local(_)) => {
            Some(record)
        }
        _ => None,
    }
}

fn exported(export: &Export) -> String {
    let columns = &export.columns;
    let mut used: BTreeSet<_> = columns.iter().map(|c| c.reads[0].1.clone()).collect();
    used.extend(export.order.iter().map(|o| o.field.clone()));
    let query = query(
        export.alias,
        export.filter.as_ref(),
        &export.order,
        used,
        export.alias.is_some(),
    );
    let guard = all(&export.guard);
    let titles: Vec<_> = columns.iter().map(|c| c.label.clone()).collect();
    let values: Vec<_> = columns.iter().map(|c| expr(&c.value)).collect();
    let decimals: Vec<_> = columns.iter().map(|c| c.decimal.to_string()).collect();
    format!(
        "{{screen: {}, who: {}, data: {}, guard: () => {{\n{}return {guard};\n}}, query: () => {{\n{}return {query};\n}}, titles: {}, decimals: [{}], values: (it) => [{}]}},\n",
        export.screen,
        texts(&export.who),
        quote(&export.data),
        lets(&export.lets, &guard),
        lets(&export.lets, &query),
        texts(&titles),
        decimals.join(", "),
        values.join(", ")
    )
}

/// `columns` are the fields to ask the database for, and `values` what is searched.
fn searched(search: &Search) -> String {
    let part = |get: fn(&Column) -> String| {
        let parts: BTreeSet<_> = search.columns.iter().map(get).collect();
        parts.into_iter().collect::<Vec<_>>()
    };
    let labels: Vec<_> = search.columns.iter().map(|c| c.label.clone()).collect();
    format!(
        ", {{id: {}, by: {}, columns: {}, values: (it) => [{}]}}",
        search.id,
        quote(&labels.join(", ")),
        texts(&part(|c| c.reads[0].1.clone())),
        part(|c| expr(&c.value)).join(", ")
    )
}

/// A filter being turned into SQL.
struct Sql {
    /// The name of the record being tested, which has no value outside the filter.
    own: Option<usize>,
    params: Vec<String>,
    columns: BTreeSet<String>,
}

impl Sql {
    fn new(own: Option<usize>) -> Self {
        Sql {
            own,
            params: vec![],
            columns: BTreeSet::new(),
        }
    }
}

fn named(alias: Option<usize>) -> String {
    alias.map_or(String::new(), |a| format!("const r{a} = it;\n"))
}

/// A condition on one record as a function.
fn test(alias: Option<usize>, condition: &Expr) -> String {
    match alias {
        None => format!("(it) => {}", expr(condition)),
        Some(_) => format!("(it) => {{ {}return {}; }}", named(alias), expr(condition)),
    }
}

/// What the runtime needs to find records. `test` is null when SQLite answers the whole filter.
fn query(
    own: Option<usize>,
    filter: Option<&Expr>,
    order: &[Order],
    mut used: BTreeSet<String>,
    mut whole: bool,
) -> String {
    let mut found = Sql::new(own);
    let sql = filter.and_then(|f| sql_cond(f, &mut found));
    let tested = match (filter, &sql) {
        (Some(f), None) => {
            whole |= !collect_expr_fields(f, &mut used);
            found.params.clear();
            test(own, f)
        }
        _ => "null".into(),
    };
    let columns = if whole {
        "null".into()
    } else {
        texts(&used.into_iter().collect::<Vec<_>>())
    };
    let order: Vec<_> = order
        .iter()
        .map(|o| {
            let field = quote(&o.field);
            format!("{{field: {field}, down: {}, text: {}}}", o.down, o.text)
        })
        .collect();
    format!(
        "{{where: {}, params: [{}], test: {tested}, columns: {columns}, order: [{}]}}",
        optional(&sql),
        found.params.join(", "),
        order.join(", ")
    )
}

/// Adds the fields of `it` that are read. False when the whole record is used.
fn collect_expr_fields(e: &Expr, out: &mut BTreeSet<String>) -> bool {
    match e {
        Expr::Text(_)
        | Expr::Int(_)
        | Expr::Decimal(..)
        | Expr::Bool(_)
        | Expr::Local(_)
        | Expr::Alias(_) => true,
        Expr::Item => false,
        Expr::Field(inner, field) if matches!(inner.as_ref(), Expr::Item) => {
            out.insert(field.clone());
            true
        }
        Expr::Field(inner, _) | Expr::Mask(inner) | Expr::Not(inner) | Expr::Neg(inner) => {
            collect_expr_fields(inner, out)
        }
        Expr::Call(_, args) | Expr::Rt(_, args) => args.iter().all(|a| collect_expr_fields(a, out)),
        // Counting has its own records, but its `else` fallback runs in this record's scope.
        Expr::Fold { other, .. } => other.as_deref().is_none_or(|e| collect_expr_fields(e, out)),
        Expr::Bin(_, _, a, b) => collect_expr_fields(a, out) && collect_expr_fields(b, out),
    }
}

fn collect_node_fields(nodes: &[Node], out: &mut BTreeSet<String>) -> bool {
    nodes.iter().all(|n| match n {
        Node::Heading(e)
        | Node::Text(e)
        | Node::Warning(e)
        | Node::Link(_, e)
        | Node::File(_, e, ..)
        | Node::Open(_, e)
        | Node::Let(_, e)
        | Node::Value(e, ..) => collect_expr_fields(e, out),
        Node::Named(_, inner) => collect_node_fields(std::slice::from_ref(inner), out),
        // A download has its own records, and a history is only found by the number of the record.
        Node::Print(_) | Node::Export(..) | Node::History(..) => true,
        Node::Button(e, _, asks) => {
            out.extend(asks.iter().cloned());
            collect_expr_fields(e, out)
        }
        Node::If(c, then, other) => {
            collect_expr_fields(c, out)
                && collect_node_fields(then, out)
                && collect_node_fields(other, out)
        }
        Node::Form { .. } | Node::List { .. } => true,
    })
}

fn collect_filter<'a>(
    data: &'a str,
    alias: Option<usize>,
    filter: Option<&Expr>,
    out: &mut BTreeMap<&'a str, BTreeSet<String>>,
) {
    let mut found = Sql::new(alias);
    if filter
        .as_ref()
        .and_then(|f| sql_cond(f, &mut found))
        .is_some()
    {
        // The number of a record is already the key.
        found.columns.remove("_id");
        out.entry(data).or_default().extend(found.columns);
    }
}

fn collect_expr_indexes<'a>(e: &'a Expr, out: &mut BTreeMap<&'a str, BTreeSet<String>>) {
    match e {
        Expr::Fold {
            data,
            value,
            filter,
            other,
            ..
        } => {
            collect_filter(data, None, filter.as_deref(), out);
            for part in [value, filter, other].into_iter().flatten() {
                collect_expr_indexes(part, out);
            }
        }
        Expr::Field(inner, _) | Expr::Mask(inner) | Expr::Not(inner) | Expr::Neg(inner) => {
            collect_expr_indexes(inner, out);
        }
        Expr::Call(_, args) | Expr::Rt(_, args) => {
            for arg in args {
                collect_expr_indexes(arg, out);
            }
        }
        Expr::Bin(_, _, a, b) => {
            collect_expr_indexes(a, out);
            collect_expr_indexes(b, out);
        }
        _ => {}
    }
}

fn collect_stmt_indexes<'a>(stmts: &'a [Stmt], out: &mut BTreeMap<&'a str, BTreeSet<String>>) {
    for stmt in stmts {
        match stmt {
            Stmt::Let(_, e)
            | Stmt::Assign { value: e, .. }
            | Stmt::Log(e)
            | Stmt::Call(e)
            | Stmt::Return(Some(e)) => collect_expr_indexes(e, out),
            Stmt::Change {
                data,
                alias,
                filter,
                body,
            } => {
                collect_filter(data, *alias, filter.as_ref(), out);
                if let Some(filter) = filter {
                    collect_expr_indexes(filter, out);
                }
                collect_stmt_indexes(body, out);
            }
            Stmt::RemoveAll {
                data,
                alias,
                filter,
            } => {
                collect_filter(data, *alias, filter.as_ref(), out);
                if let Some(filter) = filter {
                    collect_expr_indexes(filter, out);
                }
            }
            Stmt::Send(_, values) | Stmt::Add(_, values) => {
                for (_, value) in values {
                    collect_expr_indexes(value, out);
                }
            }
            Stmt::If(c, then, other) => {
                collect_expr_indexes(c, out);
                collect_stmt_indexes(then, out);
                collect_stmt_indexes(other, out);
            }
            Stmt::Remove | Stmt::Return(None) => {}
        }
    }
}

fn collect_indexes<'a>(nodes: &'a [Node], out: &mut BTreeMap<&'a str, BTreeSet<String>>) {
    for node in nodes {
        match node {
            Node::Heading(e)
            | Node::Text(e)
            | Node::Warning(e)
            | Node::Link(_, e)
            | Node::File(_, e, ..)
            | Node::Open(_, e)
            | Node::Let(_, e)
            | Node::Value(e, ..)
            | Node::Button(e, ..) => {
                collect_expr_indexes(e, out);
            }
            Node::List {
                data,
                alias,
                filter,
                body,
                ..
            } => {
                collect_filter(data, *alias, filter.as_ref(), out);
                if let Some(filter) = filter {
                    collect_expr_indexes(filter, out);
                }
                collect_indexes(body, out);
            }
            Node::If(c, then, other) => {
                collect_expr_indexes(c, out);
                collect_indexes(then, out);
                collect_indexes(other, out);
            }
            Node::Named(_, inner) => collect_indexes(std::slice::from_ref(inner), out),
            Node::Form { .. } | Node::Print(_) | Node::Export(..) | Node::History(..) => {}
        }
    }
}

/// A filter as SQL, or None when only JavaScript gives the same answer: arithmetic, calls and text order.
fn sql_cond(e: &Expr, sql: &mut Sql) -> Option<String> {
    match e {
        Expr::Bool(b) => Some(if *b { "1" } else { "0" }.into()),
        Expr::Field(inner, field) if matches!(inner.as_ref(), Expr::Item) => {
            sql.columns.insert(field.clone());
            Some(format!("\"{field}\" = 1"))
        }
        Expr::Not(inner) => match inner.as_ref() {
            Expr::Field(obj, field) if matches!(obj.as_ref(), Expr::Item) => {
                sql.columns.insert(field.clone());
                Some(format!("\"{field}\" = 0"))
            }
            _ => Some(format!("(NOT {})", sql_cond(inner, sql)?)),
        },
        Expr::Bin(Op::And, _, a, b) => {
            Some(format!("({} AND {})", sql_cond(a, sql)?, sql_cond(b, sql)?))
        }
        Expr::Bin(Op::Or, _, a, b) => {
            Some(format!("({} OR {})", sql_cond(a, sql)?, sql_cond(b, sql)?))
        }
        Expr::Bin(op @ (Op::Eq | Op::Ne), _, a, b) => {
            let sym = if matches!(op, Op::Eq) { "=" } else { "!=" };
            Some(format!("({} {sym} {})", sql_val(a, sql)?, sql_val(b, sql)?))
        }
        Expr::Bin(op @ (Op::Lt | Op::Le | Op::Gt | Op::Ge), false, a, b) => {
            let sym = match op {
                Op::Lt => "<",
                Op::Le => "<=",
                Op::Gt => ">",
                Op::Ge => ">=",
                _ => unreachable!(),
            };
            Some(format!("({} {sym} {})", sql_val(a, sql)?, sql_val(b, sql)?))
        }
        // An empty date is neither before nor after another.
        Expr::Rt(name @ ("before" | "until"), args) => {
            let mut side = |e| sql_val(e, sql);
            let (a, b) = (side(&args[0])?, side(&args[1])?);
            let sym = if *name == "before" { "<" } else { "<=" };
            let mut guard = String::new();
            for arg in args {
                // Asked for again, because each ? in SQL needs a value of its own.
                if !matches!(arg, Expr::Text(_) | Expr::Rt("today" | "now", _)) {
                    guard += &format!(" AND {} != ''", sql_val(arg, sql)?);
                }
            }
            Some(format!("({a} {sym} {b}{guard})"))
        }
        Expr::Rt("hasText", args) => {
            let (a, b) = (sql_val(&args[0], sql)?, sql_val(&args[1], sql)?);
            Some(format!("(INSTR({a}, {b}) > 0)"))
        }
        Expr::Rt("hasChoice", args) => {
            let (a, b) = (sql_val(&args[0], sql)?, sql_val(&args[1], sql)?);
            Some(format!(
                "(EXISTS (SELECT 1 FROM json_each({a}) WHERE value = {b}))"
            ))
        }
        _ => None,
    }
}

/// Has the same value for every record, so it is computed once.
fn fixed(e: &Expr, own: Option<usize>) -> bool {
    match e {
        Expr::Item | Expr::Call(..) => false,
        Expr::Alias(id) => Some(*id) != own,
        Expr::Text(_) | Expr::Int(_) | Expr::Decimal(..) | Expr::Bool(_) | Expr::Local(_) => true,
        Expr::Fold {
            value,
            filter,
            other,
            ..
        } => {
            [value, filter]
                .into_iter()
                .flatten()
                .all(|e| !mentions(e, own))
                && other.as_deref().is_none_or(|e| fixed(e, own))
        }
        Expr::Field(inner, _) | Expr::Mask(inner) | Expr::Not(inner) | Expr::Neg(inner) => {
            fixed(inner, own)
        }
        Expr::Rt(_, args) => args.iter().all(|a| fixed(a, own)),
        Expr::Bin(_, _, a, b) => fixed(a, own) && fixed(b, own),
    }
}

fn mentions(e: &Expr, alias: Option<usize>) -> bool {
    match e {
        Expr::Alias(id) => Some(*id) == alias,
        Expr::Item
        | Expr::Text(_)
        | Expr::Int(_)
        | Expr::Decimal(..)
        | Expr::Bool(_)
        | Expr::Local(_) => false,
        Expr::Fold {
            value,
            filter,
            other,
            ..
        } => [value, filter, other]
            .into_iter()
            .flatten()
            .any(|e| mentions(e, alias)),
        Expr::Field(inner, _) | Expr::Mask(inner) | Expr::Not(inner) | Expr::Neg(inner) => {
            mentions(inner, alias)
        }
        Expr::Call(_, args) | Expr::Rt(_, args) => args.iter().any(|a| mentions(a, alias)),
        Expr::Bin(_, _, a, b) => mentions(a, alias) || mentions(b, alias),
    }
}

fn sql_val(e: &Expr, sql: &mut Sql) -> Option<String> {
    match e {
        Expr::Bool(b) => Some(if *b { "1" } else { "0" }.into()),
        Expr::Int(n) | Expr::Decimal(n, _) => Some(n.to_string()),
        Expr::Field(inner, field) if matches!(inner.as_ref(), Expr::Item) => {
            sql.columns.insert(field.clone());
            Some(format!("\"{field}\""))
        }
        Expr::Rt("lower", args) if !fixed(e, sql.own) => {
            Some(format!("lower_all({})", sql_val(&args[0], sql)?))
        }
        Expr::Rt("length", args) if !fixed(e, sql.own) => {
            Some(format!("LENGTH({})", sql_val(&args[0], sql)?))
        }
        Expr::Rt("choiceCount", args) if !fixed(e, sql.own) => {
            Some(format!("json_array_length({})", sql_val(&args[0], sql)?))
        }
        e if fixed(e, sql.own) => {
            sql.params.push(format!("rt.stored({})", expr(e)));
            Some("?".into())
        }
        _ => None,
    }
}

fn expr(e: &Expr) -> String {
    match e {
        Expr::Text(t) => quote(t),
        Expr::Int(n) | Expr::Decimal(n, _) => n.to_string(),
        Expr::Bool(b) => b.to_string(),
        Expr::Item => "it".into(),
        Expr::Local(slot) => format!("v{slot}"),
        Expr::Alias(id) => format!("r{id}"),
        Expr::Field(record, field) => format!("{}[{}]", expr(record), quote(field)),
        Expr::Call(index, args) => {
            let args: String = args.iter().map(|a| format!(", {}", expr(a))).collect();
            format!("f{index}(ctx{args})")
        }
        Expr::Rt(name, args) => {
            let args: Vec<_> = args.iter().map(expr).collect();
            format!("rt.{name}({})", args.join(", "))
        }
        Expr::Fold {
            kind,
            data,
            value,
            filter,
            other,
            date,
        } => {
            let mut used = BTreeSet::new();
            let whole = value
                .as_ref()
                .is_some_and(|v| !collect_expr_fields(v, &mut used));
            let (field, count) = match value.as_deref() {
                None => (None, "null".into()),
                Some(Expr::Field(record, field)) if matches!(**record, Expr::Item) => {
                    (Some(field.clone()), "null".into())
                }
                Some(value) => (None, format!("(it) => {}", expr(value))),
            };
            let kind = match kind {
                FoldKind::Count => "count",
                FoldKind::Sum => "sum",
                FoldKind::Least => "least",
                FoldKind::Most => "most",
                FoldKind::Average => "average",
            };
            let other = other
                .as_deref()
                .map_or("null".into(), |e| format!("() => {}", expr(e)));
            format!(
                "rt.fold({}, {}, {}, {count}, \"{kind}\", {other}, {date})",
                quote(data),
                optional(&field),
                query(None, filter.as_deref(), &[], used, whole)
            )
        }
        // The value is computed but never passed on.
        Expr::Mask(inner) => format!("rt.mask({})", expr(inner)),
        Expr::Not(inner) => format!("(!{})", expr(inner)),
        Expr::Neg(inner) => format!("rt.int(-({}))", expr(inner)),
        Expr::Bin(op, text, a, b) => {
            let symbol = match op {
                Op::Or => "||",
                Op::And => "&&",
                Op::Eq => "===",
                Op::Ne => "!==",
                Op::Lt => "<",
                Op::Le => "<=",
                Op::Gt => ">",
                Op::Ge => ">=",
                Op::Add => "+",
                Op::Sub => "-",
                Op::Mul => "*",
                Op::Div | Op::Rem | Op::Has => {
                    unreachable!("lowered to a function in the runtime")
                }
            };
            let code = format!("({} {symbol} {})", expr(a), expr(b));
            if matches!(op, Op::Add | Op::Sub | Op::Mul) && !text {
                format!("rt.int{code}")
            } else {
                code
            }
        }
    }
}
