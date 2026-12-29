//! Names and conditions as people say them. `rights.rs` writes a condition as code, always the same way, and here
//! it is read again. What cannot be said in words is shown as the code it is, so nothing is lost or guessed.
//! Nothing is cut either: a wider condition could be the last part of a long one. Code that is too long to show is
//! said to be that, so whoever approves knows what to ask about.
use crate::ast::Base;
use crate::ir::{Data, Field, Program};
use crate::report::plain;
use crate::rights::{CHANGED, OUTER};

/// Code that is longer than this says nothing to somebody who does not read code.
const LONGEST: usize = 140;
/// How deep a condition may be before it is shown as code.
const DEEPEST: usize = 40;

/// What people see when there is no label.
pub fn automatic_label(name: &str) -> String {
    let mut chars = name.chars();
    let first = chars.next().map(|c| c.to_uppercase().to_string());
    first.unwrap_or_default() + &chars.as_str().replace('_', " ")
}

/// In marks, so that a label cannot look like a part of the sentence. A mark in it is written `\'`, which no other
/// text becomes, so two choices never look the same.
pub fn quoted(text: &str) -> String {
    let text = text.replace('\\', "\\\\").replace('"', "\\'");
    format!("\"{}\"", plain(&text))
}

/// Words that a sentence here is built with. A name with one of them could be read as more than a name.
const OURS: [&str; 26] = [
    "and", "or", "not", "where", "when", "only", "all", "also", "their", "own", "anyone",
    "everyone", "the", "och", "eller", "inte", "där", "när", "bara", "alla", "även", "sina",
    "egna", "vem", "den", "appen",
];

/// A name of plain words needs no marks.
pub fn bare(text: &str) -> String {
    let simple = |c: char| c.is_alphanumeric() || matches!(c, ' ' | '-' | '&');
    let ours = |word: &str| OURS.contains(&word.to_lowercase().as_str());
    if !text.is_empty() && text.chars().all(simple) && !text.split(' ').any(ours) {
        text.into()
    } else {
        quoted(text)
    }
}

pub struct Words<'a> {
    pub old: &'a Program,
    pub new: &'a Program,
    pub sv: bool,
}

#[derive(Debug, PartialEq)]
enum Said {
    Text(String),
    Number(String),
    Path(Vec<String>),
    /// The same, but of a row that the list stands on, and how many lists out it is.
    Outer(usize, Vec<String>),
    /// Of a row in a list inside the one that the sentence is about.
    Inner(Vec<String>),
    /// What it is when the button has changed it.
    Changed(Box<Said>),
    /// How long a text is.
    Length(Box<Said>),
    Not(Box<Said>),
    Pair(String, Box<Said>, Box<Said>),
    /// The kind, the data or the value, which of them, and what it is when there are none.
    Fold(String, Box<Said>, Option<Box<Said>>, Option<Box<Said>>),
}

