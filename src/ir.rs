//! The intermediate form: everything is resolved and checked. Code generators read only this.
use std::collections::BTreeSet;

use crate::api::Type;
use crate::ast::{Base, FoldKind, Op, Terms, Theme};

#[derive(Debug, Clone)]
pub enum Expr {
    Text(String),
    Int(i64),
    /// 1050 and 2 is 10.50. It is worked with as a whole number.
    Decimal(i64, u8),
    Bool(bool),
    /// The current record in a list.
    Item,
    Local(usize),
    /// The record of a named list or data declaration.
    Alias(usize),
    Field(Box<Expr>, String),
    Call(usize, Vec<Expr>),
    /// A function in the runtime.
    Rt(&'static str, Vec<Expr>),
    /// The number of records, or sum/least/most/average of a value, where the filter holds.
    Fold {
        kind: FoldKind,
        data: String,
        value: Option<Box<Expr>>,
        filter: Option<Box<Expr>>,
        other: Option<Box<Expr>>,
        /// True when least/most compares dates or times, so empty strings are skipped.
        date: bool,
    },
    Mask(Box<Expr>),
    Not(Box<Expr>),
    Neg(Box<Expr>),
    Bin(Op, bool, Box<Expr>, Box<Expr>),
}

#[derive(Debug, Clone)]
pub enum Stmt {
    Let(usize, Expr),
    Assign {
        field: String,
        value: Expr,
        /// Where a step can start, as far as the code tells. Empty for a field without steps.
        from: Vec<String>,
        /// Stored at once, so that each step is written and the line is right when it is read.
        now: bool,
    },
    Log(Expr),
    Send(String, Vec<(String, Expr)>),
    Call(Expr),
    Remove,
    Change {
        data: String,
        alias: Option<usize>,
        filter: Option<Expr>,
        body: Vec<Stmt>,
    },
    RemoveAll {
        data: String,
        alias: Option<usize>,
        filter: Option<Expr>,
    },
    Add(String, Vec<(String, Expr)>),
    Return(Option<Expr>),
    If(Expr, Vec<Stmt>, Vec<Stmt>),
}

#[derive(Debug, Clone)]
pub enum Node {
    Heading(Expr),
    Link(&'static str, Expr),
    Open(String, Expr),
    File(bool, Expr, String, String, bool),
    Print(Option<String>),
    /// The steps that a field of the record has taken. True shows who took them.
    History(String, String, bool),
    /// A button that downloads the export with this place in `Program::exports`.
    Export(Option<String>, usize),
    Text(Expr),
    Warning(Expr),
    Let(usize, Expr),
    List {
        data: String,
        alias: Option<usize>,
        filter: Option<Expr>,
        search: Option<Search>,
        /// The most important first. Each one is a field of `data` that is read.
        order: Vec<Order>,
        empty: Option<String>,
        body: Vec<Node>,
    },
    Form {
        data: String,
        label: Option<String>,
        /// On a screen for anyone: the reason for asking, or an empty text when nothing is protected.
        anyone: Option<String>,
    },
    Button(Expr, usize, Vec<String>),
    If(Expr, Vec<Node>, Vec<Node>),
    /// In an api: a Value, List, Form or Button, and its name there.
    Named(String, Box<Node>),
    /// Given as it is and not as a text. Whether it can be empty itself, and whether a link on the way to it can.
    Value(Expr, Type, bool, bool),
}

/// People type, and see the records where one of the columns holds each word. What they type is
/// known only to the page they typed it on.
#[derive(Debug, Clone)]
pub struct Search {
    /// The place in `Program::searches`.
    pub id: usize,
    pub columns: Vec<Column>,
}

/// One value that is read from each record.
#[derive(Debug, Clone)]
pub struct Column {
    /// What people see: "Name", or "Course: Title" through a link.
    pub label: String,
    /// Every field that is read to get the value, as data and field: for `course.title` first
    /// Entry.course and then Course.title.
    pub reads: Vec<(String, String)>,
    /// The value, where `Item` is the record.
    pub value: Expr,
    /// True when the value is a formatted Decimal, so CSV leaves valid numbers unquoted.
    pub decimal: bool,
}

#[derive(Debug, Clone)]
pub struct Order {
    pub field: String,
    pub down: bool,
    /// Texts are sorted by the rules of a language, which SQLite does not know.
    pub text: bool,
}

/// A record that a button can use: its data and its name.
pub type Level = (String, Option<usize>);

/// Something from the screen around a button. `it` in it can be the record of the outer list.
#[derive(Debug, Clone)]
pub struct Scoped {
    pub outer: bool,
    pub value: Expr,
}

/// Runs on the server. `guard` decides whether the button really existed for the record.
#[derive(Debug, Clone)]
pub struct Action {
    pub screen: usize,
    /// The names on the way to it in an api, with dots. Empty on a screen.
    pub path: String,
    pub own: Option<Level>,
    /// The record of the list around the list.
    pub outer: Option<Level>,
    pub who: Vec<String>,
    /// Names from the screen around the button.
    pub lets: Vec<(usize, Scoped)>,
    pub guard: Vec<Scoped>,
    pub asks: Vec<String>,
    /// Search the log text for personal data. Off when the purpose allows logging it.
    pub redact: bool,
    /// Removes records, so the person is asked once more.
    pub removes: bool,
    pub body: Vec<Stmt>,
}

/// A form on a screen, and when it is there.
#[derive(Debug, Clone)]
pub struct Form {
    pub screen: usize,
    /// Like `Action::path`.
    pub path: String,
    pub data: String,
    pub lets: Vec<(usize, Scoped)>,
    pub guard: Vec<Scoped>,
}

/// A file that a person can download, which is where data leaves the app. The server tests `who` and
/// `guard` again. Every record where the filter holds is in it, and nothing about more than `columns`
/// except what `filter` and `order` tell.
#[derive(Debug, Clone)]
pub struct Export {
    pub screen: usize,
    pub line: usize,
    /// Some of the roles that see the screen, or empty for all of them.
    pub who: Vec<String>,
    pub data: String,
    pub alias: Option<usize>,
    pub filter: Option<Expr>,
    pub order: Vec<Order>,
    pub columns: Vec<Column>,
    pub lets: Vec<(usize, Scoped)>,
    pub guard: Vec<Scoped>,
}

#[derive(Debug, Clone)]
pub struct Field {
    pub line: usize,
    pub name: String,
    pub base: Base,
    pub personal: bool,
    /// Marked public, so also those who may not see the record see this field.
    pub open: bool,
    pub label: Option<String>,
    pub choices: Vec<String>,
    pub optional: bool,
    pub filter: Option<Expr>,
    pub default: Option<Expr>,
    /// Which values may follow each value. Empty when every change is allowed.
    pub steps: Vec<(String, Vec<String>)>,
}

/// Which records have a place. The others that `filter` lets in wait, in the order they came.
#[derive(Debug, Clone)]
pub struct Places {
    pub line: usize,
    pub limit: Limit,
    pub each: Vec<String>,
    /// The fields in `filter`.
    pub fields: Vec<String>,
    /// Everybody may see all that decides it, and so also who has a place.
    pub open: bool,
    pub filter: Option<Expr>,
}

#[derive(Debug, Clone)]
pub enum Limit {
    Number(i64),
    /// Leads there from the record: `course.places`.
    Field(Vec<String>),
}

#[derive(Debug, Clone)]
pub struct Rule {
    pub line: usize,
    /// Tested again only when one of these changes.
    pub fields: Vec<String>,
    /// The fields that must be unique together. Empty in a check rule.
    pub unique: Vec<String>,
    /// The check, or which records a unique rule is about.
    pub test: Option<Expr>,
    pub message: String,
}

/// Who may see or change a record. `people` holds paths to them, like team.leader.
#[derive(Debug, Clone, Default)]
pub struct Audience {
    pub roles: Vec<String>,
    pub people: Vec<Vec<String>>,
}

#[derive(Debug, Clone)]
pub struct Data {
    pub name: String,
    pub label: Option<String>,
    pub alias: Option<usize>,
    pub shown: Option<Expr>,
    pub fields: Vec<Field>,
    pub rules: Vec<Rule>,
    pub places: Option<Places>,
    /// None when the app does not say whose the records are.
    pub seen: Option<Audience>,
    pub changed: Option<Audience>,
    pub receipt: Option<Receipt>,
    pub keep: Option<Keep>,
    /// Why the records stay until somebody removes them.
    pub stays: Option<String>,
}

/// The record is removed `days` after it was made, or after the date in `after`.
#[derive(Debug, Clone)]
pub struct Keep {
    pub line: usize,
    pub days: i64,
    pub after: Option<String>,
}

/// Whoever sent the record without an account has a code. With it they see the fields they filled in, may
/// change these, and may remove the record when `cancel` says so.
#[derive(Debug, Clone)]
pub struct Receipt {
    pub line: usize,
    pub changes: Vec<String>,
    pub cancel: bool,
}

impl Data {
    /// The fields that a form asks for, which are those that whoever has a receipt sees.
    pub fn sent(&self) -> impl Iterator<Item = &Field> {
        self.fields.iter().filter(|f| f.default.is_none())
    }
}

#[derive(Debug, Clone)]
pub struct Func {
    pub lines: Vec<usize>,
    pub name: String,
    pub params: Vec<usize>,
    pub body: Vec<Stmt>,
}

#[derive(Debug, Clone)]
pub struct Screen {
    pub api: bool,
    /// Source lines in tree order, including button statements.
    pub lines: Vec<usize>,
    pub line: usize,
    pub name: String,
    pub label: Option<String>,
    pub purpose: Option<String>,
    pub who: Vec<String>,
    /// Can be read without logging in.
    pub anyone: bool,
    pub body: Vec<Node>,
}

/// A declared purpose together with what the code really does under it.
#[derive(Debug, Clone, Default)]
pub struct Purpose {
    pub name: String,
    pub reason: String,
    pub basis: Option<String>,
    pub who: Vec<String>,
    pub uses: BTreeSet<String>,
    pub screens: BTreeSet<String>,
    pub sends: BTreeSet<String>,
    /// Lines where protected values are logged.
    pub logs: BTreeSet<usize>,
    /// Nothing is shown until somebody opens it, and then for this many hours.
    pub open: Option<u32>,
}

/// What a person needs to read to know where the data goes.
#[derive(Debug, Clone, Default)]
pub struct Contract {
    pub receivers: Vec<crate::ast::Receiver>,
    pub sent: BTreeSet<String>,
    pub purposes: Vec<Purpose>,
    /// Would have been protected if the code did not say `public`.
    pub public: Vec<String>,
    /// The name suggests a special category, such as health.
    pub sensitive: Vec<String>,
    pub logs: Vec<usize>,
    pub masks: Vec<usize>,
    /// Lines with a rule that answers from records the person may not see, and the fields it reads.
    pub telling: Vec<(usize, String)>,
    /// Where a protected text goes to a map service when it is pressed.
    pub maps: Vec<usize>,
}

#[derive(Debug, Clone)]
pub struct Invites {
    pub line: usize,
    pub role: String,
    pub may: Vec<String>,
}

/// Data whose records each have an app of their own.
#[derive(Debug, Clone)]
pub struct Space {
    pub line: usize,
    pub front: Option<crate::ast::Front>,
    pub data: String,
    pub role: String,
    pub days: i64,
}

#[derive(Debug, Clone)]
pub struct Program {
    pub changed: BTreeSet<(String, String)>,
    pub app: String,
    pub label: Option<String>,
    pub language: Option<String>,
    pub roles: Vec<String>,
    pub role_labels: Vec<Option<String>>,
    pub invites: Vec<Invites>,
    /// True when screens differ between people with the same role.
    pub per_person: bool,
    pub space: Option<Space>,
    pub terms: Option<Terms>,
    pub theme: Theme,
    pub data: Vec<Data>,
    pub funcs: Vec<Func>,
    pub screens: Vec<Screen>,
    pub forms: Vec<Form>,
    /// The screen of each search.
    pub searches: Vec<usize>,
    pub exports: Vec<Export>,
    pub actions: Vec<Action>,
    pub contract: Contract,
}
