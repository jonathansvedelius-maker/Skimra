use crate::diag::Span;

#[derive(Debug, Clone, PartialEq)]
pub enum Base {
    Text,
    Bool,
    Int,
    /// An exact number with 1 to 6 decimal places, stored scaled by 10^n.
    Decimal(u8),
    /// A day without a time. Empty when the field is optional.
    Date,
    /// A time of day in whole minutes, like 09:30. Empty when the field is optional.
    Time,
    /// Any number of values from a fixed list of choices.
    Choices,
    Image,
    File,
    Record(String),
    /// Someone with an account. Stored as a number that is never used again.
    Person,
    Nothing,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Ty {
    pub base: Base,
    pub personal: bool,
}

#[derive(Debug, Clone)]
pub struct Name {
    pub text: String,
    pub span: Span,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Op {
    Or,
    And,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    Has,
    Add,
    Sub,
    Mul,
    Div,
    /// What is left after `/`.
    Rem,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum FoldKind {
    Count,
    Sum,
    Least,
    Most,
    Average,
}

#[derive(Debug, Clone)]
pub struct Expr {
    pub kind: ExprKind,
    pub span: Span,
}

#[derive(Debug, Clone)]
pub enum ExprKind {
    Text(String),
    Int(i64),
    Decimal(i64, u8),
    Bool(bool),
    Date(String),
    Time(String),
    /// A text with values inside: "{title} by {author}".
    Join(Vec<Expr>),
    /// count(Data where ...), sum(...), or least/most/average(... where ...) else fallback.
    Fold {
        kind: FoldKind,
        data: Name,
        value: Option<Box<Expr>>,
        filter: Option<Box<Expr>>,
        other: Option<Box<Expr>>,
    },
    /// Div or Rem by a value, and the answer when it is 0: a / b else 0.
    Share(Op, Box<Expr>, Box<Expr>, Box<Expr>),
    Name(String),
    Field(Box<Expr>, Name),
    Call(Name, Vec<Expr>),
    Not(Box<Expr>),
    Neg(Box<Expr>),
    Bin(Op, Box<Expr>, Box<Expr>),
}

#[derive(Debug, Clone)]
pub enum Stmt {
    Let(Name, Expr),
    Assign(Name, Expr),
    Call(Expr),
    Remove(Span),
    /// The same change to every record where the filter holds.
    Change(Many, Vec<Stmt>),
    RemoveAll(Many),
    Send(Name, Vec<(Name, Expr)>),
    Add {
        span: Span,
        data: Name,
        values: Vec<(Name, Expr)>,
    },
    Return(Span, Option<Expr>),
    If(If<Stmt>),
}

#[derive(Debug, Clone)]
pub struct Many {
    pub data: Name,
    pub alias: Option<Name>,
    pub filter: Option<Expr>,
}

#[derive(Debug, Clone)]
pub struct If<T> {
    pub span: Span,
    pub cond: Expr,
    pub then: Vec<T>,
    pub other: Option<Vec<T>>,
}

#[derive(Debug, Clone)]
pub enum Element {
    Heading(Expr),
    /// A text that can be pressed: a phone number, an email address or a place on a map.
    Link(&'static str, Expr),
    /// Leads to another screen, or to the page with the link and codes of a space.
    Open(Name, Expr),
    File(bool, Expr),
    /// A button that prints the screen, or the row it is in.
    Print(Option<String>, Span),
    Export(Export),
    /// The steps that a field of the record has taken, and who took them when that is asked for.
    History {
        span: Span,
        field: Name,
        person: bool,
    },
    Text(Expr),
    /// A text about something that needs attention.
    Warning(Expr),
    Let(Name, Expr),
    List(List),
    Form {
        data: Name,
        label: Option<String>,
    },
    Button {
        span: Span,
        label: Expr,
        /// Fields the person fills in when pressing the button.
        asks: Vec<Name>,
        /// The roles that see the button, or empty for everyone on the screen.
        who: Vec<Name>,
        body: Vec<Stmt>,
    },
    If(If<Element>),
    /// In an api: a value as Text, or a list, a button or a form, with what a page of its own calls it.
    Named(Name, Box<Element>),
}

/// A field, or one that is reached through links: `name`, `course.title`.
pub type Path = Vec<Name>;

#[derive(Debug, Clone)]
pub struct List {
    pub data: Name,
    /// A name for the record, usable where `it` means another one.
    pub alias: Option<Name>,
    pub filter: Option<Expr>,
    /// The fields that people can search in. Empty when there is no search.
    pub search: Vec<Path>,
    /// The fields to sort by, the most important first, and whether the highest comes first.
    pub order: Vec<(Name, bool)>,
    pub empty: Option<String>,
    pub body: Vec<Element>,
}

/// A button that gives every record where the filter holds as a file for a spreadsheet.
#[derive(Debug, Clone)]
pub struct Export {
    pub span: Span,
    pub data: Name,
    pub alias: Option<Name>,
    pub filter: Option<Expr>,
    pub order: Vec<(Name, bool)>,
    pub label: Option<String>,
    /// The roles that see the button, or empty for everyone on the screen.
    pub who: Vec<Name>,
    pub columns: Vec<Path>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Mark {
    None,
    Personal,
    Public,
}

#[derive(Debug, Clone)]
pub struct Field {
    pub name: Name,
    pub mark: Mark,
    pub ty: Ty,
    pub ty_span: Span,
    /// What the person sees instead of the name.
    pub label: Option<String>,
    /// The only allowed values, if the type is Choice.
    pub choices: Vec<String>,
    pub optional: bool,
    /// Which records can be chosen, if the type is another data declaration.
    pub filter: Option<Expr>,
    pub default: Option<Expr>,
    /// Which values may follow which, if the code says so.
    pub steps: Option<Steps>,
    /// Worked out from `places`, so nobody fills it in and it is not stored.
    pub made: bool,
}

/// A written-out text and where it is.
pub type Value = (String, Span);

/// `steps { "New" to "Accepted", "Rejected" }`.
#[derive(Debug, Clone)]
pub struct Steps {
    pub span: Span,
    pub all: Vec<(Value, Vec<Value>)>,
}

/// How many records have a place, among those with the same values in `each`. The rest wait in line.
#[derive(Debug, Clone)]
pub struct Places {
    pub span: Span,
    pub limit: Expr,
    pub each: Vec<Name>,
    pub filter: Option<Expr>,
}

#[derive(Debug, Clone)]
pub struct Data {
    pub name: Name,
    /// What people call the records.
    pub label: Option<String>,
    /// The name of the record in its own rules.
    pub alias: Option<Name>,
    /// What people see when they choose a record, instead of the first field.
    pub shown: Option<Expr>,
    pub fields: Vec<Field>,
    pub rules: Vec<Rule>,
    pub places: Option<Places>,
    /// Who may see and who may change each record: roles, and people that a path like team.leader leads to.
    pub seen: Option<Vec<Path>>,
    pub changed: Option<Vec<Path>>,
    pub receipt: Option<Receipt>,
    pub keep: Option<Keep>,
    pub stays: Option<Stays>,
}

/// `keep 365 days after ended`: the record is removed when that long has passed, since it was made or since
/// the date in `after`.
#[derive(Debug, Clone)]
pub struct Keep {
    pub span: Span,
    pub days: i64,
    pub days_span: Span,
    pub after: Option<Name>,
}

/// `keep until removed "why"`: no time ends it, so somebody has to remove it.
#[derive(Debug, Clone)]
pub struct Stays {
    pub span: Span,
    pub why: String,
}

/// What somebody without an account may do later with what they sent: `receipt may change phone and cancel`.
/// They always see what they filled in.
#[derive(Debug, Clone)]
pub struct Receipt {
    pub span: Span,
    pub changes: Vec<Name>,
    pub cancel: bool,
}

impl Data {
    /// Every field that decides who has a place: those of the record, and those on the way to the limit.
    pub fn behind<'a>(&'a self, all: &'a [Data]) -> Vec<(&'a Data, &'a Field)> {
        let Some(places) = &self.places else {
            return vec![];
        };
        let mut names: Vec<&str> = places.each.iter().map(|n| n.text.as_str()).collect();
        if let Some(filter) = &places.filter {
            filter.names(&mut names);
        }
        let mut found: Vec<_> = names
            .into_iter()
            .filter_map(|name| self.fields.iter().find(|f| f.name.text == name && !f.made))
            .map(|f| (self, f))
            .collect();
        let mut at = Some(self);
        for name in places.limit.path().unwrap_or_default() {
            let step = at.and_then(|d| {
                let mut fields = d.fields.iter();
                // A place cannot be what decides who has one.
                let field = fields.find(|f| f.name.text == name.text && !f.made)?;
                Some((d, field))
            });
            let Some((data, field)) = step else { break };
            found.push((data, field));
            at = match &field.ty.base {
                Base::Record(to) => all.iter().find(|d| d.name.text == *to),
                _ => None,
            };
        }
        found
    }
}

impl Expr {
    /// The names in a condition that is only about the record itself.
    pub fn names<'a>(&'a self, out: &mut Vec<&'a str>) {
        match &self.kind {
            ExprKind::Name(name) => out.push(name),
            ExprKind::Not(inner) | ExprKind::Neg(inner) => inner.names(out),
            ExprKind::Bin(_, left, right) => {
                left.names(out);
                right.names(out);
            }
            _ => {}
        }
    }

    /// `course.places` as names, or nothing when it is something else.
    pub fn path(&self) -> Option<Path> {
        match &self.kind {
            ExprKind::Name(text) => Some(vec![Name {
                text: text.clone(),
                span: self.span,
            }]),
            ExprKind::Field(inner, field) => {
                let mut path = inner.path()?;
                path.push(field.clone());
                Some(path)
            }
            _ => None,
        }
    }
}

/// Something every record must fulfil when it is saved.
#[derive(Debug, Clone)]
pub struct Rule {
    pub span: Span,
    pub kind: RuleKind,
    pub message: String,
}

#[derive(Debug, Clone)]
pub enum RuleKind {
    Check(Expr),
    /// No two records may have the same values in all of these, among those where the filter holds.
    Unique(Vec<Name>, Option<Expr>),
}

#[derive(Debug, Clone)]
pub struct Param {
    pub name: Name,
    pub ty: Ty,
    pub ty_span: Span,
}

#[derive(Debug, Clone)]
pub struct Func {
    pub name: Name,
    pub params: Vec<Param>,
    pub result: Ty,
    pub logs: bool,
    pub body: Vec<Stmt>,
}

#[derive(Debug, Clone)]
pub struct Screen {
    /// Gives data to a page that Skimra does not draw. Every rule for a screen holds for it too.
    pub api: bool,
    pub name: Name,
    /// What people see instead of the name.
    pub label: Option<String>,
    pub purpose: Option<Name>,
    /// Roles for a screen without a purpose.
    pub who: Vec<Name>,
    /// Can be read without logging in. Holds the place of the word anyone.
    pub anyone: Option<Span>,
    pub body: Vec<Element>,
}

/// Why protected data may be used, which data and where it may go.
/// The language knows no law: `basis` is free text for the person who reviews it.
#[derive(Debug, Clone)]
pub struct Purpose {
    pub name: Name,
    pub reason: String,
    pub basis: Option<String>,
    pub uses: Vec<(Name, Name)>,
    pub to: Vec<Name>,
    pub who: Vec<Name>,
    /// Nothing is shown until somebody opens it, and then for this many hours.
    pub open: Option<(i64, Span)>,
}

#[derive(Debug, Clone, Default)]
pub struct Theme {
    pub design: Option<String>,
    pub color: Option<String>,
    pub font: Option<String>,
    pub compact: bool,
}

/// Each record of the data gets an app of its own, which anyone can start and reaches by a link.
#[derive(Debug, Clone)]
pub struct Space {
    pub data: Name,
    /// The role of whoever starts it.
    pub role: Name,
    /// How long it is kept after the last change.
    pub days: i64,
    pub days_span: Span,
    pub front: Option<Front>,
}

#[derive(Debug, Clone)]
pub struct Front {
    pub title: String,
    pub intro: String,
    pub create: String,
    pub questions: Vec<(String, String)>,
}

/// What strangers accept before anything they send is kept: `terms "Title" { "A paragraph." }`.
#[derive(Debug, Clone)]
pub struct Terms {
    pub title: String,
    pub body: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Tree {
    pub app: Name,
    pub label: Option<String>,
    /// The language of the texts that Skimra itself shows.
    pub language: Option<String>,
    pub theme: Theme,
    /// Without roles the app has no login.
    pub roles: Vec<Name>,
    /// One for each role.
    pub role_labels: Vec<Option<String>>,
    /// A role, and those it may let in: add their accounts, change and remove them.
    pub invites: Vec<(Name, Vec<Name>)>,
    pub space: Option<Space>,
    pub terms: Option<Terms>,
    pub receivers: Vec<Receiver>,
    pub purposes: Vec<Purpose>,
    pub data: Vec<Data>,
    pub funcs: Vec<Func>,
    pub screens: Vec<Screen>,
}

#[derive(Debug, Clone)]
pub struct Receiver {
    pub name: Name,
    pub label: String,
    pub fields: Vec<(Name, Base)>,
}