impl Words<'_> {
    pub fn t<'t>(&self, en: &'t str, sv: &'t str) -> &'t str {
        if self.sv { sv } else { en }
    }

    pub fn list(&self, items: &[String]) -> String {
        match items {
            [] => String::new(),
            [one] => one.clone(),
            [most @ .., last] => format!("{} {} {last}", most.join(", "), self.t("and", "och")),
        }
    }

    /// The new version decides what something is called, and the old one tells about what is gone.
    fn found(&self, name: &str) -> Option<&Data> {
        let of = |p: &'_ Program| p.data.iter().position(|d| d.name == name);
        of(self.new)
            .map(|i| &self.new.data[i])
            .or_else(|| of(self.old).map(|i| &self.old.data[i]))
    }

    fn field_of(&self, data: &str, name: &str) -> Option<&Field> {
        let of = |p: &'_ Program| -> Option<(usize, usize)> {
            let at = p.data.iter().position(|d| d.name == data)?;
            let field = p.data[at].fields.iter().position(|f| f.name == name)?;
            Some((at, field))
        };
        of(self.new)
            .map(|(d, f)| &self.new.data[d].fields[f])
            .or_else(|| of(self.old).map(|(d, f)| &self.old.data[d].fields[f]))
    }

    /// A new label could hide that something is what it was, so the one from before is told too.
    fn renamed(&self, now: &str, before: Option<String>) -> String {
        match before {
            Some(before) if before != now => {
                format!(" ({} {})", self.t("before", "förut"), quoted(&before))
            }
            _ => String::new(),
        }
    }

    pub fn data(&self, name: &str) -> String {
        let label = |d: &Data| d.label.clone().unwrap_or_else(|| d.name.clone());
        let Some(data) = self.found(name) else {
            return bare(name);
        };
        let now = label(data);
        let twin = self
            .new
            .data
            .iter()
            .any(|d| d.name != name && label(d) == now);
        let before = self.old.data.iter().find(|d| d.name == name).map(label);
        let code = if twin {
            format!(" ({name})")
        } else {
            String::new()
        };
        bare(&now) + &code + &self.renamed(&now, before)
    }

    pub fn role(&self, name: &str) -> String {
        let label = |p: &Program| {
            let at = p.roles.iter().position(|r| r == name)?;
            Some(p.role_labels.get(at)?.clone().unwrap_or(name.into()))
        };
        let (old, new) = (label(self.old), label(self.new));
        let now = new.or_else(|| old.clone()).unwrap_or(name.into());
        let twin = self.new.roles.iter().zip(&self.new.role_labels);
        let twin = twin
            .filter(|(role, _)| *role != name)
            .any(|(role, label)| *role == now || label.as_ref() == Some(&now));
        let code = if twin {
            format!(" ({name})")
        } else {
            String::new()
        };
        bare(&now) + &code + &self.renamed(&now, old)
    }

    /// One field by what stands beside it on the screen.
    fn label(&self, data: &str, name: &str) -> Option<String> {
        let said = |f: &Field| f.label.clone().unwrap_or_else(|| automatic_label(&f.name));
        let now = said(self.field_of(data, name)?);
        let same = |f: &Field| f.name != name && said(f) == now;
        let code = if self.found(data)?.fields.iter().any(same) {
            format!(" ({name})")
        } else {
            String::new()
        };
        let before = self.old.data.iter().find(|d| d.name == data);
        let before = before.and_then(|d| d.fields.iter().find(|f| f.name == name));
        Some(quoted(&now) + &code + &self.renamed(&now, before.map(said)))
    }

    /// `team.trainer` of a record, as "Trainer" of "Team".
    pub fn path(&self, data: &str, names: &[String]) -> Option<String> {
        let mut at = data.to_string();
        let mut labels = vec![];
        for name in names {
            labels.push(self.label(&at, name)?);
            if let Base::Record(next) = &self.field_of(&at, name)?.base {
                at.clone_from(next);
            }
        }
        labels.reverse();
        Some(labels.join(self.t(" of ", " för ")))
    }

    fn base(&self, path: &[String]) -> Option<&Base> {
        let (data, names) = path.split_first()?;
        let mut at = data.clone();
        let mut found = None;
        for name in names {
            let base = &self.field_of(&at, name)?.base;
            if let Base::Record(next) = base {
                at.clone_from(next);
            }
            found = Some(base);
        }
        found
    }

    /// What a right is about: a field, the records themselves, or something that is counted.
    pub fn target(&self, field: &str) -> String {
        // The sentence says which records it is.
        let field = field.trim_start_matches(OUTER);
        let shown = match read(field) {
            Some(Said::Path(path)) => match path.split_first() {
                Some((data, [])) if self.found(data).is_some() => Some(self.data(data)),
                Some((data, _)) if self.has_place(&path) => {
                    let who = self.t("who has a place in", "vem som har en plats i");
                    Some(format!("{who} {}", self.data(data)))
                }
                Some((data, names)) if !names.is_empty() => self.path(data, names),
                _ => None,
            },
            Some(said) => self.value(&said, ""),
            None => None,
        };
        shown.unwrap_or_else(|| {
            if field.chars().count() > LONGEST {
                let sv = "något som räknas ut i koden";
                return self.t("something that the code works out", sv).into();
            }
            plain(field)
        })
    }

    /// A condition that a person can judge. `subject` is the data that the sentence already names.
    pub fn condition(&self, code: &str, subject: &str) -> String {
        self.conditions(&[code], subject, 0)
    }

    /// Conditions that all hold. One with an "or" gets brackets, or it would say something else. `up` is how many
    /// lists out the record of the sentence is, and -1 when it is a new one.
    pub fn conditions(&self, codes: &[&str], subject: &str, up: isize) -> String {
        let said = codes.iter().map(|code| {
            let said = read(code).map(|said| seen_from(said, up, 0));
            let text = said.as_ref().and_then(|s| self.clause(s, subject, false));
            match (text, said) {
                (Some(text), Some(said))
                    if codes.len() > 1 && self.word(&said, false) == Some("or") =>
                {
                    format!("({})", plain(&text))
                }
                (Some(text), _) => plain(&text),
                (None, _) => self.code(code),
            }
        });
        let said: Vec<_> = said.collect();
        said.join(self.t(" and ", " och "))
    }

    /// What the code makes of a field: `length(note)`, or whether it is empty.
    pub fn made(&self, code: &str, subject: &str, up: isize) -> String {
        let said = read(code).map(|said| seen_from(said, up, 0));
        let text = said.and_then(|s| {
            let value = self.value(&s, subject);
            value.or_else(|| self.clause(&s, subject, false))
        });
        text.map_or_else(|| self.code(code), |text| plain(&text))
    }

    pub fn code(&self, code: &str) -> String {
        if code.chars().count() > LONGEST {
            let long = "a rule holds that is too long to tell here and has to be read in the code";
            let sv = "en regel gäller som är för lång att visa här och måste läsas i koden";
            return self.t(long, sv).into();
        }
        format!("{} {}", self.t("the code says", "koden säger"), plain(code))
    }

    /// A value that is always the same.
    pub fn constant(&self, field: &str, code: &str) -> String {
        let subject = field.split('.').next().unwrap_or_default();
        let said = read(code).and_then(|said| self.value(&said, subject));
        said.unwrap_or_else(|| plain(code))
    }

    fn value(&self, said: &Said, subject: &str) -> Option<String> {
        Some(match said {
            Said::Text(text) if text.is_empty() => self.t("empty", "tomt").into(),
            Said::Text(text) => quoted(text),
            Said::Number(digits) if self.sv => digits.replace('.', ","),
            Said::Number(digits) => digits.clone(),
            Said::Length(of) => {
                let of = self.value(of, subject)?;
                format!("{} {of}", self.t("the length of", "längden på"))
            }
            Said::Changed(of) => {
                let of = self.value(of, subject)?;
                format!("{of} {}", self.t("after the change", "efter ändringen"))
            }
            Said::Path(path) => match path.as_slice() {
                [one] => match one.as_str() {
                    "true" => self.t("yes", "ja").into(),
                    "false" => self.t("no", "nej").into(),
                    "me" => self.t("whoever is logged in", "den som är inloggad").into(),
                    "today" => self.t("today's date", "dagens datum").into(),
                    "now" => self.t("the time now", "klockan just nu").into(),
                    "none" => self.t("empty", "tomt").into(),
                    data => {
                        self.found(data)?;
                        self.data(data)
                    }
                },
                [data, names @ ..] => {
                    let path = self.path(data, names)?;
                    if data == subject {
                        path
                    } else {
                        format!("{path} {} {}", self.t("in", "i"), self.data(data))
                    }
                }
                [] => return None,
            },
            Said::Outer(_, path) | Said::Inner(path) => {
                let (data, names) = path.split_first()?;
                self.found(data)?;
                let row = match said {
                    Said::Inner(_) => self.t("another row in", "en annan rad i"),
                    _ => self.t("the current row in", "den aktuella raden i"),
                };
                let mut row = format!("{row} {}", self.data(data));
                if let Said::Outer(up @ 2.., _) = said {
                    row += &format!(" {up} {}", self.t("lists out", "listor utåt"));
                }
                if names.is_empty() {
                    row
                } else {
                    format!("{} {} {row}", self.path(data, names)?, self.t("on", "på"))
                }
            }
            Said::Pair(op, a, b)
                if (op == "+" || op == "-")
                    && matches!(self.type_of(a), Some(Base::Date | Base::Time))
                    && matches!(b.as_ref(), Said::Number(_)) =>
            {
                let Said::Number(digits) = b.as_ref() else {
                    return None;
                };
                let left = self.value(a, subject)?;
                let size = digits.trim_start_matches('-');
                if size == "0" {
                    return Some(left);
                }
                let sign = if (op == "+") == digits.starts_with('-') {
                    "minus"
                } else {
                    "plus"
                };
                let unit = match self.type_of(a) {
                    Some(Base::Date) => self.t("days", "dagar"),
                    _ => self.t("minutes", "minuter"),
                };
                format!("{left} {sign} {size} {unit}")
            }
            // How long it is between them, which is a number.
            Said::Pair(op, a, b) if op == "-" && self.timed(a) => {
                let unit = match self.type_of(a) {
                    Some(Base::Date) => self.t("days", "dagar"),
                    _ => self.t("minutes", "minuter"),
                };
                let (from, to) = (self.value(b, subject)?, self.value(a, subject)?);
                let mut none = vec![];
                for side in [a, b] {
                    none.extend(self.missing(side, subject)?);
                }
                let none = if none.is_empty() {
                    String::new()
                } else {
                    let or = none.join(self.t(" or ", " eller "));
                    format!(" (0 {} {or})", self.t("when", "när"))
                };
                if self.sv {
                    format!("antalet {unit} från {from} till {to}{none}")
                } else {
                    format!("the number of {unit} from {from} to {to}{none}")
                }
            }
            Said::Pair(op, a, b) if matches!(op.as_str(), "+" | "-" | "*" | "/" | "%") => {
                format!(
                    "({} {op} {})",
                    self.value(a, subject)?,
                    self.value(b, subject)?
                )
            }
            Said::Fold(kind, of, filter, none) => {
                let data = match of.as_ref() {
                    Said::Path(path) => path.first()?.as_str(),
                    _ => return None,
                };
                let word = match kind.as_str() {
                    "count" => self.t("the number of", "antalet"),
                    "sum" => self.t("the sum of", "summan av"),
                    "least" => self.t("the smallest", "minsta"),
                    "most" => self.t("the largest", "största"),
                    _ => self.t("the average of", "medelvärdet av"),
                };
                let filter = match filter {
                    Some(filter) => format!(
                        " ({} {})",
                        self.t("where", "där"),
                        self.clause(filter, data, false)?
                    ),
                    None => String::new(),
                };
                let none = match none {
                    Some(none) => format!(
                        " ({} {})",
                        self.value(none, subject)?,
                        self.t("when there are none", "när det inte finns några")
                    ),
                    None => String::new(),
                };
                format!("{word} {}{filter}{none}", self.value(of, subject)?)
            }
            Said::Not(_) | Said::Pair(..) => return None,
        })
    }

    fn type_of(&self, said: &Said) -> Option<&Base> {
        match said {
            Said::Path(path) => match path.as_slice() {
                [one] if one == "today" => Some(&Base::Date),
                [one] if one == "now" => Some(&Base::Time),
                _ => self.base(path),
            },
            Said::Outer(_, path) | Said::Inner(path) => self.base(path),
            Said::Changed(of) => self.type_of(of),
            // From one date to another is a number.
            Said::Pair(op, a, b) if op == "-" && self.timed(a) && self.timed(b) => None,
            Said::Pair(op, a, b) if op == "+" || op == "-" => {
                self.type_of(a).or_else(|| self.type_of(b))
            }
            Said::Fold(kind, of, ..) if kind != "count" => self.type_of(of),
            _ => None,
        }
    }

    /// `placed`, which every record of data with places has.
    fn has_place(&self, path: &[String]) -> bool {
        matches!(path, [data, name] if name == "placed"
            && self.field_of(data, name).is_none()
            && self.found(data).is_some_and(|d| d.places.is_some()))
    }

    fn timed(&self, said: &Said) -> bool {
        matches!(self.type_of(said), Some(Base::Date | Base::Time))
    }

    /// Everything on the way to a value that may be left empty, as `X is empty`.
    fn missing(&self, said: &Said, subject: &str) -> Option<Vec<String>> {
        // A day or a time that is counted from something empty is empty too.
        if let Said::Pair(op, a, b) = said
            && (op == "+" || op == "-")
            && self.timed(said)
        {
            let mut found = self.missing(a, subject)?;
            found.extend(self.missing(b, subject)?);
            return Some(found);
        }
        if let Said::Changed(of) = said {
            return self.missing(of, subject);
        }
        let (Said::Path(path) | Said::Outer(_, path) | Said::Inner(path)) = said else {
            return Some(vec![]);
        };
        let mut found = vec![];
        let mut at = path.first()?.clone();
        for (i, name) in path.iter().enumerate().skip(1) {
            let field = self.field_of(&at, name)?;
            if field.optional {
                let path = path[..=i].to_vec();
                let part = match said {
                    Said::Outer(up, _) => Said::Outer(*up, path),
                    Said::Inner(_) => Said::Inner(path),
                    _ => Said::Path(path),
                };
                let is = self.t("is empty", "är tomt");
                found.push(format!("{} {is}", self.value(&part, subject)?));
            }
            if let Base::Record(next) = &field.base {
                at.clone_from(next);
            }
        }
        Some(found)
    }

    /// The word that holds a condition together when it is said, or None when there is only one part.
    fn word(&self, said: &Said, not: bool) -> Option<&'static str> {
        match said {
            Said::Not(inner) => self.word(inner, !not),
            // Not both is the same as one of them not.
            Said::Pair(op, ..) if op == "and" || op == "or" => {
                Some(if (op == "and") == not { "or" } else { "and" })
            }
            // Something that is empty is not before anything.
            Said::Pair(op, a, b)
                if not
                    && (self.timed(a) || self.timed(b))
                    && ["<", "<=", ">", ">="].contains(&op.as_str()) =>
            {
                let some = |side: &Said| self.missing(side, "").is_some_and(|m| !m.is_empty());
                (some(a) || some(b)).then_some("or")
            }
            _ => None,
        }
    }

    fn clause(&self, said: &Said, subject: &str, not: bool) -> Option<String> {
        // The word for it, and where it stands: "is not before", "inte är före".
        let is = |rest: &str| match (self.sv, not) {
            (true, true) => format!("inte är {rest}"),
            (true, false) => format!("är {rest}"),
            (false, true) => format!("is not {rest}"),
            (false, false) => format!("is {rest}"),
        };
        match said {
            Said::Not(inner) => self.clause(inner, subject, !not),
            Said::Path(path) | Said::Outer(_, path) | Said::Inner(path) if self.has_place(path) => {
                let row = match said {
                    Said::Path(_) => self.t("the record", "posten").into(),
                    Said::Outer(up, _) => {
                        self.value(&Said::Outer(*up, path[..1].to_vec()), subject)?
                    }
                    _ => self.value(&Said::Inner(path[..1].to_vec()), subject)?,
                };
                let has = match (self.sv, not) {
                    (true, true) => "inte har en plats",
                    (true, false) => "har en plats",
                    (false, true) => "does not have a place",
                    (false, false) => "has a place",
                };
                Some(format!("{row} {has}"))
            }
            Said::Changed(of) => (self.type_of(of)? == &Base::Bool)
                .then(|| self.value(said, subject))?
                .map(|name| format!("{name} {}", is(self.t("ticked", "ikryssat")))),
            Said::Path(path) | Said::Outer(_, path) | Said::Inner(path) => (self.base(path)?
                == &Base::Bool)
                .then_some(())
                .and_then(|()| self.value(said, subject))
                .map(|name| format!("{name} {}", is(self.t("ticked", "ikryssat")))),
            Said::Pair(op, a, b) if op == "and" || op == "or" => {
                let own = self.word(said, not);
                let part = |side: &Said| {
                    let text = self.clause(side, subject, not)?;
                    let mixed = self.word(side, not).is_some_and(|word| Some(word) != own);
                    Some(if mixed { format!("({text})") } else { text })
                };
                let word = if own == Some("and") {
                    self.t("and", "och")
                } else {
                    self.t("or", "eller")
                };
                Some(format!("{} {word} {}", part(a)?, part(b)?))
            }
            Said::Pair(op, a, b) => {
                let time = self.timed(a) || self.timed(b);
                // A record for itself is one row, not all of them.
                let side = |side: &Said| match side {
                    Said::Path(path) if path.len() == 1 && self.found(&path[0]).is_some() => {
                        let row = self.t("the row in", "raden i");
                        Some(format!("{row} {}", self.data(&path[0])))
                    }
                    side => {
                        let said = self.value(side, subject)?;
                        // Without a record to read from, a number is 0.
                        let number =
                            matches!(self.type_of(side), Some(Base::Int | Base::Decimal(_)));
                        let none = if number {
                            self.missing(side, subject)?
                        } else {
                            vec![]
                        };
                        Some(if none.is_empty() {
                            said
                        } else {
                            let or = none.join(self.t(" or ", " eller "));
                            format!("{said} (0 {} {or})", self.t("when", "när"))
                        })
                    }
                };
                let left = side(a)?;
                let right = side(b)?;
                let empty = |side: &Said| {
                    matches!(side, Said::Text(text) if text.is_empty())
                        || matches!(side, Said::Path(path) if path.len() == 1 && path[0] == "none")
                };
                let word = match (op.as_str(), time) {
                    ("==" | "!=", _) if empty(b) => {
                        let filled = (op == "!=") != not;
                        return Some(match (self.sv, filled) {
                            (true, true) => format!("{left} är ifyllt"),
                            (true, false) => format!("{left} är tomt"),
                            (false, true) => format!("{left} is filled in"),
                            (false, false) => format!("{left} is empty"),
                        });
                    }
                    // "The person logged in is X" is how it is said, not the other way around.
                    ("==" | "!=", _) if matches!(b.as_ref(), Said::Path(p) if p == &["me"]) => {
                        let person = self.t("the person logged in", "den inloggade");
                        return Some(match (self.sv, (op == "!=") != not) {
                            (true, true) => format!("{person} inte är {left}"),
                            (true, false) => format!("{person} är {left}"),
                            (false, true) => format!("{person} is not {left}"),
                            (false, false) => format!("{person} is {left}"),
                        });
                    }
                    ("==" | "!=", _) => {
                        return Some(match (self.sv, (op == "!=") != not) {
                            (true, true) => format!("{left} inte är {right}"),
                            (true, false) => format!("{left} är {right}"),
                            (false, true) => format!("{left} is not {right}"),
                            (false, false) => format!("{left} is {right}"),
                        });
                    }
                    ("has", _) => {
                        return Some(match (self.sv, not) {
                            (true, true) => format!("{left} inte innehåller {right}"),
                            (true, false) => format!("{left} innehåller {right}"),
                            (false, true) => format!("{left} does not contain {right}"),
                            (false, false) => format!("{left} contains {right}"),
                        });
                    }
                    ("<", true) => self.t("before", "före"),
                    (">", true) => self.t("after", "efter"),
                    ("<=", true) => self.t("at the latest", "senast"),
                    (">=", true) => self.t("at the earliest", "tidigast"),
                    ("<", false) => self.t("less than", "mindre än"),
                    (">", false) => self.t("more than", "mer än"),
                    ("<=", false) => self.t("at most", "högst"),
                    (">=", false) => self.t("at least", "minst"),
                    _ => return None,
                };
                let mut said = format!("{left} {} {right}", is(word));
                if not && time {
                    let mut none = self.missing(a, subject)?;
                    none.extend(self.missing(b, subject)?);
                    for none in none {
                        said += &format!(" {} {none}", self.t("or", "eller"));
                    }
                }
                Some(said)
            }
            Said::Text(_) | Said::Number(_) | Said::Fold(..) | Said::Length(_) => None,
        }
    }
}

