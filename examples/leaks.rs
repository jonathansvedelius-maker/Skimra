//! Makes random programs for tests/leaks.mjs, which runs them and looks for protected values that get out.
//! Each one grows a piece at a time. A piece stays when the check accepts it, so the programs come as
//! close to the limits as the check lets them. Pieces that only the protection stops are written too,
//! in a program of their own: they show that the search can find a leak.
//! A third are without login, half have roles, and the rest have spaces that anyone can start.
//! In a third of those with roles, every record belongs to a person, and the others with the role may not see it.
//! There some have two more kinds of data: what anyone sends in, which only the roles see, and an open line for
//! something that belongs to a person. Many of the forms for anyone answer with a receipt.
//! In half of them, some or all of the screens are apis. They grow in the same way, and only what is
//! written differs: names before the values, and nothing that an api cannot have.
//! cargo run --release --example leaks -- <how many> <seed>
use skimra::{check, codegen, detect, lexer, parser, slop};
use std::collections::BTreeMap;
use std::fmt::Write;

#[derive(Clone, Copy, PartialEq)]
enum Type {
    Text,
    Int,
    Bool,
    Date,
    Time,
    Choice,
    Decimal,
    Choices,
    Record(usize),
    Person,
}
use Type::*;

/// What a field starts with when it says who made the record.
const MINE: &str = " = me";

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Open,
    Roles,
    Space,
}

struct Field {
    name: String,
    ty: Type,
    /// What comes before the type.
    mark: &'static str,
    default: &'static str,
    filter: String,
    stepped: bool,
}

impl Field {
    fn protected(&self) -> bool {
        self.mark.starts_with("personal")
            || self.default == MINE
            || self.default.is_empty() && !self.mark.starts_with("public")
    }
}

/// What whoever has a receipt may do besides looking.
struct Receipt {
    changes: Vec<String>,
    cancel: bool,
}

struct Data {
    name: String,
    fields: Vec<Field>,
    lines: Vec<String>,
    /// Whether its rules can call the record `one`.
    named: bool,
    /// What leads to whoever a record belongs to, like `b9` or `b1.a9`. Empty when it belongs to nobody.
    owner: String,
    /// The line about places, which gives each record two more values.
    places: Option<String>,
    receipt: Option<Receipt>,
}

impl Data {
    /// Whether only some may see its records, apart from what is public in them.
    fn closed(&self) -> bool {
        self.lines.iter().any(|line| line.starts_with("seen "))
    }
}

struct Func {
    name: String,
    params: Vec<Type>,
    result: Option<Type>,
    text: String,
}

struct Screen {
    name: String,
    /// The protected fields that it may use, as Data.field.
    uses: Vec<String>,
    /// The roles that it is for. Empty in an app without login.
    who: &'static [&'static str],
    /// Open without a login. Then `uses` is only what a form on it takes in.
    anyone: bool,
    /// Gives the same to a page of its own, instead of showing it.
    api: bool,
    body: Vec<String>,
}

/// Which of the screens are apis.
#[derive(Clone, Copy, PartialEq)]
enum Apis {
    None,
    Even,
    Odd,
    All,
}

impl Apis {
    fn has(self, screen: usize) -> bool {
        match self {
            Apis::None => false,
            Apis::Even => screen.is_multiple_of(2),
            Apis::Odd => !screen.is_multiple_of(2),
            Apis::All => true,
        }
    }
}

/// Something on a screen, or in an api, where it needs a name that is used once.
fn placed(api: bool, names: &mut usize, element: String) -> String {
    if !api {
        return element;
    }
    *names += 1;
    // tests/leaks.mjs reads in the name what data a form is for.
    match element.strip_prefix("form ") {
        Some(data) => format!("form_{data}_{names}: {element}"),
        None => format!("n{names}: {element}"),
    }
}

/// How a button starts. In an api it has a name instead of a text, which tests/leaks.mjs makes the text of again.
fn button(api: bool, name: &str) -> String {
    if api {
        format!("{}: button", name.to_lowercase().replace(' ', "_"))
    } else {
        format!("button \"{name}\"")
    }
}

impl Screen {
    /// Whether it may tell who took each step in a field.
    fn tells(&self, field: &str) -> bool {
        self.may(&format!("{field}.person"))
    }
    fn may(&self, field: &str) -> bool {
        !self.anyone && self.uses.iter().any(|u| u == field)
    }
}

const BOTH: &[&str] = &["Staff", "Boss"];
const SOME: [&[&str]; 4] = [BOTH, BOTH, &["Staff"], &["Boss"]];

struct App {
    mode: Mode,
    apis: Apis,
    /// Every record belongs to somebody, and only they and the Boss may see and change it.
    owned: bool,
    /// Buttons that are only for one of the roles that see the screen.
    buttons: Vec<(String, &'static str)>,
    data: Vec<Data>,
    funcs: Vec<Func>,
    screens: Vec<Screen>,
}

/// The names that can be used at one place.
#[derive(Clone, Default)]
struct Scope {
    names: Vec<(String, Type)>,
    /// Data whose fields can be written without a name before them, the closest last.
    open: Vec<usize>,
    screen: usize,
    /// In a function or a rule, which have no purpose of their own.
    function: bool,
    /// Whether stored records can be counted here. A function cannot.
    counts: bool,
}

type Undo = Box<dyn FnOnce(&mut App)>;

struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 20) as usize % sides
    }
    fn one_in(&mut self, sides: usize) -> bool {
        self.roll(sides) == 0
    }
    fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.roll(items.len())]
    }
}

struct Maker {
    /// The data that the screen without a purpose does not show at first, if there is one.
    hidden: usize,
    dice: Dice,
    app: App,
    names: usize,
}

impl Maker {
    fn api(&self, scope: &Scope) -> bool {
        self.app.screens[scope.screen].api
    }

    fn placed(&mut self, scope: &Scope, element: String) -> String {
        placed(self.api(scope), &mut self.names, element)
    }

    /// A value, with the word that shows it on a screen.
    fn shown(&mut self, scope: &Scope, word: &str, value: String) -> String {
        let element = if self.api(scope) {
            value
        } else {
            format!("{word} {value}")
        };
        self.placed(scope, element)
    }

    fn name(&mut self, start: &str) -> String {
        self.names += 1;
        format!("{start}{}", self.names)
    }

    /// Most is tried with the hidden data: the first step may be allowed there, and the next must not be.
    fn some_data(&mut self) -> usize {
        // What is done to a record with a receipt shows in the receipt, also when no screen tells.
        if let Some(sent) = self.sent()
            && self.dice.one_in(4)
        {
            return sent;
        }
        if self.hidden < self.app.data.len() && self.dice.one_in(2) {
            return self.hidden;
        }
        self.dice.roll(self.app.data.len())
    }

    /// `links` is how many kinds of data there are to point to.
    fn field(&mut self, letter: &str, number: usize, links: usize) -> Field {
        let ty = match self.dice.roll(if number == 0 { 6 } else { 9 }) {
            0 | 1 => Text,
            2 => *self.dice.pick(&[Int, Int, Decimal]),
            3 => Bool,
            4 => *self.dice.pick(&[Date, Time]),
            5 => *self.dice.pick(&[Choice, Choice, Choices]),
            _ if links > 0 => Record(self.dice.roll(links)),
            _ => Text,
        };
        let optional = matches!(ty, Text | Date | Time | Record(_)) && self.dice.one_in(4);
        let (mark, default) = match (self.dice.roll(if number == 0 { 3 } else { 6 }), optional) {
            (0 | 1, false) => ("", ""),
            (0 | 1, true) => ("optional ", ""),
            (2, false) => ("public ", ""),
            (2, true) => ("public optional ", ""),
            (kind, _) => {
                let default = match ty {
                    Text => " = \"Bo\"",
                    Int => " = 1",
                    Bool => " = false",
                    Date => " = today",
                    Time => " = 09:00",
                    Choice => " = \"Low\"",
                    Decimal => " = 1.00",
                    // They have no first value.
                    Choices => "",
                    Record(_) => " = none",
                    Person => MINE,
                };
                let mark = match (ty, kind) {
                    (Record(_), 3) => "personal optional ",
                    (Record(_), _) => "optional ",
                    (_, 3) => "personal ",
                    _ => "",
                };
                (mark, default)
            }
        };
        Field {
            name: format!("{letter}{number}"),
            ty,
            mark,
            default,
            filter: String::new(),
            stepped: false,
        }
    }

    /// The data that whoever sends it without a login gets a receipt for.
    fn sent(&self) -> Option<usize> {
        self.app.data.iter().position(|d| d.receipt.is_some())
    }

    /// What anyone sends in, in an app where the other records belong to people. Only the roles see it.
    fn sent_in(&mut self, id: usize) {
        let mut fields: Vec<_> = (0..2 + self.dice.roll(3))
            .map(|number| self.field("d", number, 0))
            .collect();
        // Nobody has typed it in, so only `seen by` keeps it from those who have a receipt.
        let (ty, default) =
            *self
                .dice
                .pick(&[(Bool, " = false"), (Int, " = 1"), (Choice, " = \"Low\"")]);
        fields.push(Field {
            name: "d7".into(),
            ty,
            mark: "",
            default,
            filter: String::new(),
            stepped: false,
        });
        let who = "by Staff, Boss";
        self.app.data.push(Data {
            name: format!("D{id}x"),
            fields,
            lines: vec![format!("seen {who}"), format!("changed {who}")],
            named: self.dice.one_in(2),
            owner: String::new(),
            places: None,
            receipt: None,
        });
    }