/// `Bid.amount` in `least(Bid.amount) else 0`: what a value that is counted is about.
pub fn counted(code: &str) -> Option<String> {
    match read(code)? {
        Said::Fold(_, of, ..) => match *of {
            Said::Path(path) => Some(path.join(".")),
            _ => None,
        },
        _ => None,
    }
}

/// Words that stand for a value and not for a record.
fn constant(path: &[String]) -> bool {
    matches!(path, [one] if ["true", "false", "me", "today", "now", "none"].contains(&one.as_str()))
}

/// One list further out, except for what is counted in it.
fn outer(said: Said, nest: usize) -> Said {
    let all = |said: Box<Said>, nest| Box::new(outer(*said, nest));
    match said {
        Said::Path(path) if nest == 0 && !constant(&path) => Said::Outer(1, path),
        Said::Outer(up, path) if up >= nest => Said::Outer(up + 1, path),
        Said::Not(a) => Said::Not(all(a, nest)),
        Said::Length(a) => Said::Length(all(a, nest)),
        Said::Changed(a) => Said::Changed(all(a, nest)),
        Said::Pair(op, a, b) => Said::Pair(op, all(a, nest), all(b, nest)),
        Said::Fold(kind, of, filter, none) => Said::Fold(
            kind,
            all(of, nest + 1),
            filter.map(|f| all(f, nest + 1)),
            none.map(|n| all(n, nest)),
        ),
        said => said,
    }
}

/// As seen from the record that a sentence is about, `up` lists out. For a new record it is -1.
fn seen_from(said: Said, up: isize, nest: isize) -> Said {
    let all = |said: Box<Said>, nest| Box::new(seen_from(*said, up, nest));
    let row = |at: isize, path: Vec<String>| {
        if at < nest || constant(&path) {
            return match at {
                0 => Said::Path(path),
                at => Said::Outer(at.unsigned_abs(), path),
            };
        }
        match at - nest - up {
            0 if nest == 0 => Said::Path(path),
            ..0 => Said::Inner(path),
            far => Said::Outer(far.unsigned_abs().max(1), path),
        }
    };
    match said {
        Said::Path(path) => row(0, path),
        Said::Outer(at, path) => row(at.cast_signed(), path),
        Said::Not(a) => Said::Not(all(a, nest)),
        Said::Length(a) => Said::Length(all(a, nest)),
        Said::Changed(a) => Said::Changed(all(a, nest)),
        Said::Pair(op, a, b) => Said::Pair(op, all(a, nest), all(b, nest)),
        Said::Fold(kind, of, filter, none) => Said::Fold(
            kind,
            all(of, nest + 1),
            filter.map(|f| all(f, nest + 1)),
            none.map(|n| all(n, nest)),
        ),
        said => said,
    }
}