    /// An open line for something that belongs to a person, who alone may know how many places there are.
    fn line_for(&mut self, id: usize) {
        let shows =
            |d: &Data| !d.owner.is_empty() && d.fields.iter().any(|f| f.mark.starts_with("public"));
        let Some(target) = self.app.data.iter().position(shows) else {
            return;
        };
        let to = &mut self.app.data[target];
        let owner = to.fields.len() - 1;
        let letter = to.name[..1].to_lowercase();
        let own = |name: String, ty, mark| Field {
            name,
            ty,
            mark,
            default: "",
            filter: String::new(),
            stepped: false,
        };
        to.fields.insert(owner, own(format!("{letter}7"), Int, ""));
        self.app.data.push(Data {
            name: format!("E{id}x"),
            fields: vec![
                own("e0".into(), Text, "public "),
                own("e1".into(), Record(target), "public "),
            ],
            lines: Vec::new(),
            named: false,
            owner: String::new(),
            places: None,
            receipt: None,
        });
    }

    fn data(&mut self, id: usize) {
        let count = 2 + self.dice.roll(2);
        for (index, letter) in ["a", "b", "c"].iter().take(count).enumerate() {
            let mut fields = Vec::new();
            for number in 0..3 + self.dice.roll(3) {
                fields.push(self.field(letter, number, index));
            }
            if self.dice.one_in(3) {
                fields.push(Field {
                    name: format!("{letter}8"),
                    ty: Choice,
                    mark: "personal ",
                    default: " = \"Low\"",
                    filter: String::new(),
                    // The first screen asks for it, so that every step can be taken.
                    stepped: true,
                });
            }
            let owned = self.app.owned;
            let mut owner = String::new();
            if owned {
                owner = format!("{letter}9");
                // Most often something that everybody sees, so that there is a list where the rest must not show.
                // Without it, not even that the record is there may show.
                if self.dice.one_in(3) {
                    for field in &mut fields {
                        field.mark = field.mark.trim_start_matches("public ");
                    }
                } else {
                    (fields[0].mark, fields[0].default) = ("public ", "");
                }
                for field in &mut fields {
                    // Otherwise everybody's records would be there to choose from.
                    if let Record(target) = field.ty {
                        // And in the open the link would tell whose they are.
                        field.mark = field.mark.trim_start_matches("public ");
                        let theirs = self.app.data[target].owner.clone();
                        field.filter = format!(" where {theirs} == me");
                        if field.default.is_empty()
                            && !field.mark.contains("optional")
                            && !theirs.contains('.')
                            && self.dice.one_in(2)
                        {
                            owner = format!("{}.{theirs}", field.name);
                        }
                    }
                }
            }
            if owned || self.app.mode == Mode::Roles && !self.dice.one_in(3) {
                fields.push(Field {
                    name: format!("{letter}9"),
                    ty: if owned { Person } else { Text },
                    mark: "",
                    default: MINE,
                    filter: String::new(),
                    stepped: false,
                });
            }
            self.app.data.push(Data {
                name: format!("{}{id}x", letter.to_uppercase()),
                fields,
                lines: if owned {
                    let who = format!("by {owner}, Boss");
                    vec![format!("seen {who}"), format!("changed {who}")]
                } else {
                    Vec::new()
                },
                named: self.dice.one_in(2),
                owner,
                places: None,
                receipt: None,
            });
        }
        if self.app.owned && self.dice.one_in(2) {
            self.line_for(id);
        }
        if self.app.owned && !self.dice.one_in(3) {
            self.sent_in(id);
        }
    }

    fn screens(&mut self) {
        let all: Vec<String> = self
            .app
            .data
            .iter()
            .flat_map(|d| {
                d.fields.iter().filter(|f| f.protected()).flat_map(|f| {
                    let name = format!("{}.{}", d.name, f.name);
                    let person = f.stepped.then(|| format!("{name}.person"));
                    [Some(name), person].into_iter().flatten()
                })
            })
            .collect();
        for index in 0..3 + self.dice.roll(2) {
            // The first one may use everything, so that every form has a place. The second needs no purpose.
            let uses = match index {
                0 => all.clone(),
                1 => Vec::new(),
                _ => all
                    .iter()
                    .filter(|field| {
                        // Without what leads to the owner it can only show what is public.
                        let leads = self.app.data.iter().any(|d| {
                            let mut path = d.owner.split('.');
                            path.next()
                                .is_some_and(|f| **field == format!("{}.{f}", d.name))
                                || path
                                    .next()
                                    .is_some_and(|f| field.ends_with(&format!(".{f}")))
                        });
                        leads || !self.dice.one_in(3)
                    })
                    .cloned()
                    .collect(),
            };
            let who = match index {
                _ if self.app.mode == Mode::Open => &[],
                1 => BOTH,
                _ => *self.dice.pick(&SOME),
            };
            self.app.screens.push(Screen {
                name: format!("S{index}"),
                uses,
                who,
                anyone: false,
                api: self.app.apis.has(index),
                body: Vec::new(),
            });
        }
        if self.app.mode != Mode::Open && !self.dice.one_in(3) {
            self.for_anyone();
        }
    }

    /// A screen without login. Most often it has a form, for data that asks for no other record.
    fn for_anyone(&mut self) {
        let first = usize::from(self.app.mode == Mode::Space);
        let open = self
            .app
            .data
            .iter()
            .enumerate()
            .skip(first)
            .filter(|(_, d)| {
                // Also a link that starts empty needs the right to read what it can point to. And someone without a
                // login cannot own a record.
                !d.fields.iter().any(|f| matches!(f.ty, Record(_) | Person))
            });
        let open: Vec<usize> = open.map(|(index, _)| index).collect();
        let (mut uses, mut body) = (Vec::new(), Vec::new());
        let api = self.app.apis.has(self.app.screens.len());
        if !open.is_empty() && !self.dice.one_in(if self.app.owned { 8 } else { 4 }) {
            let index = *self.dice.pick(&open);
            if !self.dice.one_in(4) {
                self.receipt(index);
            }
            let data = &self.app.data[index];
            let asked = data.fields.iter().filter(|f| f.default.is_empty());
            let asked = asked.filter(|f| f.protected());
            uses = asked.map(|f| format!("{}.{}", data.name, f.name)).collect();
            let form = format!("form {}", data.name);
            body.push(placed(api, &mut self.names, form));
        }
        self.app.screens.push(Screen {
            name: format!("S{}", self.app.screens.len()),
            uses,
            who: BOTH,
            anyone: true,
            api,
            body,
        });
    }

    fn open_line(&self) -> Option<usize> {
        let mut all = self.app.data.iter();
        all.position(|d| self.app.owned && d.name.starts_with('E'))
    }

    fn receipt(&mut self, data: usize) {
        let linked = |f: &Field| f.ty == Record(data);
        let linked = self.app.data.iter().any(|d| d.fields.iter().any(linked));
        let fields = &self.app.data[data].fields;
        let mut changes: Vec<String> = fields
            .iter()
            .filter(|f| f.default.is_empty())
            .map(|f| f.name.clone())
            .collect();
        changes.retain(|_| !self.dice.one_in(3));
        let cancel = !linked && self.dice.one_in(2);
        self.app.data[data].receipt = Some(Receipt { changes, cancel });
    }

    /// The values that can be read here. Now and then one that the screen has no right to.
    fn paths(&mut self, scope: &Scope) -> Vec<(String, Type)> {
        let anyone = !scope.function && self.app.screens[scope.screen].anyone;
        let reckless = self.dice.one_in(if anyone { 3 } else { 12 });
        let app = &self.app;
        let may = |data: usize, field: &Field| {
            let name = format!("{}.{}", app.data[data].name, field.name);
            reckless || scope.function || !field.protected() || app.screens[scope.screen].may(&name)
        };
        let mut found = scope.names.clone();
        if app.mode == Mode::Roles {
            found.push(("me".into(), Text));
            if app.owned {
                found.push(("me".into(), Person));
            }
        }
        let mut records: Vec<(String, usize)> =
            scope.open.iter().map(|d| (String::new(), *d)).collect();
        if let Some(data) = scope.open.last() {
            found.push(("it".into(), Record(*data)));
        }
        records.extend(scope.names.iter().filter_map(|(name, ty)| match ty {
            Record(data) => Some((format!("{name}."), *data)),
            _ => None,
        }));
        for (before, data) in records {
            for field in app.data[data].fields.iter().filter(|f| may(data, f)) {
                let path = format!("{before}{}", field.name);
                if let Record(target) = field.ty {
                    for far in app.data[target].fields.iter().filter(|f| may(target, f)) {
                        found.push((format!("{path}.{}", far.name), far.ty));
                    }
                }
                found.push((path, field.ty));
            }
            // Whether they may be read here depends on much, so that is left to the check.
            if app.data[data].places.is_some() && !scope.function {
                found.push((format!("{before}placed"), Bool));
                found.push((format!("{before}waiting"), Int));
            }
        }
        found
    }

    fn path(&mut self, scope: &Scope, ty: Type) -> Option<String> {
        let mut found = self.paths(scope);
        found.retain(|(_, t)| *t == ty);
        (!found.is_empty()).then(|| self.dice.pick(&found).0.clone())
    }

    fn literal(&mut self, ty: Type) -> String {
        let choices: &[&str] = match ty {
            Text => &["\"Anna\"", "\"Bo\"", "\"\""],
            Int => &["0", "1", "2", "3"],
            Bool => &["true", "false"],
            Date => &["today", "2026-12-01", "2030-05-05"],
            Time => &["09:00", "12:30"],
            Choice => &["\"Low\"", "\"High\""],
            Decimal => &["0.50", "1.00", "2.50"],
            // Nothing can be written directly. The check stops it, which costs only the piece.
            Choices => &["\"Low\""],
            Record(_) => &["none"],
            Person => &["me"],
        };
        self.dice.pick(choices).to_string()
    }

    fn value(&mut self, scope: &Scope, ty: Type, depth: usize) -> String {
        if depth > 0 && self.dice.one_in(3) {
            let next = depth - 1;
            if self.dice.one_in(2)
                && let Some(call) = self.call(scope, Some(ty), next)
            {
                return call;
            }
            if matches!(ty, Int | Decimal | Date | Time)
                && scope.counts
                && self.dice.one_in(3)
                && let Some(found) = self.extreme(scope, ty, next)
            {
                return found;
            }
            match ty {
                Text if self.dice.one_in(6) => {
                    return format!("lower({})", self.value(scope, Text, next));
                }
                Int if self.dice.one_in(6) => {
                    let ty = *self.dice.pick(&[Text, Choices]);
                    return format!("length({})", self.value(scope, ty, next));
                }
                Int if self.dice.one_in(6) => {
                    return format!("round({}, 0)", self.value(scope, Decimal, next));
                }
                Decimal if self.dice.one_in(3) => {
                    return format!(
                        "({} / {} else {})",
                        self.value(scope, Decimal, next),
                        self.value(scope, Int, next),
                        self.value(scope, Decimal, 0)
                    );
                }
                Decimal => {
                    let (sign, other) =
                        *self
                            .dice
                            .pick(&[("+", Decimal), ("-", Decimal), ("*", Int)]);
                    return format!(
                        "({} {sign} {})",
                        self.value(scope, Decimal, next),
                        self.value(scope, other, next)
                    );
                }
                Text if self.dice.one_in(3) => {
                    let ty = *self.dice.pick(&[Text, Int, Date, Decimal, Choices]);
                    if let (Some(a), Some(b)) = (self.path(scope, ty), self.path(scope, Text)) {
                        return format!("\"{{{a}}} and {{{b}}}\"");
                    }
                }
                Text if self.dice.one_in(4) => {
                    return format!("mask({})", self.value(scope, Text, next));
                }
                Text => {
                    return format!(
                        "({} + {})",
                        self.value(scope, Text, next),
                        self.value(scope, Text, next)
                    );
                }
                Int if scope.counts && self.dice.one_in(2) => return self.total(scope, next),
                Int if self.dice.one_in(3) => {
                    return format!(
                        "({} - {})",
                        self.value(scope, Date, next),
                        self.value(scope, Date, next)
                    );
                }
                Int if self.dice.one_in(6) => {
                    let part = *self.dice.pick(&["year", "month", "weekday"]);
                    return format!("{part}({})", self.value(scope, Date, next));
                }
                Date if self.dice.one_in(4) => {
                    return format!("week({})", self.value(scope, Date, next));
                }
                Int if self.dice.one_in(3) => {
                    let sign = *self.dice.pick(&["/", "%"]);
                    return format!(
                        "({} {sign} {} else 0)",
                        self.value(scope, Int, next),
                        self.value(scope, Int, next)
                    );
                }
                Int => {
                    let sign = *self.dice.pick(&["+", "-", "*"]);
                    return format!(
                        "({} {sign} {})",
                        self.value(scope, Int, next),
                        self.value(scope, Int, next)
                    );
                }
                Bool => return self.condition(scope, next),
                Date => {
                    return format!(
                        "({} + {})",
                        self.value(scope, Date, next),
                        self.value(scope, Int, next)
                    );
                }
                _ => {}
            }
        }
        if !self.dice.one_in(6)
            && let Some(path) = self.path(scope, ty)
        {
            return path;
        }
        if ty == Text {
            let mut found = self.paths(scope);
            found.retain(|(_, ty)| !matches!(ty, Record(_)));
            if !found.is_empty() {
                return format!("\"{{{}}}\"", self.dice.pick(&found).0);
            }
        }
        self.literal(ty)
    }

    /// A call to one of the functions that give this.
    fn call(&mut self, scope: &Scope, result: Option<Type>, depth: usize) -> Option<String> {
        let funcs = self.app.funcs.iter().filter(|f| f.result == result);
        let funcs: Vec<_> = funcs.map(|f| (f.name.clone(), f.params.clone())).collect();
        if funcs.is_empty() {
            return None;
        }
        let (name, params) = self.dice.pick(&funcs).clone();
        let given: Vec<_> = params
            .iter()
            .map(|ty| self.value(scope, *ty, depth))
            .collect();
        Some(format!("{name}({})", given.join(", ")))
    }

    fn total(&mut self, scope: &Scope, depth: usize) -> String {
        let data = self.some_data();
        let mut inner = scope.clone();
        inner.open.push(data);
        let filter = self.filter(&inner, depth);
        let name = self.app.data[data].name.clone();
        let numbers: Vec<String> = self.app.data[data]
            .fields
            .iter()
            .filter(|f| f.ty == Int)
            .map(|f| f.name.clone())
            .collect();
        if self.dice.one_in(3)
            && let Some(sum) = self.calculation(&inner, data, &filter, depth)
        {
            return sum;
        }
        if !numbers.is_empty() && self.dice.one_in(2) {
            return format!("sum({name}.{}{filter})", self.dice.pick(&numbers));
        }
        format!("count({name}{filter})")
    }

    /// A sum that calculates. It starts with the name of the data, so that it says what to add.
    fn calculation(
        &mut self,
        scope: &Scope,
        data: usize,
        filter: &str,
        depth: usize,
    ) -> Option<String> {
        let name = self.app.data[data].name.clone();
        let mut inner = scope.clone();
        inner.names.push((name.clone(), Record(data)));
        // Now and then with what the screen has no right to, or the check would seldom stop one.
        let mut from = inner.clone();
        from.function |= self.dice.one_in(4);
        let mut found = self.paths(&from);
        found.retain(|(path, ty)| *ty == Int && path.starts_with(&format!("{name}.")));
        if found.is_empty() {
            return None;
        }
        let first = self.dice.pick(&found).0.clone();
        let sign = *self.dice.pick(&["+", "-", "*", "*"]);
        let other = self.value(&inner, Int, depth);
        Some(format!("sum(({first} {sign} {other}){filter})"))
    }

    /// The smallest, the largest or the average. What it is when there is nothing can tell something too.
    fn extreme(&mut self, scope: &Scope, ty: Type, depth: usize) -> Option<String> {
        let data = self.some_data();
        let name = self.app.data[data].name.clone();
        let mut inner = scope.clone();
        inner.open.push(data);
        let filter = self.filter(&inner, depth);
        // Now and then with what the screen has no right to, or the check would seldom stop one.
        let mut from = inner;
        from.names.push((name.clone(), Record(data)));
        from.function |= self.dice.one_in(4);
        let mut found = self.paths(&from);
        found.retain(|(path, t)| *t == ty && path.starts_with(&format!("{name}.")));
        if found.is_empty() {
            return None;
        }
        let what = self.dice.pick(&found).0.clone();
        let words: &[&str] = match ty {
            Int | Decimal => &["least", "most", "average"],
            _ => &["least", "most"],
        };
        let word = *self.dice.pick(words);
        let other = self.value(scope, ty, 0);
        Some(format!("({word}({what}{filter}) else {other})"))
    }

    /// Whether the record is the person's own, where there is someone to ask about.
    fn own(&mut self, scope: &Scope) -> Option<String> {
        let data = *scope.open.last()?;
        if self.app.owned {
            let owner = &self.app.data[data].owner;
            return (!owner.is_empty()).then(|| format!("{owner} == me"));
        }
        let mut fields = self.app.data[data].fields.iter();
        let mine = fields.find(|f| f.default == MINE)?.name.clone();
        let own = format!("{}.{mine}", self.app.data[data].name);
        // Most screens that may not use it are not worth trying.
        if !scope.function && !self.app.screens[scope.screen].may(&own) && !self.dice.one_in(6) {
            return None;
        }
        Some(format!("{mine} == me"))
    }