fn read(code: &str) -> Option<Said> {
    let mut reader = Reader {
        tokens: tokens(code)?,
        at: 0,
        depth: 0,
    };
    let said = reader.all()?;
    (reader.at == reader.tokens.len()).then_some(said)
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Text(String),
    Number(String),
    Name(String),
    Sign(String),
}

fn tokens(code: &str) -> Option<Vec<Token>> {
    let mut found = vec![];
    let mut rest = code;
    while let Some(first) = rest.chars().next() {
        let size = if first == ' ' {
            1
        } else if first == '"' {
            let mut escaped = false;
            let end = rest[1..].find(|c| {
                let ends = c == '"' && !escaped;
                escaped = c == '\\' && !escaped;
                ends
            })?;
            // Escapes stay as they are, except the two that everybody can read.
            let mut text = String::new();
            let mut all = rest[1..=end].chars().peekable();
            while let Some(c) = all.next() {
                let next = all.next_if(|n| c == '\\' && matches!(n, '"' | '\\'));
                text.push(next.unwrap_or(c));
            }
            found.push(Token::Text(text));
            end + 2
        } else if first.is_ascii_digit() {
            let end = rest.find(|c: char| !(c.is_ascii_digit() || c == '.'));
            let end = end.unwrap_or(rest.len());
            found.push(Token::Number(rest[..end].into()));
            end
        } else if first.is_alphabetic() || first == '_' {
            let end = rest.find(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '.')));
            let end = end.unwrap_or(rest.len());
            found.push(Token::Name(rest[..end].into()));
            end
        } else {
            let two = ["==", "!=", "<=", ">="];
            let sign = two.into_iter().find(|s| rest.starts_with(s));
            let sign = sign.unwrap_or(&rest[..first.len_utf8()]);
            found.push(Token::Sign(sign.into()));
            sign.len()
        };
        rest = &rest[size..];
    }
    Some(found)
}