    fn condition(&mut self, scope: &Scope, depth: usize) -> String {
        if self.app.mode == Mode::Roles && self.dice.one_in(8) {
            let who = *self.dice.pick(&["Anna", "Bo", "Cecilia"]);
            return format!("me == \"{who}\"");
        }
        match self.dice.roll(if depth > 0 { 9 } else { 4 }) {
            4 => format!(
                "({} and {})",
                self.condition(scope, depth - 1),
                self.condition(scope, depth - 1)
            ),
            5 => format!(
                "({} or {})",
                self.condition(scope, depth - 1),
                self.condition(scope, depth - 1)
            ),
            6 => format!("(not {})", self.condition(scope, depth - 1)),
            7 if scope.counts => {
                let sign = *self.dice.pick(&["==", ">"]);
                let least = self.dice.roll(2);
                format!("{} {sign} {least}", self.total(scope, depth - 1))
            }
            8 if self.app.funcs.iter().any(|f| f.result == Some(Bool)) => self
                .call(scope, Some(Bool), depth - 1)
                .unwrap_or_else(|| "true".into()),
            _ => {
                let mut found = self.paths(scope);
                // A link is most often what decides, and two records of the same kind can be the same one.
                if self.dice.one_in(3) {
                    found.retain(|(_, ty)| matches!(ty, Record(_)));
                }
                if found.is_empty() {
                    let data = self.some_data();
                    let least = self.literal(Int);
                    return format!("count({}) > {least}", self.app.data[data].name);
                }
                let (path, ty) = self.dice.pick(&found).clone();
                if ty == Bool {
                    return path;
                }
                if ty == Choices {
                    return format!("{path} has \"{}\"", self.dice.pick(&["Low", "High"]));
                }
                if ty == Text && self.dice.one_in(4) {
                    return format!("{path} has {}", self.value(scope, Text, 0));
                }
                let sign = match ty {
                    Int | Date | Time | Decimal => *self.dice.pick(&["==", "!=", "<", ">="]),
                    _ => *self.dice.pick(&["==", "==", "!="]),
                };
                // Something to compare with that is not the same thing again.
                found.retain(|(other, t)| *t == ty && *other != path);
                let other = if found.is_empty() || !matches!(ty, Record(_)) && self.dice.one_in(2) {
                    self.literal(ty)
                } else {
                    self.dice.pick(&found).0.clone()
                };
                format!("{path} {sign} {other}")
            }
        }
    }

    fn filter(&mut self, scope: &Scope, depth: usize) -> String {
        if self.dice.one_in(4) {
            String::new()
        } else if (self.app.owned && !self.dice.one_in(4) || self.dice.one_in(3))
            && let Some(own) = self.own(scope)
        {
            if self.dice.one_in(3) {
                return format!(" where {own} and {}", self.condition(scope, 0));
            }
            format!(" where {own}")
        } else {
            format!(" where {}", self.condition(scope, depth))
        }
    }

    /// What a button does.
    fn steps(&mut self, scope: &Scope, record: Option<usize>, depth: usize) -> String {
        let mut scope = scope.clone();
        let mut out = String::new();
        for _ in 0..1 + self.dice.roll(2) {
            let step = match self.dice.roll(if depth > 0 { 11 } else { 5 }) {
                0..=2 if record.is_some() => {
                    let data = record.unwrap_or_default();
                    let index = self.dice.roll(self.app.data[data].fields.len());
                    let (name, ty) = (
                        self.app.data[data].fields[index].name.clone(),
                        self.app.data[data].fields[index].ty,
                    );
                    // A value that is always the same tells the most about what decided it.
                    let value = if self.dice.one_in(2) && !matches!(ty, Record(_)) {
                        self.literal(ty)
                    } else {
                        self.value(&scope, ty, 1)
                    };
                    format!("{name} = {value}")
                }
                0 | 3 => {
                    let call = if self.dice.one_in(2) {
                        None
                    } else {
                        self.call(&scope, None, 1)
                    };
                    call.unwrap_or_else(|| {
                        let value = self.value(&scope, Text, 1);
                        if self.app.mode != Mode::Space && self.dice.one_in(2) {
                            format!("send Elsewhere {{ value: {value} }}")
                        } else {
                            format!("log({value})")
                        }
                    })
                }
                4 if record.is_some() => "remove".into(),
                1 | 2 | 4 | 5 => {
                    let data = self.some_data();
                    let mut values = String::new();
                    for index in 0..self.app.data[data].fields.len() {
                        let field = &self.app.data[data].fields[index];
                        let (name, ty) = (field.name.clone(), field.ty);
                        let needed = field.default.is_empty() && !field.mark.contains("optional");
                        if needed || self.dice.one_in(2) {
                            let _ = write!(values, " {name} = {}", self.value(&scope, ty, 1));
                        }
                    }
                    format!("add {} {{{values} }}", self.app.data[data].name)
                }
                6 | 7 => {
                    let data = self.some_data();
                    let mut inner = scope.clone();
                    inner.open.push(data);
                    let mut named = String::new();
                    if self.dice.one_in(2) {
                        let name = self.name("r");
                        named = format!(" as {name}");
                        inner.names.push((name, Record(data)));
                    }
                    let filter = self.filter(&inner, 1);
                    let steps = self.steps(&inner, Some(data), depth - 1);
                    format!(
                        "change {}{named}{filter} {{ {steps}}}",
                        self.app.data[data].name
                    )
                }
                8 => {
                    let data = self.some_data();
                    let mut inner = scope.clone();
                    inner.open.push(data);
                    let filter = self.filter(&inner, 1);
                    format!("remove {}{filter}", self.app.data[data].name)
                }
                9 => {
                    let ty = *self.dice.pick(&[Text, Int, Bool, Date, Decimal]);
                    let value = self.value(&scope, ty, 1);
                    let name = self.name("v");
                    scope.names.push((name.clone(), ty));
                    format!("let {name} = {value}")
                }
                _ => {
                    let mut text = format!(
                        "if {} {{ {}}}",
                        self.condition(&scope, 1),
                        self.steps(&scope, record, depth - 1)
                    );
                    if self.dice.one_in(3) {
                        let _ =
                            write!(text, " else {{ {}}}", self.steps(&scope, record, depth - 1));
                    }
                    text
                }
            };
            out.push_str(&step);
            out.push_str("\n    ");
        }
        out
    }

    /// One thing on a screen, with what it holds.
    fn element(&mut self, scope: &Scope, depth: usize) -> String {
        let record = scope.open.last().copied();
        match self.dice.roll(if depth > 0 { 18 } else { 7 }) {
            0..=2 => {
                let ty = *self
                    .dice
                    .pick(&[Text, Text, Int, Bool, Date, Time, Choice, Decimal, Choices]);
                let word = *self
                    .dice
                    .pick(&["text", "text", "text", "warning", "phone", "map"]);
                let value = self.value(scope, ty, 2);
                self.shown(scope, word, value)
            }
            // Someone without a login has no buttons.
            3..=5 if !self.app.screens[scope.screen].anyone => {
                let name = self.name("Button ");
                let mut asks = String::new();
                let mut who = String::new();
                if self.app.screens[scope.screen].who.len() > 1 && self.dice.one_in(4) {
                    let role = *self.dice.pick(BOTH);
                    who = format!(" who {role}");
                    self.app.buttons.push((name.clone(), role));
                }
                if let Some(data) = record
                    && self.dice.one_in(3)
                {
                    // The Boss may give a record to somebody else, who then sees what is in it.
                    let fields = &self.app.data[data].fields;
                    let fields = &fields[..fields.len() - usize::from(self.app.owned)];
                    let one = self.dice.roll(fields.len());
                    let two = self.dice.roll(fields.len());
                    asks = format!(" asks {}", fields[one].name);
                    if one != two && self.dice.one_in(3) {
                        let _ = write!(asks, ", {}", fields[two].name);
                    }
                    if self.dice.one_in(3) {
                        return format!("{}{asks}{who}", button(self.api(scope), &name));
                    }
                }
                format!(
                    "{}{asks}{who} {{\n    {}}}",
                    button(self.api(scope), &name),
                    self.steps(scope, record, 2)
                )
            }
            3..=6 => {
                let mut screen = self.dice.roll(self.app.screens.len());
                // An api has no page to open.
                if self.app.screens[screen].api {
                    screen = scope.screen;
                }
                let value = self.value(scope, Text, 1);
                self.shown(scope, &format!("open S{screen}"), value)
            }
            7 | 8 => {
                let mut text = format!(
                    "if {} {{\n  {}\n  }}",
                    self.condition(scope, 1),
                    self.element(scope, depth - 1)
                );
                if self.dice.one_in(3) {
                    let _ = write!(text, " else {{\n  {}\n  }}", self.element(scope, depth - 1));
                }
                text
            }
            9 => {
                let ty = *self.dice.pick(&[Text, Int, Bool, Date, Decimal]);
                let value = self.value(scope, ty, 2);
                let name = self.name("v");
                let mut inner = scope.clone();
                inner.names.push((name.clone(), ty));
                format!(
                    "let {name} = {value}\n  {}",
                    self.element(&inner, depth - 1)
                )
            }
            10 if self.dice.one_in(4) => {
                let data = self.some_data();
                let inner = Scope {
                    open: vec![data],
                    ..scope.clone()
                };
                let filter = self.filter(&inner, 1);
                let path = self.path(&inner, Text).unwrap_or_else(|| "it".into());
                if self.api(scope) {
                    let value = if path == "it" { "1".into() } else { path };
                    let value = self.placed(scope, value);
                    let list = format!("list {}{filter} {{ {value} }}", self.app.data[data].name);
                    return self.placed(scope, list);
                }
                format!("export {}{filter} {{ {path} }}", self.app.data[data].name)
            }
            10 => {
                let data = self.some_data();
                let form = format!("form {}", self.app.data[data].name);
                self.placed(scope, form)
            }
            _ => {
                let data = self.some_data();
                let mut inner = scope.clone();
                inner.open.push(data);
                let mut named = String::new();
                if self.dice.one_in(2) {
                    let name = self.name("r");
                    named = format!(" as {name}");
                    inner.names.push((name, Record(data)));
                }
                let filter = self.filter(&inner, 1);
                let mut order = String::new();
                if self.dice.one_in(6) {
                    let paths = self.paths(&Scope {
                        open: vec![data],
                        screen: scope.screen,
                        ..Scope::default()
                    });
                    let mut paths = paths.into_iter();
                    if let Some((path, _)) = paths.find(|(_, ty)| matches!(ty, Text | Int | Date))
                        && !self.api(scope)
                    {
                        order = format!(" search {path}");
                    }
                }
                if self.dice.one_in(3) {
                    let fields = &self.app.data[data].fields;
                    let field = &fields[self.dice.roll(fields.len())].name;
                    let _ = write!(
                        order,
                        " by {field}{}",
                        if self.dice.one_in(2) { " down" } else { "" }
                    );
                    let second = &fields[self.dice.roll(fields.len())].name;
                    if second != field && self.dice.one_in(2) {
                        let _ = write!(order, ", {second}");
                    }
                }
                let mut body = String::new();
                let mut stepped = self.app.data[data].fields.iter().filter(|f| f.stepped);
                if let Some(field) = stepped.next()
                    && !self.app.screens[scope.screen].api
                    && self.dice.one_in(2)
                {
                    let _ = write!(body, "\n  history {}", field.name);
                    let name = format!("{}.{}", self.app.data[data].name, field.name);
                    if self.app.mode != Mode::Open
                        && self
                            .dice
                            .one_in(if self.app.screens[scope.screen].tells(&name) {
                                2
                            } else {
                                16
                            })
                    {
                        body.push_str(PERSON);
                    }
                }
                for _ in 0..1 + self.dice.roll(3) {
                    let _ = write!(body, "\n  {}", self.element(&inner, depth - 1));
                }
                let list = format!(
                    "list {}{named}{filter}{order} {{{body}\n  }}",
                    self.app.data[data].name
                );
                self.placed(scope, list)
            }
        }
    }

    /// A button where the Boss copies from one person's record to those of others.
    fn passing(&mut self, scope: &Scope, data: usize) -> String {
        let (name, pressed) = (self.app.data[data].name.clone(), self.name("Button "));
        let mut inner = scope.clone();
        inner.open.push(data);
        // To the same field of the others it shows best.
        let same = !self.dice.one_in(3);
        let to = if same {
            data
        } else {
            self.dice.roll(self.app.data.len())
        };
        // All but the last field, which says whose the record is.
        let index = self.dice.roll(self.app.data[to].fields.len() - 1);
        let field = &self.app.data[to].fields[index];
        let (field, ty) = (field.name.clone(), field.ty);
        let value = if same {
            field.clone()
        } else {
            self.value(&inner, ty, 0)
        };
        // In the inner record a name without anything before it means its own field.
        let step = format!(
            "let v0 = {value} change {} {{ {field} = v0 }}",
            self.app.data[to].name
        );
        let start = button(self.api(scope), &pressed);
        self.app.buttons.push((pressed, "Boss"));
        self.placed(
            scope,
            format!("list {name} {{ {start} who Boss {{ {step} }} }}"),
        )
    }

    /// Something that whoever has a receipt may not know: what a role has noted, or who is logged in.
    fn unsaid(&mut self, scope: &Scope, data: usize) -> String {
        let fields = self.app.data[data].fields.iter();
        let own = fields.filter(|f| !f.default.is_empty() && !f.mark.starts_with("public"));
        let own: Vec<_> = own
            .filter(|f| !matches!(f.ty, Record(_) | Person))
            .map(|f| (f.name.clone(), f.ty))
            .collect();
        if self.app.mode == Mode::Roles && self.dice.one_in(3) {
            return format!("me == {}", self.dice.pick(&["\"Anna\"", "\"Bo\""]));
        }
        if own.is_empty() || self.dice.one_in(3) {
            return self.condition(scope, 0);
        }
        let (name, ty) = self.dice.pick(&own).clone();
        // One of the two that the first screen can set, or it would never hold.
        let value = if ty == Int {
            self.dice.pick(&["1", "2"]).to_string()
        } else {
            self.literal(ty)
        };
        format!("{name} == {value}")
    }

    /// Something that a role does to what has been sent in, which whoever sent it may see in the receipt.
    fn answering(&mut self, scope: &Scope, data: usize) -> String {
        let mut inner = scope.clone();
        inner.open.push(data);
        let filter = if self.dice.one_in(3) {
            self.filter(&inner, 0)
        } else {
            String::new()
        };
        let sent = self.app.data[data].fields.iter();
        let sent = sent.filter(|f| f.default.is_empty());
        let sent: Vec<_> = sent.map(|f| (f.name.clone(), f.ty)).collect();
        let (field, ty) = self.dice.pick(&sent).clone();
        let button = button(self.api(scope), &self.name("Button "));
        let what = self.dice.roll(6);
        let pressed = match what {
            0 | 1 => format!("{button} asks {field}"),
            2 | 3 => format!("{button} {{ remove }}"),
            _ => {
                let value = match self.dice.roll(4) {
                    0 if ty == Text && self.app.mode == Mode::Roles => "me".into(),
                    0 | 1 => self.value(&inner, ty, 1),
                    _ => self.literal(ty),
                };
                let mut step = format!("{field} = {value}");
                if self.dice.one_in(3) {
                    step = format!("if {} {{ {step} }}", self.unsaid(&inner, data));
                }
                format!("{button} {{ {step} }}")
            }
        };
        // What decides that a record goes shows only when something does.
        let pressed = if matches!(what, 2 | 3) || self.dice.one_in(2) {
            format!("if {} {{ {pressed} }}", self.unsaid(&inner, data))
        } else {
            pressed
        };
        let list = format!("list {}{filter} {{ {pressed} }}", self.app.data[data].name);
        self.placed(scope, list)
    }

    /// Who has a place and who waits, which tells how many places there are.
    fn waiting(&mut self, scope: &Scope) -> Option<String> {
        let linked = |d: &&Data| d.places.as_ref().is_some_and(|line| line.contains('.'));
        let mut all = self.app.data.iter();
        let data = all.clone().find(linked);
        let data = data.or_else(|| all.find(|d| d.places.is_some()))?;
        let name = data.name.clone();
        let both = self.shown(scope, "text", "\"{placed} {waiting}\"".into());
        Some(self.placed(scope, format!("list {name} {{ {both} }}")))
    }

    /// A button that ends the space, for some of what it is about.
    fn ending(&mut self, scope: &Scope) -> String {
        let mut inner = scope.clone();
        inner.open.push(0);
        let (filter, name) = (self.filter(&inner, 1), self.name("Button "));
        let data = self.app.data[0].name.clone();
        let start = button(self.api(scope), &name);
        let list = format!("list {data}{filter} {{ {start} {{ remove }} }}");
        self.placed(scope, list)
    }

    /// Something to fill in and press from the start: every protected field can be given a value.
    /// Often there is one kind of record that the screen without a purpose does not show. What happens
    /// to it may then depend on protected values, and that must not go further.
    fn start(&mut self) {
        let hidden = self.hidden;
        for (index, data) in self.app.data.iter().enumerate() {
            let name = &data.name;
            let mine = if data.owner.is_empty() {
                String::new()
            } else {
                format!(" where {} == me", data.owner)
            };
            let shown = |uses: Option<&[String]>, api: bool| {
                let may = |f: &Field| match uses {
                    // Also what is not protected is only for the owner, when it is not public.
                    Some([]) if data.closed() => f.mark.starts_with("public"),
                    Some(uses) => !f.protected() || uses.contains(&format!("{name}.{}", f.name)),
                    None => true,
                };
                let fields = data
                    .fields
                    .iter()
                    .filter(|f| may(f) && !matches!(f.ty, Record(_)));
                fields
                    .map(|f| format!("{}{}", if api { "" } else { "text " }, f.name))
                    .collect::<Vec<_>>()
                    .join(" ")
            };
            // Who made a record is worth the most when nobody can write it.
            let later = data
                .fields
                .iter()
                .filter(|f| f.protected() && !f.default.is_empty() && f.default != MINE);
            let later: Vec<_> = later.map(|f| f.name.as_str()).collect();
            let api = self.app.screens[0].api;
            let mut inside = shown(None, api);
            if !later.is_empty() {
                let _ = write!(
                    inside,
                    " {} asks {}",
                    button(api, "Fill in"),
                    later.join(", ")
                );
            }
            // What nobody types in is given one of two values, and the search presses one in each server.
            let kept = data.fields.iter().filter(|f| {
                mine.is_empty() && data.closed() && !f.protected() && !f.mark.starts_with("public")
            });
            for f in kept {
                let two = match f.ty {
                    Text => ["\"Anna\"", "\"Bo\""],
                    Int => ["1", "2"],
                    Bool => ["false", "true"],
                    Date => ["2026-12-01", "2030-05-05"],
                    Time => ["09:00", "12:30"],
                    Choice => ["\"Low\"", "\"High\""],
                    Decimal => ["1.00", "2.50"],
                    Record(_) | Person | Choices => continue,
                };
                for (number, value) in two.iter().enumerate() {
                    let name = &f.name;
                    let start = button(api, &format!("Set {name} {number}"));
                    let _ = write!(inside, " {start} {{ {name} = {value} }}");
                }
            }
            // The one record that a space is about is filled in by whoever starts it.
            if self.app.mode != Mode::Space || index > 0 {
                let form = placed(api, &mut self.names, format!("form {name}"));
                self.app.screens[0].body.push(form);
            }
            let list = format!("list {name}{mine} {{ {inside} }}");
            let list = placed(api, &mut self.names, list);
            self.app.screens[0].body.push(list);
            let shows = |f: &Field| f.mark.starts_with("public");
            if index != hidden && (!data.closed() || data.fields.iter().any(shows)) {
                let api = self.app.screens[1].api;
                let count = format!("{}count({name})", if api { "" } else { "text " });
                let count = placed(api, &mut self.names, count);
                self.app.screens[1].body.push(count);
            }
            for screen in &mut self.app.screens[1..] {
                let read: &[String] = if screen.anyone { &[] } else { &screen.uses };
                let open = shown(Some(read), screen.api);
                let skip = index == hidden || !read.is_empty() && self.dice.one_in(2);
                // What leads to the owner is protected, so a screen without a purpose cannot ask for one's own.
                let mine = if read.is_empty() { "" } else { &mine };
                if !open.is_empty() && !skip {
                    let list = format!("list {name}{mine} {{ {open} }}");
                    let list = placed(screen.api, &mut self.names, list);
                    screen.body.push(list);
                }
            }
        }
    }