struct Reader {
    tokens: Vec<Token>,
    at: usize,
    depth: usize,
}

impl Reader {
    fn sign(&mut self, sign: &str) -> Option<()> {
        let there = matches!(self.tokens.get(self.at), Some(Token::Sign(s)) if s == sign);
        there.then(|| self.at += 1)
    }

    fn word(&mut self, word: &str) -> Option<()> {
        let there = matches!(self.tokens.get(self.at), Some(Token::Name(n)) if n == word);
        there.then(|| self.at += 1)
    }

    /// Every pair stands in brackets, except conditions that hold together.
    fn all(&mut self) -> Option<Said> {
        let mut said = self.pair()?;
        while self.word("and").is_some() {
            said = Said::Pair("and".into(), said.into(), self.pair()?.into());
        }
        Some(said)
    }

    fn pair(&mut self) -> Option<Said> {
        let left = self.one()?;
        let op = match self.tokens.get(self.at) {
            Some(Token::Sign(s)) if s != ")" && s != "," && s != "(" => s.clone(),
            Some(Token::Name(n)) if n == "or" || n == "has" => n.clone(),
            _ => return Some(left),
        };
        self.at += 1;
        Some(Said::Pair(op, left.into(), self.one()?.into()))
    }

    fn one(&mut self) -> Option<Said> {
        self.depth += 1;
        let said = (self.depth < DEEPEST).then(|| self.any()).flatten();
        self.depth -= 1;
        said
    }