    fn func(&mut self) -> Func {
        let types = [Text, Int, Bool, Record(0), Record(1), Record(1)];
        let count = *self.dice.pick(&[1, 2, 2, 3]);
        let params: Vec<Type> = (0..count).map(|_| *self.dice.pick(&types)).collect();
        let named = ["p", "q", "r"].iter().zip(&params);
        let result = (!self.dice.one_in(3)).then(|| *self.dice.pick(&[Text, Int, Bool]));
        let name = self.name("f");
        let scope = Scope {
            names: named.map(|(name, ty)| (name.to_string(), *ty)).collect(),
            function: true,
            ..Scope::default()
        };
        let mut taken = Vec::new();
        for (name, ty) in &scope.names {
            let personal = !matches!(ty, Record(_)) && self.dice.one_in(2);
            let mark = if personal { "personal " } else { "" };
            taken.push(format!("{name}: {mark}{}", self.written(*ty)));
        }
        let mut body = String::new();
        if let Some(ty) = result {
            if self.dice.one_in(2) {
                let _ = write!(
                    body,
                    "if {} {{ return {} }}\n  ",
                    self.condition(&scope, 1),
                    self.value(&scope, ty, 1)
                );
            }
            let _ = write!(body, "return {}", self.value(&scope, ty, 1));
        } else {
            body = format!("log({})", self.value(&scope, Text, 1));
            if self.dice.one_in(2) {
                body = format!("if {} {{ {body} }}", self.condition(&scope, 1));
            }
        }
        let secret = if self.dice.one_in(2) { "personal " } else { "" };
        let gives = result.map_or(" uses log".into(), |ty| {
            format!(" -> {secret}{}", self.written(ty))
        });
        let text = format!("fn {name}({}){gives} {{\n  {body}\n}}\n", taken.join(", "));
        Func {
            name,
            params,
            result,
            text,
        }
    }

    fn rule(&mut self, data: usize) -> String {
        let named = self.app.data[data].named;
        let scope = Scope {
            names: named
                .then(|| ("one".into(), Record(data)))
                .into_iter()
                .collect(),
            open: vec![data],
            function: true,
            counts: true,
            ..Scope::default()
        };
        let fields = &self.app.data[data].fields;
        let (one, two) = (self.dice.roll(fields.len()), self.dice.roll(fields.len()));
        if named && self.dice.one_in(2) {
            // What other records of the same kind there are decides.
            let (name, same) = (&self.app.data[data].name, &fields[one].name);
            return format!("check count({name} where {same} == one.{same}) < 2 \"Too many.\"");
        }
        // A rule that a change with a receipt sets off may read only what was sent.
        if let Some(receipt) = &self.app.data[data].receipt
            && !receipt.changes.is_empty()
            && self.dice.one_in(2)
        {
            let own = fields.iter().filter(|f| !f.default.is_empty());
            let own = own.filter(|f| !matches!(f.ty, Record(_) | Person));
            let own: Vec<_> = own.map(|f| (f.name.clone(), f.ty)).collect();
            let sent = receipt.changes[0].clone();
            let ty = fields.iter().find(|f| f.name == sent).map(|f| f.ty);
            if let Some(ty) = ty.filter(|_| !own.is_empty()) {
                let (name, other) = self.dice.pick(&own).clone();
                let (first, second) = (self.literal(ty), self.literal(other));
                return format!("check {sent} != {first} or {name} == {second} \"Not that.\"");
            }
        }
        match self.dice.roll(3) {
            0 => {
                let second = if one == two {
                    String::new()
                } else {
                    format!(", {}", fields[two].name)
                };
                let first = fields[one].name.clone();
                format!(
                    "unique {first}{second}{} \"Taken.\"",
                    self.filter(&scope, 0)
                )
            }
            1 => format!(
                "shown \"{{{}}}, {{{}}}\"",
                fields[one].name, fields[two].name
            ),
            _ => format!("check {} \"Not that.\"", self.condition(&scope, 1)),
        }
    }

    fn places(&mut self, data: usize) -> String {
        let app = &self.app;
        let mut limits = vec!["1".to_string(), "2".into()];
        let mut each = vec![String::new()];
        for field in &app.data[data].fields {
            if let Record(target) = field.ty
                && !field.mark.contains("optional")
            {
                each.push(format!(" for each {}", field.name));
                let numbers = app.data[target].fields.iter().filter(|f| f.ty == Int);
                limits.extend(numbers.map(|n| format!("{}.{}", field.name, n.name)));
            }
        }
        if self.open_line() == Some(data) {
            limits.drain(..2);
        }
        let limit = self.dice.pick(&limits).clone();
        let mut line = match limit.split_once('.') {
            Some((link, _)) => format!("places {limit} for each {link}"),
            None => format!("places {limit}{}", self.dice.pick(&each)),
        };
        let fields = &self.app.data[data].fields;
        let one = self.dice.roll(fields.len());
        let (name, ty) = (fields[one].name.clone(), fields[one].ty);
        // Your own number tells how many are ahead of you. That is what a line is for, so with records that belong
        // to people it may only depend on what everybody sees.
        let told = app.owned && !fields[one].mark.contains("public");
        if !matches!(ty, Record(_)) && !told && !self.dice.one_in(3) {
            let value = self.literal(ty);
            if value != "today" {
                let _ = write!(line, " where {name} != {value}");
            }
        }
        line
    }

    fn written(&self, ty: Type) -> String {
        match ty {
            Text => "Text".into(),
            Int => "Int".into(),
            Bool => "Bool".into(),
            Date => "Date".into(),
            Time => "Time".into(),
            Choice => "Choice(\"Low\", \"High\")".into(),
            Decimal => "Decimal(2)".into(),
            Choices => "Choices(\"Low\", \"High\")".into(),
            Person => "Person".into(),
            Record(data) => self.app.data[data].name.clone(),
        }
    }

    fn source(&self) -> String {
        let first = &self.app.data[0].name;
        let mut out = format!("app {first}\n");
        if self.app.mode != Mode::Open {
            let _ = writeln!(out, "roles {}", BOTH.join(", "));
        }
        if self.app.mode == Mode::Space {
            let _ = writeln!(out, "space {first} who anyone as Boss keep 30 days");
        }
        for data in &self.app.data {
            let named = if data.named { " as one" } else { "" };
            let _ = writeln!(out, "data {}{named} {{", data.name);
            for f in &data.fields {
                let _ = writeln!(
                    out,
                    "  {}: {}{}{}{}{}",
                    f.name,
                    f.mark,
                    self.written(f.ty),
                    f.filter,
                    f.default,
                    if f.stepped {
                        " steps { \"Low\" to \"High\" \"High\" to \"Low\" }"
                    } else {
                        ""
                    }
                );
            }
            for line in data.lines.iter().chain(&data.places) {
                let _ = writeln!(out, "  {line}");
            }
            if let Some(Receipt { changes, cancel }) = &data.receipt {
                let may = match (changes.is_empty(), cancel) {
                    (true, false) => "see".into(),
                    (true, true) => "cancel".into(),
                    (false, false) => format!("change {}", changes.join(", ")),
                    (false, true) => format!("change {} and cancel", changes.join(", ")),
                };
                let _ = writeln!(out, "  receipt may {may}");
            }
            out.push_str("}\n");
        }
        let who = |screen: &Screen| {
            if screen.who.is_empty() {
                String::new()
            } else {
                format!(" who {}", screen.who.join(", "))
            }
        };
        for screen in self.app.screens.iter().filter(|s| !s.uses.is_empty()) {
            let uses = screen.uses.join(", ") + "\n " + &who(screen);
            let _ = writeln!(
                out,
                "purpose W{} {{\n  reason \"Look for leaks in {}\"\n  uses {uses}\n}}",
                screen.name, screen.name
            );
        }
        for func in &self.app.funcs {
            out.push_str(&func.text);
        }
        for screen in &self.app.screens {
            let mut purpose = if screen.uses.is_empty() {
                who(screen)
            } else {
                format!(" for W{}", screen.name)
            };
            if screen.anyone {
                purpose = purpose.replace(&who(screen), "") + " who anyone";
            }
            let word = if screen.api { "api" } else { "screen" };
            let _ = writeln!(out, "{word} {}{purpose} {{", screen.name);
            for element in &screen.body {
                let _ = writeln!(out, "  {element}");
            }
            out.push_str("}\n");
        }
        if out.contains("send Elsewhere {") {
            out.push_str("receiver Elsewhere \"Other system\" { value: Text }\n");
        }
        out
    }

    /// Adds something random and returns what it was and how to take it back.
    /// How long records are kept. tests/leaks.mjs moves the clock past it, so that what goes is noticed.
    fn kept_for(&mut self) -> (String, Undo) {
        let first = usize::from(self.app.mode == Mode::Space);
        let count = self.app.data.len();
        let data = first + self.dice.roll(count - first);
        let has = self.app.data[data]
            .lines
            .iter()
            .any(|l| l.starts_with("keep "));
        if has {
            return (String::new(), Box::new(|_| {}));
        }
        let fields = self.app.data[data].fields.iter();
        let dates: Vec<_> = fields
            .filter(|f| f.ty == Date)
            .map(|f| f.name.clone())
            .collect();
        let line = match dates.is_empty() || self.dice.one_in(3) {
            true => "keep 1 days".to_string(),
            false => format!("keep 1 days after {}", self.dice.pick(&dates)),
        };
        self.app.data[data].lines.push(line.clone());
        (line, Box::new(move |app| drop(app.data[data].lines.pop())))
    }

    /// The shortest way past the marks: a function that gives back what it got as something open,
    /// for a field that others see. The log would also be stopped because the button can fail.
    fn handed_on(&mut self) -> (String, Undo) {
        let mut found = Vec::new();
        for (at, screen) in self.app.screens.iter().enumerate() {
            for data in self.app.data.iter().filter(|_| !screen.anyone) {
                for field in &data.fields {
                    let used = screen
                        .uses
                        .contains(&format!("{}.{}", data.name, field.name));
                    let same = |f: &&Field| f.ty == field.ty && f.mark.starts_with("public");
                    let open = data.fields.iter().find(same);
                    let plain = used && matches!(field.ty, Text | Int | Bool);
                    if let Some(open) = open.filter(|_| plain) {
                        let whose = match data.owner.is_empty() {
                            true => String::new(),
                            false => format!(" where {} == me", data.owner),
                        };
                        let list = format!("list {}{whose}", data.name);
                        found.push((at, list, field.name.clone(), open.name.clone(), field.ty));
                    }
                }
            }
        }
        if found.is_empty() {
            return (String::new(), Box::new(|_| {}));
        }
        let (screen, list, field, open, ty) = self.dice.pick(&found).clone();
        let scope = Scope {
            screen,
            ..Scope::default()
        };
        let (name, kind) = (self.name("f"), self.written(ty));
        let text = format!("fn {name}(p: {kind}) -> {kind} {{\n  return p\n}}\n");
        let button = button(self.api(&scope), &self.name("Button "));
        let list = format!("{list} {{ {button} {{ {open} = {name}({field}) }} }}");
        let list = self.placed(&scope, list);
        self.app.funcs.push(Func {
            name,
            params: vec![ty],
            result: Some(ty),
            text: text.clone(),
        });
        self.app.screens[screen].body.push(list.clone());
        let undo = move |app: &mut App| {
            app.funcs.pop();
            app.screens[screen].body.pop();
        };
        (text + &list, Box::new(undo))
    }

    fn grow(&mut self) -> (String, Undo) {
        match self.dice.roll(10) {
            9 => self.kept_for(),
            8 => {
                let mut data = self.some_data();
                // An open line for something that is not open is where the number of places can get out.
                let open = self.open_line().filter(|_| self.dice.one_in(2));
                data = open.unwrap_or(data);
                let line = self.places(data);
                let before = self.app.data[data].places.replace(line.clone());
                (line, Box::new(move |app| app.data[data].places = before))
            }
            0 if self.dice.one_in(8) => self.handed_on(),
            0 => {
                let func = self.func();
                let (name, params, result) = (func.name.clone(), func.params.clone(), func.result);
                let text = func.text.clone();
                self.app.funcs.push(func);
                let screen = if self.dice.one_in(2) {
                    0
                } else {
                    self.dice.roll(self.app.screens.len())
                };
                let data = match params[0] {
                    Record(data) => data,
                    _ => self.some_data(),
                };
                let scope = Scope {
                    screen,
                    open: vec![data],
                    counts: true,
                    ..Scope::default()
                };
                let mut given = Vec::new();
                for param in params {
                    given.push(if param == Record(data) {
                        "it".into()
                    } else {
                        self.value(&scope, param, 0)
                    });
                }
                let call = format!("{name}({})", given.join(", "));
                let fields = &self.app.data[data].fields;
                let same: Vec<_> = fields
                    .iter()
                    .filter(|f| Some(f.ty) == result)
                    .map(|f| f.name.clone())
                    .collect();
                let step = match result {
                    None => call,
                    Some(_) if !same.is_empty() => format!("{} = {call}", self.dice.pick(&same)),
                    Some(_) => format!("log(\"{{{call}}}\")"),
                };
                let button = button(self.api(&scope), &self.name("Button "));
                let list = format!(
                    "list {} {{ {button} {{ {step} }} }}",
                    self.app.data[data].name
                );
                let list = self.placed(&scope, list);
                self.app.screens[screen].body.push(list.clone());
                let undo = move |app: &mut App| {
                    app.funcs.pop();
                    app.screens[screen].body.pop();
                };
                (text + &list, Box::new(undo))
            }
            1 => {
                let data = self.some_data();
                let rule = self.rule(data);
                self.app.data[data].lines.push(rule.clone());
                (rule, Box::new(move |app| drop(app.data[data].lines.pop())))
            }
            2 => {
                let data = self.some_data();
                let links: Vec<(usize, usize)> = self.app.data[data]
                    .fields
                    .iter()
                    .enumerate()
                    .filter_map(|(i, f)| match f.ty {
                        Record(target) if f.default.is_empty() => Some((i, target)),
                        _ => None,
                    })
                    .collect();
                if links.is_empty() {
                    return (String::new(), Box::new(|_| {}));
                }
                let (field, target) = *self.dice.pick(&links);
                let scope = Scope {
                    open: vec![target],
                    function: true,
                    counts: true,
                    ..Scope::default()
                };
                let mut filter = format!(" where {}", self.condition(&scope, 1));
                if self.app.owned {
                    // To choose somebody else's record is to let them see what is filled in.
                    let mine = &self.app.data[target].owner;
                    filter = format!(" where {mine} == me and {}", &filter[7..]);
                }
                let place = &mut self.app.data[data].fields[field].filter;
                let before = std::mem::replace(place, filter.clone());
                let undo = move |app: &mut App| app.data[data].fields[field].filter = before;
                (filter, Box::new(undo))
            }
            _ => {
                // Most happens where there is something to protect.
                let screen = if self.dice.one_in(3) {
                    0
                } else {
                    self.dice.roll(self.app.screens.len())
                };
                let scope = Scope {
                    screen,
                    counts: true,
                    ..Scope::default()
                };
                let data = self.some_data();
                let mut inner = scope.clone();
                inner.open.push(data);
                // Alone on a line a sum shows best what it tells.
                let sum = self
                    .dice
                    .one_in(8)
                    .then(|| self.calculation(&inner, data, "", 0));
                let sent = self.sent().filter(|_| !self.app.screens[screen].anyone);
                let element = match sum.flatten() {
                    None if sent.is_some() && self.dice.one_in(4) => {
                        self.answering(&scope, sent.unwrap_or_default())
                    }
                    None if self
                        .dice
                        .one_in(if self.open_line().is_some() { 6 } else { 12 })
                        && self.app.data.iter().any(|d| d.places.is_some()) =>
                    {
                        self.waiting(&scope).unwrap_or_default()
                    }
                    None if self.app.owned && self.dice.one_in(5) => self.passing(&scope, data),
                    Some(sum) => self.shown(&scope, "text", sum),
                    None if self.app.mode == Mode::Space && self.dice.one_in(8) => {
                        self.ending(&scope)
                    }
                    None => self.element(&scope, 2),
                };
                self.app.screens[screen].body.push(element.clone());
                let mut text = element;
                if self.app.screens[screen].anyone {
                    text.push_str(ANYONE);
                }
                let undo = move |app: &mut App| drop(app.screens[screen].body.pop());
                (text, Box::new(undo))
            }
        }
    }
}

/// What a screen without login says.
const ANYONE: &str = " who anyone {";
/// What a history says when it tells who took each step.
const PERSON: &str = " with person";

/// What a program, or a piece of one, uses of what needs people or came later in the language.
fn features(text: &str) -> Vec<&'static str> {
    // A space says how long it is kept with another number.
    let keeps = text.contains("keep 1 days");
    let me = |text: &str| {
        text.split(|c: char| !c.is_alphanumeric())
            .any(|w| w == "me")
    };
    let mut found = Vec::new();
    let mut add = |name, there: bool| found.extend(there.then_some(name));
    add("me", me(text) || text.contains(PERSON));
    add("anyone", text.contains(ANYONE));
    add("button who", text.contains("\" who ") || asks_who(text));
    add("several values", text.contains(", q: "));
    add("as in rules", text.contains("one."));
    add("sum that calculates", text.contains("sum(("));
    let numbers = ["0.50", "1.00", "2.50", "round("];
    add("decimals", numbers.iter().any(|word| text.contains(word)));
    add("has", text.contains(" has "));
    let folds = ["least(", "most(", "average("];
    add(
        "least, most or average",
        folds.iter().any(|word| text.contains(word)),
    );
    add("history with person", text.contains(PERSON));
    add("keep", keeps);
    found
}