    fn any(&mut self) -> Option<Said> {
        let token = self.tokens.get(self.at)?.clone();
        self.at += 1;
        match token {
            Token::Text(text) => Some(Said::Text(text)),
            Token::Number(digits) => Some(Said::Number(digits)),
            Token::Sign(s) if s == "(" => {
                let said = self.all()?;
                self.sign(")")?;
                Some(said)
            }
            Token::Sign(s) if s == "-" => {
                self.sign("(")?;
                let Said::Number(digits) = self.one()? else {
                    return None;
                };
                self.sign(")")?;
                Some(Said::Number(format!("-{digits}")))
            }
            Token::Sign(_) => None,
            Token::Name(name) if name == "only" => {
                self.word("own")?;
                self.one()
            }
            Token::Name(name) if name == "not" => {
                self.sign("(")?;
                let said = self.all()?;
                self.sign(")")?;
                Some(Said::Not(said.into()))
            }
            Token::Name(name) => {
                if name == OUTER.trim_end() {
                    return Some(outer(self.one()?, 0));
                }
                if self.sign("(").is_none() {
                    if name.starts_with('.') || name.ends_with('.') {
                        return None;
                    }
                    return Some(Said::Path(name.split('.').map(String::from).collect()));
                }
                if name == CHANGED.trim_end_matches('(') {
                    let mut of = self.one()?;
                    self.sign(")")?;
                    // The way goes on from a link that was changed.
                    if let Some(Token::Name(rest)) = self.tokens.get(self.at)
                        && let (Some(rest), Said::Path(path)) = (rest.strip_prefix('.'), &mut of)
                    {
                        path.extend(rest.split('.').map(String::from));
                        self.at += 1;
                    }
                    return Some(Said::Changed(of.into()));
                }
                if name == "length" {
                    let of = self.one()?;
                    self.sign(")")?;
                    return Some(Said::Length(of.into()));
                }
                if !["count", "sum", "least", "most", "average"].contains(&name.as_str()) {
                    return None;
                }
                let of = self.one()?;
                let filter = match self.word("where") {
                    Some(()) => Some(self.all()?.into()),
                    None => None,
                };
                self.sign(")")?;
                let none = match self.word("else") {
                    Some(()) => Some(self.one()?.into()),
                    None => None,
                };
                Some(Said::Fold(name, of.into(), filter, none))
            }
        }
    }
}