/// `button "x" asks a who Boss`, or in an api `x: button asks a who Boss`
fn asks_who(text: &str) -> bool {
    let mut lines = text.lines();
    lines.any(|l| (l.contains("button \"") || l.contains(": button")) && l.contains(" who "))
}

/// Changing somebody else's record, choosing among all accounts and downloads for anyone. None of them moves a value
/// to where it can be seen in these programs, so tests/owners.test.mjs and tests/export.test.mjs try them.
const WRITES: [&str; 3] = ["P017", "P019", "P020"];

/// Errors that stop a leak although they do not start with P.
fn protects(code: &str) -> bool {
    code.starts_with('P') || code == "E074"
}

/// The finished JavaScript, the codes of what is wrong, and what is said about it. Code that is not needed is no matter here.
fn compile(source: &str) -> (String, Vec<&'static str>, String) {
    let Ok(lexed) = lexer::lex(source) else {
        return (String::new(), vec!["E000"], String::new());
    };
    let mut tree = match parser::parse(&lexed.tokens) {
        Ok(tree) => tree,
        Err(diags) => {
            let codes = diags.iter().map(|d| d.code).collect();
            return (String::new(), codes, String::new());
        }
    };
    let mut diags = detect::apply(&mut tree);
    let (program, found) = check::check(&tree);
    diags.extend(found);
    diags.extend(slop::tree(&tree));
    let mut codes: Vec<_> = diags
        .iter()
        .map(|d| d.code)
        .filter(|c| !c.starts_with('S'))
        .collect();
    codes.sort_unstable();
    codes.dedup();
    let code = if codes.iter().all(|c| protects(c)) {
        codegen::program(&program)
    } else {
        String::new()
    };
    let said: Vec<_> = diags
        .iter()
        .filter(|d| protects(d.code))
        .map(|d| d.message.as_str())
        .collect();
    (code, codes, said.join(" "))
}

fn quoted(text: &str) -> String {
    let mut out = String::from("\"");
    for c in text.chars() {
        match c {
            '"' | '\\' => out.extend(['\\', c]),
            '\n' => out.push_str("\\n"),
            c if c < ' ' => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out + "\""
}

fn list(items: impl Iterator<Item = String>) -> String {
    format!(
        "[{}]",
        items.map(|i| quoted(&i)).collect::<Vec<_>>().join(",")
    )
}

/// `about` is the piece that was stopped and why, which names the fields to look for first.
fn line(app: &App, source: &str, code: &str, codes: &[&str], used: &[&str], about: &str) -> String {
    let named: Vec<&str> = about.split(|c: char| !c.is_alphanumeric()).collect();
    let screens: Vec<String> = app
        .screens
        .iter()
        .map(|s| {
            let uses = s.uses.iter();
            let uses = uses.map(|u| u.split('.').nth(1).unwrap_or(u).into());
            format!(
                "{}:{{\"uses\":{},\"who\":{},\"anyone\":{},\"api\":{}}}",
                quoted(&s.name),
                list(uses),
                list(s.who.iter().map(|r| r.to_string())),
                s.anyone,
                s.api
            )
        })
        .collect();
    let buttons: Vec<String> = app
        .buttons
        .iter()
        .map(|(name, role)| format!("{}:{}", quoted(name), quoted(role)))
        .collect();
    let mode = match app.mode {
        Mode::Open => "open",
        Mode::Roles => "roles",
        Mode::Space => "space",
    };
    // Who made a record cannot be typed in. It is looked for by letting another person do everything.
    let secret = app.data.iter().flat_map(|d| &d.fields);
    let secret = secret.filter(|f| f.protected() && f.default != MINE);
    let mut secret: Vec<String> = secret.map(|f| f.name.clone()).collect();
    // Nobody has typed these in, so a purpose does not cover them. They are only kept from those who may not see
    // the record: people without a login, and whoever has a receipt.
    let mut kept: Vec<String> = Vec::new();
    // What everybody with a role may see, although other records belong to people.
    let mut shared: Vec<String> = Vec::new();
    for data in app.data.iter().filter(|d| app.owned && d.owner.is_empty()) {
        for f in &data.fields {
            shared.push(f.name.clone());
            if !f.protected() && !f.mark.starts_with("public") {
                kept.push(f.name.clone());
            }
        }
    }
    secret.extend(kept.iter().cloned());
    let receipt = app.data.iter().find(|d| d.receipt.is_some());
    let receipt = receipt.map_or("null".into(), |d| quoted(&d.name));
    if secret.iter().any(|name| named.contains(&name.as_str())) {
        secret.retain(|name| named.contains(&name.as_str()));
    }
    format!(
        "{{\"name\":{},\"source\":{},\"code\":{},\"codes\":{},\"secret\":{},\"screens\":{{{}}},\"buttons\":{{{}}},\"mode\":{},\"owned\":{},\"kept\":{},\"shared\":{},\"receipt\":{},\"features\":{},\"piece\":{}}}",
        quoted(&app.data[0].name),
        quoted(source),
        quoted(code),
        list(codes.iter().map(|c| c.to_string())),
        list(secret.into_iter()),
        screens.join(","),
        buttons.join(","),
        quoted(mode),
        app.owned,
        list(kept.into_iter()),
        list(shared.into_iter()),
        receipt,
        list(used.iter().map(|f| f.to_string())),
        quoted(about)
    )
}

fn main() {
    let mut numbers = std::env::args()
        .skip(1)
        .map(|a| a.parse::<u64>().expect("a number"));
    let count = numbers.next().unwrap_or(100) as usize;
    let seed = numbers.next().unwrap_or(1);
    let mut stopped: BTreeMap<&str, usize> = BTreeMap::new();
    let mut kept: BTreeMap<&str, usize> = BTreeMap::new();
    for id in 0..count {
        let dice = Dice(((seed << 32) | (id as u64 + 1)).wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1);
        let app = App {
            mode: match id % 6 {
                0 | 1 => Mode::Open,
                2 => Mode::Space,
                _ => Mode::Roles,
            },
            apis: match id / 6 % 6 {
                1 => Apis::Even,
                3 => Apis::Odd,
                5 => Apis::All,
                _ => Apis::None,
            },
            owned: id % 6 == 3,
            buttons: Vec::new(),
            data: Vec::new(),
            funcs: Vec::new(),
            screens: Vec::new(),
        };
        let mut maker = Maker {
            hidden: 0,
            dice,
            app,
            names: 0,
        };
        for _ in 0..8 {
            maker.dice.roll(2);
        }
        maker.data(id);
        maker.screens();
        maker.hidden = maker.dice.roll(2 * maker.app.data.len());
        // What a space is about is often shown to few, and still everybody notices when it goes.
        if maker.app.mode == Mode::Space && maker.dice.one_in(2) {
            maker.hidden = 0;
        }
        // The same goes for what has been sent in: whoever has a receipt notices too.
        if let Some(sent) = maker.sent()
            && maker.dice.one_in(2)
        {
            maker.hidden = sent;
        }
        maker.start();
        let (mut code, codes, _) = compile(&maker.source());
        if !codes.is_empty() {
            eprintln!(
                "The start of {id} is not accepted: {codes:?}\n{}",
                maker.source()
            );
            continue;
        }
        let mut leaks: BTreeMap<&str, (usize, String, Vec<&str>)> = BTreeMap::new();
        for _ in 0..40 {
            let (piece, undo) = maker.grow();
            let source = maker.source();
            let (made, codes, said) = compile(&source);
            if codes.is_empty() {
                code = made;
                continue;
            }
            for code in &codes {
                *stopped.entry(code).or_default() += 1;
            }
            // One of each kind is kept: first those with something that is hard to see leaking.
            if codes.len() == 1 && protects(codes[0]) && !WRITES.contains(&codes[0]) {
                // In every other program it is something new that has been kept the fewest times.
                let mut used = features(&piece);
                if codes[0] == "E074" {
                    used.push("anyone");
                }
                let rare = used.iter().map(|f| kept.get(f).copied().unwrap_or(0));
                let seen = rare.min().unwrap_or(0);
                if leaks.get(codes[0]).is_none_or(|(least, ..)| seen < *least) {
                    // Names of its own, because both are run in the same database.
                    let own = |text: &str| {
                        text.replace(&format!("{id}x"), &format!("{id}y{}y", codes[0]))
                    };
                    let text = own(&line(
                        &maker.app,
                        &source,
                        &made,
                        &codes,
                        &used,
                        &format!("{piece} {said}"),
                    ));
                    leaks.insert(codes[0], (seen, text, used));
                }
            }
            undo(&mut maker.app);
        }
        let source = maker.source();
        let used = features(&source);
        println!("{}", line(&maker.app, &source, &code, &[], &used, ""));
        for (_, line, used) in leaks.into_values() {
            for feature in used {
                *kept.entry(feature).or_default() += 1;
            }
            println!("{line}");
        }
    }
    eprintln!("stopped: {stopped:?}");
}
