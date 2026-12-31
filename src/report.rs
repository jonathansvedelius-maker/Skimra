//! What a change does to people's rights, in words for the person who is responsible for the
//! data and does not read code. It is written in the language of the app.
//!
//! Nothing may be left out. What is only technical is counted when something plainer on the same
//! screen already tells about the change, and written out when nothing else does.
use std::collections::{BTreeMap, BTreeSet};

use crate::ast::Base;
use crate::ir::{Audience, Data, Expr, Field, Limit, Program, Screen};
use crate::less;
use crate::rights::{
    self, API, APP, Change, Fact, HOLDER, OUTER, OWN_RECEIPT, PEOPLE, PLUS, STEP, TOGETHER,
    UNIQUE_WHERE, fresh, is_path, only_own,
};
use crate::words::{Words, bare, counted, quoted};

/// Texts from the code must not be able to look like lines that Skimra wrote.
pub fn plain(text: &str) -> String {
    let show = |c: char| match c {
        c if c.is_control()
            || matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{061c}' | '\u{200e}' | '\u{200f}') =>
        {
            c.escape_unicode().to_string()
        }
        c => c.to_string(),
    };
    text.chars().map(show).collect()
}

/// Something in the contract that is not a right for one person, such as a reason.
#[derive(Debug, PartialEq)]
pub struct Note {
    pub kind: &'static str,
    pub text: String,
}

pub fn swedish(program: &Program) -> bool {
    program.language.as_deref() == Some("sv")
}

/// Everything that is different between two versions. Without anything but LESS in it, nobody can do more.
pub fn review<'a>(
    old: &Program,
    new: &Program,
    before: &'a [Fact],
    after: &'a [Fact],
) -> (Vec<Change<'a>>, Vec<Note>) {
    let mut changes = rights::compare(before, after);
    let unproved = less::check(old, new, after, &mut changes);
    let sv = swedish(new);
    let words = Words { old, new, sv };
    let mut places: BTreeMap<_, Vec<String>> = BTreeMap::new();
    for place in unproved {
        let lines = places.entry((place.screen, place.button)).or_default();
        lines.push(place.line.to_string());
        lines.dedup();
    }
    let mut all = notes(old, new);
    all.extend(words.openings(before, after));
    all.extend(places.into_iter().map(|((screen, button), lines)| {
        let line = match lines.len() {
            1 => words.t("line", "rad"),
            _ => words.t("lines", "rad"),
        };
        let screen = words.screen(&screen);
        let what = match button {
            Some(label) => format!("{} {}", words.t("The button", "Knappen"), quoted(&label)),
            None => words.t("Something", "Något").into(),
        };
        let text = words.t(
            "is not the same as before, and it cannot be shown that nobody gets to see or do more. Somebody who reads code has to look at it",
            "är inte som förut, och det går inte att visa att ingen får se eller göra mer. Någon som läser kod måste titta på det",
        );
        let on = words.t("on", "på");
        Note {
            kind: "CHANGED",
            text: format!("{what} {on} {screen} {text} ({line} {}).", lines.join(", ")),
        }
    }));
    (changes, all)
}

/// Reasons, terms and how long things are kept. A change there is always for a person to judge.
pub fn notes(old: &Program, new: &Program) -> Vec<Note> {
    let sv = swedish(new);
    let words = Words { old, new, sv };
    let mut found = vec![];
    let mut changed = |what: String, before: Option<&str>, after: Option<&str>| {
        found.extend(words.differs(what, before, after));
    };
    for purpose in &new.contract.purposes {
        let name = &purpose.name;
        // Without an earlier one, the reason is news to the reader.
        let previous = old.contract.purposes.iter().find(|p| p.name == *name);
        let reason = previous.map(|p| p.reason.as_str());
        let what = words.t("The reason for", "Skälet till");
        changed(format!("{what} {name}"), reason, Some(&purpose.reason));
        let basis = previous.and_then(|p| p.basis.as_deref());
        let what = words.t("The basis for", "Grunden för");
        changed(format!("{what} {name}"), basis, purpose.basis.as_deref());
    }
    // Moved to another purpose, a screen asks for or shows the same data for another reason.
    for screen in &new.screens {
        let same = |s: &&Screen| s.name == screen.name && s.api == screen.api;
        let Some(before) = old.screens.iter().find(same) else {
            continue;
        };
        let said = |p: &Program, screen: &Screen| {
            let name = screen.purpose.as_ref()?;
            let purpose = p.contract.purposes.iter().find(|p| p.name == *name)?;
            let basis = purpose.basis.iter().map(|b| format!(" ({b})"));
            Some(format!("{}{}", purpose.reason, basis.collect::<String>()))
        };
        let what = words.t(
            "The reason for using data on",
            "Skälet till att använda uppgifter på",
        );
        if screen.purpose != before.purpose {
            let mut texts = [said(old, before), said(new, screen)];
            // Two purposes can be described with the same words, and are not the same for that.
            if texts[0] == texts[1] {
                for (text, screen) in texts.iter_mut().zip([before, screen]) {
                    let name = screen.purpose.as_deref().unwrap_or_default();
                    *text = text.take().map(|text| format!("{name}: {text}"));
                }
            }
            let [before, after] = texts;
            changed(
                format!("{what} {}", words.screen(&screen.name)),
                before.as_deref(),
                after.as_deref(),
            );
        }
    }
    let days = |p: &Program| p.space.as_ref().map(|s| s.days.to_string());
    let what = words.t(
        "The number of days that things are kept",
        "Antal dagar som uppgifterna sparas",
    );
    changed(what.into(), days(old).as_deref(), days(new).as_deref());
    let limit = |p: &Program| p.space.as_ref().map(|s| s.days);
    if let (Some(a), Some(b)) = (limit(old), limit(new))
        && b > a
        && let Some(note) = found.last_mut()
    {
        note.kind = "MORE";
    }
    let mut changed = |what: String, before: Option<&str>, after: Option<&str>| {
        found.extend(words.differs(what, before, after));
    };
    let terms = |p: &Program| {
        let terms = p.terms.as_ref()?;
        Some(format!("{}: {}", terms.title, terms.body.join(" ")))
    };
    let what = words.t("The terms", "Villkoren");
    changed(what.into(), terms(old).as_deref(), terms(new).as_deref());
    for data in &new.data {
        if let Some(before) = old.data.iter().find(|d| d.name == data.name) {
            found.extend(words.limits(before, data));
            found.extend(words.steps(before, data));
            found.extend(words.taken(before, data));
            found.extend(words.places(before, data));
            found.extend(words.kept(before, data));
        } else {
            found.extend(words.ends(data));
        }
    }
    found.extend(words.deleted());
    found
}

/// Whether an empty date can keep the record.
fn waits(data: &Data) -> bool {
    let after = data.keep.as_ref().and_then(|k| k.after.as_ref());
    after.is_some_and(|after| data.fields.iter().any(|f| f.name == *after && f.optional))
}

impl Words<'_> {
    fn differs(&self, what: String, before: Option<&str>, after: Option<&str>) -> Option<Note> {
        let said = |text: Option<&str>| {
            text.map_or(self.t("nothing", "inget").into(), |t| {
                format!("\"{}\"", plain(t))
            })
        };
        (before != after).then(|| Note {
            kind: "CHANGED",
            text: self.changed(&what, &said(before), &said(after)),
        })
    }

    fn changed(&self, what: &str, before: &str, after: &str) -> String {
        format!("{what}: {after}. {}: {before}.", self.t("Before", "Förut"))
    }

    fn of(&self, data: &str, field: &str) -> String {
        self.path(data, &[field.to_string()])
            .unwrap_or_else(|| quoted(field))
    }

    /// Whether somebody has to open what a screen shows, and for how long it then stays open. The same
    /// field can also be moved to a screen that is never closed, and the rights are then the same as before.
    fn openings(&self, before: &[Fact], after: &[Fact]) -> Vec<Note> {
        // Never closed counts as longer than any number of hours.
        let of = |p: &Program, screen: &Screen| {
            let mut purposes = p.contract.purposes.iter();
            let purpose = purposes.find(|p| Some(&p.name) == screen.purpose.as_ref());
            purpose.and_then(|p| p.open).unwrap_or(u32::MAX)
        };
        let said = |hours: u32| match hours {
            u32::MAX => self
                .t(
                    "always there, without opening",
                    "alltid framme, utan att öppnas",
                )
                .to_string(),
            1 => self
                .t("opened for 1 hour at a time", "öppnas för 1 timme i taget")
                .to_string(),
            hours if self.sv => format!("öppnas för {hours} timmar i taget"),
            hours => format!("opened for {hours} hours at a time"),
        };
        let note = |what: String, before: u32, after: u32| {
            (before != after).then(|| Note {
                kind: if after > before { "MORE" } else { "LESS" },
                text: self.changed(&what, &said(before), &said(after)),
            })
        };
        let mut found = vec![];
        // Screens that are told about as a whole, and what they were before.
        let mut whole = BTreeSet::new();
        for screen in &self.new.screens {
            let mut earlier = self.old.screens.iter();
            let earlier = earlier.find(|s| s.name == screen.name && s.api == screen.api);
            if let Some(earlier) = earlier {
                let what = format!(
                    "{} {}",
                    self.t("What is shown on", "Det som visas på"),
                    self.screen(&screen.name)
                );
                let hours = (of(self.old, earlier), of(self.new, screen));
                found.extend(note(what, hours.0, hours.1));
                if hours.1 > hours.0 {
                    whole.insert((rights::name(screen), hours.0));
                }
            }
        }
        // The same right on a screen that is open for longer than every one that gave it before. The comparison
        // of rights calls that as much as before, whatever the screen is called and whichever purpose it has.
        let hours_of = |p: &Program| -> BTreeMap<String, u32> {
            let all = p.screens.iter();
            all.map(|s| (rights::name(s), of(p, s))).collect()
        };
        let (old_hours, new_hours) = (hours_of(self.old), hours_of(self.new));
        // What is not on a screen of the app is never closed.
        let at = |all: &BTreeMap<String, u32>, f: &Fact| *all.get(&f.screen).unwrap_or(&u32::MAX);
        let mut known: BTreeMap<_, Vec<&Fact>> = BTreeMap::new();
        for fact in before {
            let key = (fact.who.as_str(), fact.action.as_str());
            known.entry(key).or_default().push(fact);
        }
        let longest = |f: &Fact, gives: &dyn Fn(&Fact) -> bool| {
            let all = known.get(&(f.who.as_str(), f.action.as_str()));
            let all = all.into_iter().flatten().filter(|g| {
                gives(g)
                    && f.within(g)
                    && (g.bulk || !f.bulk)
                    && (g.how == f.how || g.how.is_empty())
            });
            all.map(|g| at(&old_hours, g)).max()
        };
        let mut longer: BTreeMap<_, (BTreeSet<&str>, BTreeSet<String>)> = BTreeMap::new();
        let mut tell = |f: &'_ Fact, who, field: String, before: u32| {
            let key = (f.screen.clone(), before, at(&new_hours, f));
            let (people, fields) = longer.entry(key).or_default();
            people.insert(who);
            fields.insert(field);
        };
        // Those that stand together come last, and only tell what neither of the two has told by itself.
        let (joined, single): (Vec<_>, Vec<_>) = after
            .iter()
            .partition(|f| TOGETHER.contains(&f.action.as_str()));
        let mut alone = BTreeSet::new();
        for f in single.into_iter().chain(joined) {
            let now = at(&new_hours, f);
            let less = |hours: Option<u32>| hours.filter(|h| *h < now);
            if !TOGETHER.contains(&f.action.as_str()) {
                if let Some(hours) = less(longest(f, &|g| g.field == f.field)) {
                    alone.insert((f.who.as_str(), f.screen.as_str(), f.field.as_str()));
                    tell(f, f.who.as_str(), self.target(&f.field), hours);
                }
                continue;
            }
            // What was seen in one row only when it was open. Two at a time, since a third can be new.
            let parts: Vec<_> = f.field.split(PLUS).collect();
            for (i, one) in parts.iter().enumerate() {
                for two in &parts[i + 1..] {
                    let told = |p| alone.contains(&(f.who.as_str(), f.screen.as_str(), p));
                    if told(*one) || told(*two) {
                        continue;
                    }
                    let both = |g: &Fact| {
                        let has = |part: &str| g.field.split(PLUS).any(|p| p == part);
                        has(one) && has(two)
                    };
                    if let Some(hours) = less(longest(f, &both)) {
                        let with = self.t("together with", "tillsammans med");
                        let said = format!("{} {with} {}", self.target(one), self.target(two));
                        tell(f, f.who.as_str(), said, hours);
                    }
                }
            }
        }
        for ((screen, before, after), (who, fields)) in longer {
            if whole.contains(&(screen.clone(), before)) {
                continue;
            }
            let who: Vec<_> = who.into_iter().map(|w| self.who(w)).collect();
            let fields: Vec<_> = fields.into_iter().collect();
            let name = screen.strip_prefix(API).unwrap_or(&screen);
            let what = format!(
                "{} {} {} {} {}",
                self.list(&fields),
                self.t("on", "på"),
                self.screen(name),
                self.t("for", "för"),
                self.list(&who)
            );
            found.extend(note(what, before, after));
        }
        found
    }

    /// Longer, or no limit at all, keeps people's data for longer. Shorter removes what is already over.
    fn kept(&self, old: &Data, new: &Data) -> Option<Note> {
        let (before, after) = (self.how_long(self.old, old), self.how_long(self.new, new));
        if before == after {
            return None;
        }
        // What the days count from, how many they are, and whether an empty date can stop them from being counted.
        let limit = |p: &Program, data: &Data| match (&data.keep, &p.space) {
            (Some(keep), _) => Some((keep.after.clone(), false, keep.days, waits(data))),
            (None, Some(space)) => Some((None, true, space.days, false)),
            (None, None) => None,
        };
        let kind = match (limit(self.old, old), limit(self.new, new)) {
            (Some(_), None) => "MORE",
            // It ended before the space did, and now goes with it.
            (Some((_, false, ..)), Some((_, true, ..))) if self.old.space.is_some() => "MORE",
            // Days that count from something else can end sooner or later, so that is for a person to judge.
            (Some((from, all, a, never)), Some((to, whole, b, waits)))
                if (from == to && all == whole && b > a) || (waits && !never) =>
            {
                "MORE"
            }
            _ => "CHANGED",
        };
        Some(Note {
            kind,
            text: self.changed(&self.time_of(new), &before, &after),
        })
    }

    /// New data says how long it is kept, when something in it is protected or somebody has to remove it.
    fn ends(&self, new: &Data) -> Option<Note> {
        let protected = new.fields.iter().any(|f| f.personal);
        let said = new.stays.is_some() || (new.keep.is_some() && protected);
        said.then(|| Note {
            kind: "CHANGED",
            text: format!("{}: {}.", self.time_of(new), self.how_long(self.new, new)),
        })
    }

    fn time_of(&self, data: &Data) -> String {
        let name = self.data(&data.name);
        if self.sv {
            format!("Så länge sparas {name}")
        } else {
            format!("How long {name} is kept")
        }
    }

    fn how_long(&self, program: &Program, data: &Data) -> String {
        match &data.keep {
            None => match &data.stays {
                Some(why) => {
                    let until = self.t(
                        "until somebody removes it, because",
                        "tills någon tar bort det, eftersom",
                    );
                    format!("{until} {}", quoted(why))
                }
                None if program.space.is_some() => self
                    .t("as long as the space", "lika länge som allt annat i den")
                    .to_string(),
                None => self.t("no limit", "ingen gräns").to_string(),
            },
            Some(keep) => {
                let days = format!("{} {}", keep.days, self.t("days after", "dagar efter"));
                match &keep.after {
                    Some(after) => {
                        let empty = if waits(data) {
                            self.t(
                                ", and for as long as that is empty",
                                ", och så länge det är tomt",
                            )
                        } else {
                            ""
                        };
                        format!("{days} {}{empty}", self.of(&data.name, after))
                    }
                    None => format!("{days} {}", self.t("it is made", "att det lades till")),
                }
            }
        }
    }

    /// What `skimra run` deletes from the database when this version starts. It cannot be undone, so it is
    /// for a person to judge like everything else that is kept. SQLite ignores the case of a to z in names.
    fn deleted(&self) -> Vec<Note> {
        let same = |a: &str, b: &str| a.eq_ignore_ascii_case(b);
        let mut found = vec![];
        for before in &self.old.data {
            let name = self.data(&before.name);
            let mut gone = vec![];
            match self.new.data.iter().find(|d| same(&d.name, &before.name)) {
                None => gone.push(format!(
                    "{} {name}",
                    self.t("everything stored as", "allt som sparats som")
                )),
                Some(now) => {
                    let lost = before.fields.iter();
                    let lost = lost.filter(|f| !now.fields.iter().any(|n| same(&n.name, &f.name)));
                    gone.extend(lost.map(|f| {
                        let field = self.of(&before.name, &f.name);
                        format!("{field} {} {name}", self.t("in", "i"))
                    }));
                }
            }
            let what = self.t(
                "Deleted from the database when skimra run starts this version",
                "Raderas ur databasen när versionen startas med skimra run",
            );
            found.extend(gone.into_iter().map(|gone| Note {
                kind: "CHANGED",
                text: format!("{what}: {gone}."),
            }));
        }
        found
    }

    /// A field that gets steps, or loses them. Each step for itself is a right that somebody has.
    fn steps(&self, old: &Data, new: &Data) -> Vec<Note> {
        let mut found = vec![];
        for field in &new.fields {
            let Some(before) = old.fields.iter().find(|f| f.name == field.name) else {
                continue;
            };
            let (kind, text) = match (before.steps.is_empty(), field.steps.is_empty()) {
                (true, false) => (
                    "LESS",
                    self.t(
                        "can only change step by step, and each step is kept.",
                        "kan bara ändras stegvis, och varje steg sparas.",
                    ),
                ),
                (false, true) => (
                    "MORE",
                    self.t(
                        "can change in any way. Before there were steps, and each one was kept.",
                        "kan ändras hur som helst. Förut fanns bestämda steg, och varje steg sparades.",
                    ),
                ),
                _ => continue,
            };
            let name = self.of(&new.name, &field.name);
            let of = format!("{} {}", self.t("in", "i"), self.data(&new.name));
            found.push(Note {
                kind,
                text: format!("{name} {of} {text}"),
            });
        }
        found
    }

    /// What a field can hold. A new choice, or nothing at all, can make a condition true that never was.
    fn taken(&self, old: &Data, new: &Data) -> Vec<Note> {
        let mut found = vec![];
        for field in &new.fields {
            let Some(before) = old.fields.iter().find(|f| f.name == field.name) else {
                continue;
            };
            let name = self.of(&new.name, &field.name);
            let name = format!("{name} {} {}", self.t("in", "i"), self.data(&new.name));
            let mut tell = |kind, text: String| {
                found.push(Note {
                    kind,
                    text: format!("{name} {text}."),
                });
            };
            if field.base != before.base {
                tell(
                    "CHANGED",
                    self.t(
                        "holds another kind of value than before",
                        "innehåller en annan sorts värde än förut",
                    )
                    .into(),
                );
            }
            // Without choices any text can be typed in.
            if field.base == Base::Text {
                match (before.choices.is_empty(), field.choices.is_empty()) {
                    (false, true) => {
                        let any = self.t(
                            "can now be anything that somebody types in",
                            "kan nu vara vad som helst som någon skriver in",
                        );
                        tell("MORE", any.into());
                        continue;
                    }
                    (true, false) => {
                        let some: Vec<_> = field.choices.iter().map(|c| quoted(c)).collect();
                        let can = self.t("can now only be", "kan nu bara vara");
                        let or = self.t(" or ", " eller ");
                        tell("LESS", format!("{can} {}", some.join(or)));
                        continue;
                    }
                    _ => {}
                }
            }
            let only = |some: &Field, without: &Field| -> Option<String> {
                let some = some.choices.iter().filter(|c| !without.choices.contains(c));
                let some: Vec<_> = some.map(|c| quoted(c)).collect();
                (!some.is_empty()).then(|| self.list(&some))
            };
            if let Some(more) = only(field, before) {
                let can = self.t("can now also be", "kan nu också vara");
                tell("MORE", format!("{can} {more}"));
            }
            if let Some(less) = only(before, field) {
                let can = self.t("can no longer be", "kan inte längre vara");
                tell("LESS", format!("{can} {less}"));
            }
            match (before.optional, field.optional) {
                (false, true) => tell(
                    "MORE",
                    self.t("can now be left empty", "kan nu lämnas tomt").into(),
                ),
                (true, false) => tell(
                    "LESS",
                    self.t("has to be filled in now", "måste nu fyllas i")
                        .into(),
                ),
                _ => {}
            }
        }
        found
    }

    fn places(&self, old: &Data, new: &Data) -> Option<Note> {
        let (before, after) = (room(self.sv, old), room(self.sv, new));
        let test = |data: &Data| data.places.as_ref().map(|p| format!("{:?}", p.filter));
        if before == after && test(old) == test(new) {
            return None;
        }
        let kind = match (&before, &after) {
            (Some(_), None) => "MORE",
            (None, _) => "LESS",
            _ => "CHANGED",
        };
        let rule = if before == after {
            self.t(
                " Who is counted has changed.",
                " Vilka som räknas är ändrat.",
            )
        } else {
            ""
        };
        let said = |data: &Data| {
            let Some(places) = &data.places else {
                return self.t("no limit", "ingen gräns").to_string();
            };
            let path = |path: &[String]| {
                let found = self.path(&data.name, path);
                found.unwrap_or_else(|| quoted(&path.join(".")))
            };
            let mut said = match &places.limit {
                Limit::Number(number) => number.to_string(),
                Limit::Field(limit) => path(limit),
            };
            if !places.each.is_empty() {
                let each: Vec<_> = places
                    .each
                    .iter()
                    .map(|e| path(std::slice::from_ref(e)))
                    .collect();
                let of = self.t("for each", "för varje");
                said += &format!(" {of} {}", self.list(&each));
            }
            said
        };
        let what = self.t("The number of places in", "Antal platser i");
        let what = format!("{what} {}", self.data(&new.name));
        Some(Note {
            kind,
            text: self.changed(&what, &said(old), &said(new)) + rule,
        })
    }

    /// Who the data itself lets in, whatever the screens show today. A wider limit is more, also when no screen uses it.
    fn limits(&self, old: &Data, new: &Data) -> Vec<Note> {
        let everyone = |who: &Audience| -> BTreeSet<String> {
            let people = who.people.iter().map(|p| p.join("."));
            people.chain(who.roles.iter().cloned()).collect()
        };
        // Roles and people can be called the same, so it is said which one it is.
        let said = |data: &Data, who: Option<&Audience>| {
            let Some(who) = who else {
                return self.t("no limit", "ingen gräns").to_string();
            };
            let role = self.t("everybody with the role", "alla med rollen");
            let roles = who.roles.iter().map(|r| format!("{role} {}", self.role(r)));
            let person = self.t("the person in", "den som står som");
            let people = who.people.iter().map(|path| {
                let found = self.path(&data.name, path);
                let found = found.unwrap_or_else(|| quoted(&path.join(".")));
                format!("{person} {found}")
            });
            let all: Vec<_> = roles.chain(people).collect();
            if all.is_empty() {
                self.t("nobody", "ingen").into()
            } else {
                self.list(&all)
            }
        };
        let mut found = vec![];
        for (what, before, after) in [
            (
                self.t("Who may see", "Vilka som får se"),
                &old.seen,
                &new.seen,
            ),
            (
                self.t("Who may change", "Vilka som får ändra"),
                &old.changed,
                &new.changed,
            ),
        ] {
            let kind = match (before.as_ref().map(everyone), after.as_ref().map(everyone)) {
                (before, after) if before == after => continue,
                (Some(before), Some(after)) if after.is_subset(&before) => "LESS",
                (None, _) => "LESS",
                _ => "MORE",
            };
            let (before, after) = (said(old, before.as_ref()), said(new, after.as_ref()));
            let what = format!("{what} {}", self.data(&new.name));
            found.push(Note {
                kind,
                text: self.changed(&what, &before, &after),
            });
        }
        found
    }
}

/// How many there is room for, in words.
pub fn room(sv: bool, data: &Data) -> Option<String> {
    let places = data.places.as_ref()?;
    let mut said = match &places.limit {
        Limit::Number(number) => number.to_string(),
        Limit::Field(path) => path.join("."),
    };
    if !places.each.is_empty() {
        let each = if sv { "för varje" } else { "for each" };
        said += &format!(" {each} {}", places.each.join(", "));
    }
    Some(said)
}

/// One right in one place, without which field and which line it is, so that those that say the same are told once.
#[derive(Clone, Eq, Ord, PartialEq, PartialOrd)]
struct Line {
    /// The sentence, with `HERE` where the field is named.
    text: String,
    /// Which records, now and before.
    records: String,
}

/// Where the name of a field goes in a sentence. No text from the code can hold it: see `plain`.
const HERE: char = '\u{1}';

impl Words<'_> {
    fn who(&self, who: &str) -> String {
        match who {
            "anyone" => self
                .t(
                    "Anyone, without logging in,",
                    "Vem som helst, utan att logga in,",
                )
                .into(),
            "everyone without login" => self.t("Everyone", "Alla").into(),
            HOLDER => self
                .t(
                    "Whoever has a receipt, without logging in,",
                    "Den som har ett kvitto, utan att logga in,",
                )
                .into(),
            role => self.role(role),
        }
    }

    fn screen(&self, name: &str) -> String {
        // The page for receipts is Skimra's own, and no screen can have that name.
        if name == "receipt" {
            return quoted(self.t("See what you sent", "Se det du har skickat"));
        }
        if name == PEOPLE {
            return quoted(self.t("People", "Personer"));
        }
        let mut screens = self.new.screens.iter().chain(&self.old.screens);
        let screen = screens.find(|s| s.name == name);
        quoted(screen.and_then(|s| s.label.as_deref()).unwrap_or(name))
    }

    /// Which records, as a person would say it. None when the right is not about records that are there.
    /// With `around`, also that there has to be something in the lists around it.
    fn records(&self, fact: &Fact, around: bool) -> Option<String> {
        let field = fact.field.trim_start_matches(OUTER);
        let up = (fact.field.len() - field.len()) / OUTER.len();
        let (root, name) = field.split_once('.').unwrap_or((field, ""));
        let mut all = self.new.data.iter().chain(&self.old.data);
        let data = all.find(|d| d.name == root);
        // Only a field that says me by itself makes a record somebody's own. Others name a person, like a leader.
        let starts_as_me = |f: &&Field| matches!(f.default, Some(Expr::Rt("me" | "self", _)));
        let mine: Vec<_> = data
            .iter()
            .flat_map(|d| &d.fields)
            .filter(starts_as_me)
            .collect();
        let own = match mine.as_slice() {
            [one] => OUTER.repeat(up) + &only_own(root, &one.name),
            _ => String::new(),
        };
        let (mut is_own, mut which, mut when) = (false, vec![], vec![]);
        for (condition, here) in fact.conditions.iter().zip(&fact.here) {
            if *here && (*condition == own || condition == OWN_RECEIPT) {
                is_own = true;
            } else if *here {
                which.push(condition.as_str());
            } else {
                when.push(condition.as_str());
            }
        }
        let new = fresh(&fact.action);
        let from = if new { -1 } else { up.cast_signed() };
        let which = self.conditions(&which, root, from);
        // A condition about that row says already that it is there.
        let named = |data: &str| {
            let field = format!("{data}.");
            let mut all = fact.conditions.iter().zip(&fact.here);
            all.any(|(c, here)| !here && c.contains(&field))
        };
        let mut when = self.conditions(&when, root, from);
        for data in fact.inside.iter().filter(|d| around && !named(d)) {
            if !when.is_empty() {
                when += self.t(" and ", " och ");
            }
            let there = self.t("there is at least one", "det finns minst en");
            when += &format!("{there} {}", self.data(data));
        }
        // A new record is nobody's yet, and a screen is no record.
        let Some(data) = data.filter(|_| !new) else {
            return (!when.is_empty())
                .then(|| format!("{} {when}", self.t("only when", "bara när")));
        };
        let owned = data.fields.iter().any(|f| {
            f.base == Base::Person || matches!(f.default, Some(Expr::Rt("me" | "self", _)))
        });
        // The sentence has named the records already when it is about them and not a field.
        let of = if name.is_empty() {
            String::new()
        } else {
            format!(" {}", self.data(root))
        };
        let mut said = match (is_own, which.is_empty()) {
            (true, true) => format!("{}{of}", self.t("only their own", "bara sina egna")),
            (true, false) => format!(
                "{}{of}, {} {which}",
                self.t("only their own", "bara sina egna"),
                self.t("where", "där")
            ),
            (false, false) if of.is_empty() => {
                format!("{} {which}", self.t("only those where", "bara de där"))
            }
            (false, false) => format!(
                "{}{of} {} {which}",
                self.t("only", "bara"),
                self.t("where", "där")
            ),
            (false, true) => {
                let others = if owned {
                    self.t(", also other people's", ", även andras")
                } else {
                    ""
                };
                format!("{}{of}{others}", self.t("all", "alla"))
            }
        };
        if !when.is_empty() {
            said += &format!(", {} {when}", self.t("when", "när"));
        }
        Some(said)
    }

    /// The name of the field, or what the code makes of it.
    fn field(&self, fact: &Fact) -> String {
        if fact.how.is_empty() || fact.action == "sort by" {
            return HERE.into();
        }
        let field = fact.field.trim_start_matches(OUTER);
        let up = (fact.field.len() - field.len()) / OUTER.len();
        let root = field.split('.').next().unwrap_or_default();
        // What is written to a new record is made of something else.
        let from = if fresh(&fact.action) {
            -1
        } else {
            up.cast_signed()
        };
        let made = self.made(&fact.how, root, from);
        if matches!(fact.action.as_str(), "change" | "add") {
            if is_path(&fact.how) {
                return format!("{HERE} {} {made}", self.t("to", "till"));
            }
            return format!(
                "{HERE} {} ({made})",
                self.t("to what the code works out", "till det som koden räknar ut")
            );
        }
        let part = self.t("something worked out from", "något som räknas ut från");
        format!("{part} {HERE} ({made})")
    }

    /// The sentence, and whether it is one that somebody who does not read code needs.
    fn action(&self, fact: &Fact) -> (String, bool) {
        let here = self.field(fact);
        let simple = |en: &str, sv: &str| (self.t(en, sv).replace('_', &here), true);
        let technical = |en: &str, sv: &str| (simple(en, sv).0, false);
        match fact.action.as_str() {
            "invite" => {
                let role = self.role(&fact.field);
                let said = if self.sv {
                    format!(
                        "kan släppa in andra som {role}: se deras konton, lägga till, byta roll, ta bort och ge en ny länk till den som inte har varit inne. Den som har länken kan logga in som personen tills den är använd"
                    )
                } else {
                    format!(
                        "can let others in as {role}: see their accounts, add, change the role, remove, and give a new link to somebody who has not been in. Whoever has the link can log in as that person until it has been used"
                    )
                };
                (said, true)
            }
            "start as" => (
                format!(
                    "{} {}",
                    self.t(
                        "can start a new one and becomes",
                        "kan starta en ny och blir"
                    ),
                    self.role(&fact.field)
                ),
                true,
            ),
            // What a number is counted from is told in a line of its own.
            "see" if counted(&fact.field).is_some() => technical("can see _", "kan se _"),
            "see" => simple("can see _", "kan se _"),
            "see masked" => simple(
                "can see that there is something in _, but not what",
                "kan se att det finns något i _, men inte vad",
            ),
            "download" => simple("can download _ as a file", "kan ladda ner _ som fil"),
            "search in" => simple("can search in _", "kan söka i _"),
            "count" => simple(
                "can see how many _ there are",
                "kan se hur många _ det finns",
            ),
            "sum" => simple("can see the sum of _", "kan se summan av _"),
            "least" => simple("can see the smallest _", "kan se minsta _"),
            "most" => simple("can see the largest _", "kan se största _"),
            "average" => simple("can see the average of _", "kan se medelvärdet av _"),
            // Where it is taken from is told by "can store".
            "change" | "add" if is_path(&fact.how) && !fact.how.is_empty() => {
                if fact.action == "change" {
                    technical("can change _", "kan ändra _")
                } else {
                    technical("can fill in _", "kan fylla i _")
                }
            }
            "change" => simple("can change _", "kan ändra _"),
            "remove" => simple("can remove _", "kan ta bort _"),
            "set" | "set on creation" => self.set(fact),
            "add" => simple("can add _", "kan lägga till _"),
            "send in" => simple("can fill in _", "kan fylla i _"),
            "log" => simple(
                "makes the app write _ to the log",
                "gör att appen skriver _ i loggen",
            ),
            "send to map" => simple(
                "can send _ to a map service",
                "kan skicka _ till en karttjänst",
            ),
            "open" if fact.screen.starts_with(API) => {
                simple("can get what it gives", "kan hämta det som ges där")
            }
            "open" => simple("can open the screen", "kan öppna skärmen"),
            "open file" => simple(
                "keeps the encrypted file _ open to every screen",
                "har den krypterade filen _ öppen för alla skärmar",
            ),
            "store openly" => simple(
                "keeps _ open to every screen, and does not encrypt it",
                "har _ öppet för alla skärmar, utan att kryptera det",
            ),
            "choose among all accounts for" => simple(
                "can see everybody who has an account, to choose _",
                "kan se alla som har ett konto, för att välja _",
            ),
            "upload image" => simple("can upload an image to _", "kan ladda upp en bild till _"),
            "upload file" => simple("can upload a file to _", "kan ladda upp en fil till _"),
            "download file" => simple("can open or download _", "kan öppna eller ladda ner _"),
            "see history of" => simple(
                "can see each step that _ has taken, and when",
                "kan se varje steg som _ har tagit, och när",
            ),
            "see who took steps in" => simple(
                "can see who took each step in _",
                "kan se vem som tog varje steg i _",
            ),
            "filter by" => technical("sees what _ decides", "ser det som _ avgör"),
            "sort by" if !fact.how.is_empty() => {
                let first: Vec<_> = fact.how.split(", ").map(|f| self.target(f)).collect();
                let first = self.list(&first);
                let same = self.t("among those with the same", "bland dem med samma");
                let (order, _) = simple("sees the order by _", "ser ordningen efter _");
                (format!("{order} {same} {first}"), false)
            }
            "sort by" => technical("sees the order by _", "ser ordningen efter _"),
            action if TOGETHER.contains(&action) => {
                let fields: Vec<_> = fact.field.split(PLUS).map(|f| self.target(f)).collect();
                let fields = self.list(&fields);
                let said = if action == TOGETHER[0] {
                    let sv = "kan se vilka som hör ihop av";
                    format!(
                        "{} {fields}",
                        self.t("can see which belong together of", sv)
                    )
                } else {
                    let sv = "kan ladda ner i samma fil, så att det syns vad som hör ihop:";
                    let en =
                        "can download in the same file, so that it shows what belongs together:";
                    format!("{} {fields}", self.t(en, sv))
                };
                (said, true)
            }
            "list" => technical("can see which _ there are", "kan se vilka _ som finns"),
            "check" => technical(
                "gets to know when a rule about _ says no",
                "får veta när en regel om _ säger nej",
            ),
            "check uniqueness of" => {
                technical("gets to know when _ is taken", "får veta när _ är upptaget")
            }
            "calculate" => technical("sees what is calculated by _", "ser det som räknas ut av _"),
            action => {
                let (action, before, after) = if let Some(to) = action.strip_prefix("send to ") {
                    let words = (self.t("can send", "kan skicka"), self.t("to", "till"));
                    // Who gets it first, and then what it is called there.
                    let to = match to.split_once(" (") {
                        Some((field, label)) if label.ends_with(')') => {
                            format!("{} ({field})", bare(&label[..label.len() - 1]))
                        }
                        _ => plain(to),
                    };
                    (to, words.0, words.1)
                } else if let Some(step) = action.strip_prefix(STEP) {
                    let between = self.t("\" to \"", "\" till \"");
                    let step = plain(step).replacen("\" to \"", between, 1);
                    let words = (self.t("can take", "kan ändra"), self.t("from", "från"));
                    (step, words.0, words.1)
                } else if let Some(target) = action.strip_prefix("move to ") {
                    let data = target.split('.').next().unwrap_or(target);
                    let at = format!(
                        "{} {} {}",
                        self.target(target),
                        self.t("in", "i"),
                        self.data(data)
                    );
                    (at, self.t("can store", "kan spara"), self.t("as", "som"))
                } else if let Some(target) = action.strip_prefix("choose for ") {
                    let words = (
                        self.t("can choose among", "kan välja bland"),
                        self.t("for", "till"),
                    );
                    (self.target(target), words.0, words.1)
                } else {
                    return (format!("{}: {here}", plain(action)), false);
                };
                (format!("{before} {here} {after} {action}"), true)
            }
        }
    }

    /// A value that is always the same: `Job.done = true`.
    fn set(&self, fact: &Fact) -> (String, bool) {
        let (field, code) = fact.field.split_once(" = ").unwrap_or((&fact.field, ""));
        let (name, value) = (self.target(field), self.constant(field, code));
        let text = if fact.action == "set" {
            let (set, to) = (self.t("can set", "kan sätta"), self.t("to", "till"));
            format!("{set} {name} {to} {value}")
        } else {
            let data = self.data(field.split('.').next().unwrap_or(field));
            let adds = self.t("adds", "lägger till");
            let (with, to) = (self.t("with", "med"), self.t("set to", "satt till"));
            format!("{adds} {data} {with} {name} {to} {value}")
        };
        (text, true)
    }

    /// "can see" becomes "can no longer see", and "ser" becomes "ser inte längre".
    fn no_longer(&self, text: &str) -> String {
        let (first, rest) = text.split_once(' ').unwrap_or((text, ""));
        match (self.sv, first) {
            (true, _) => format!("{first} inte längre {rest}"),
            (false, "can") => format!("can no longer {rest}"),
            (false, _) => format!("no longer {text}"),
        }
    }

    /// A saved record has no owner to talk about, only rules that it has to follow.
    fn rules(&self, change: &Change) -> (String, bool) {
        let before = change.before.map_or(&[][..], |b| &b.conditions);
        let now = &change.fact.conditions;
        let root = change.fact.field.split('.').next().unwrap_or_default();
        let only = |some: &[String], without: &[String]| {
            let some = some.iter().filter(|c| !without.contains(c));
            let (unique, rest): (Vec<&str>, Vec<&str>) = some
                .map(String::as_str)
                .partition(|c| c.starts_with("unique "));
            let mut said: Vec<_> = unique.iter().map(|c| self.unique(c, root)).collect();
            if !rest.is_empty() {
                said.push(self.conditions(&rest, root, 0));
            }
            said.join(self.t(" and ", " och "))
        };
        let mut said = format!("{} {HERE}", self.t("can save", "kan spara"));
        let (gone, new) = (only(before, now), only(now, before));
        if !gone.is_empty() {
            let without = self.t("without having to see to it that", "utan kravet att");
            said += &format!(" {without} {gone}");
        }
        if !new.is_empty() {
            // One rule in place of another: the two must not read as one.
            let but = if gone.is_empty() {
                ""
            } else {
                self.t(", but", ", men")
            };
            said += &format!("{but} {} {new}", self.t("only when", "bara när"));
        }
        // A new way to save is already told by "can add" or "can change".
        (said, change.before.is_some())
    }

    fn unique(&self, code: &str, data: &str) -> String {
        let names = code.trim_start_matches("unique ");
        let (fields, only) = names.split_once(UNIQUE_WHERE).unwrap_or((names, ""));
        let fields: Vec<_> = fields
            .trim()
            .split(", ")
            .map(|f| self.of(data, f))
            .collect();
        let nobody = self.t("nobody else has the same", "ingen annan har samma");
        let mut said = format!("{nobody} {}", self.list(&fields));
        if !only.is_empty() {
            let when = self.t("among those where", "bland dem där");
            said += &format!(" ({when} {})", self.condition(only, data));
        }
        said
    }

    fn line(&self, change: &Change) -> (Line, bool) {
        let fact = change.fact;
        let (said, matters) = if fact.action == "save" {
            self.rules(change)
        } else {
            self.action(fact)
        };
        let gone = change.kind == "LESS" && change.before.is_none();
        if fact.action == "save" {
            let text = match gone {
                true if change.others.is_empty() => self.no_longer(&said),
                true => format!(
                    "{said}, {}",
                    self.t("in one place less", "på ett ställe färre")
                ),
                false => said,
            };
            let records = String::new();
            return (Line { text, records }, matters);
        }
        // The lists around it are only worth a word when they are what is new.
        let mut compared = change.others.iter().chain(&change.before);
        let around = compared.any(|f| f.inside != fact.inside);
        let of = |facts: &[&Fact]| {
            let all = facts.iter().filter_map(|f| self.records(f, around));
            let all: BTreeSet<_> = all.collect();
            let all: Vec<_> = all.into_iter().collect();
            // Nobody can judge a long row of rules, and what is cut could be the widest of them.
            if all.len() > 4 {
                let many = self.t(
                    "different rules that are too many to tell here and have to be read in the code",
                    "olika regler som är för många att visa här och måste läsas i koden",
                );
                return Some(format!("{} {many}", all.len()));
            }
            (!all.is_empty()).then(|| all.join(self.t(", and ", ", och ")))
        };
        let now = |records: Option<String>| {
            let Some(records) = records else {
                return String::new();
            };
            match records.strip_prefix("only ") {
                Some(some) if some.starts_with("when ") => format!(" Only {some}."),
                Some(some) => format!(" Applies only to {some}."),
                None if records.starts_with("bara när ") => format!(" {}.", upper(&records)),
                None => format!(" {} {records}.", self.t("Applies to", "Gäller")),
            }
        };
        let before = |records: Option<String>| {
            let before = self.t("Before", "Förut");
            records.map_or(String::new(), |r| format!(" {before}: {r}."))
        };
        // As much as this one, or more.
        let covered = change.others.iter().any(|f| fact.within(f));
        let (text, records) = match (change.before, gone) {
            (Some(old), _) => {
                let (new, old_records) = (of(&[fact]), of(&[old]));
                // The words can be the same for two rules, as with "their own". Then the code tells them apart.
                let code = if fact.bulk != old.bulk {
                    if fact.bulk {
                        self.t(
                            " One press does it to all of them.",
                            " Ett tryck gör det med alla.",
                        )
                    } else {
                        self.t(
                            " One press does it to one of them, and before to all.",
                            " Ett tryck gör det med en av dem, och förut med alla.",
                        )
                    }
                    .into()
                } else if new == old_records {
                    let code = |f: &Fact| match f.conditions.as_slice() {
                        [] => self.t("always", "alltid").into(),
                        some => self.code(&some.join(self.t(" and ", " och "))),
                    };
                    let changed = self.t(
                        "But the rule is not the same",
                        "Men regeln är inte densamma",
                    );
                    let was = self.t("Before", "Förut");
                    format!(" {changed}: {}. {was}: {}.", code(fact), code(old))
                } else {
                    String::new()
                };
                (said, now(new) + &before(old_records) + &code)
            }
            (None, true) if change.others.is_empty() => {
                (self.no_longer(&said), before(of(&[fact])))
            }
            (None, true) if covered => {
                let fewer = self.t(
                    "in one place less, but as much as before",
                    "på ett ställe färre, men lika mycket som förut",
                );
                (format!("{said}, {fewer}"), String::new())
            }
            (None, true) => {
                let mut old = change.others.clone();
                old.push(fact);
                (said, now(of(&change.others)) + &before(of(&old)))
            }
            (None, false) if covered => {
                // Next to something else, or after it, it can be more, so it is not said to be the same.
                let more = self.t("in one place more", "på ett ställe till");
                (format!("{said}, {more}"), now(of(&[fact])))
            }
            (None, false) => {
                let all = if fact.bulk {
                    self.t(
                        " One press does it to all of them.",
                        " Ett tryck gör det med alla.",
                    )
                } else {
                    ""
                };
                (said, now(of(&[fact])) + &before(of(&change.others)) + all)
            }
        };
        (Line { text, records }, matters)
    }
}

/// Where the data of an api goes. Skimra does not draw that page, so it is said each time.
fn given(sv: bool, api: &str) -> String {
    let (through, page) = if sv {
        ("genom", "till en egen sida")
    } else {
        ("through", "to a page of your own")
    };
    format!("{through} {} {page}", quoted(api))
}

const KINDS: [(&str, &str); 3] = [("MORE", "MER"), ("CHANGED", "ÄNDRAT"), ("LESS", "MINDRE")];

fn upper(text: &str) -> String {
    let mut chars = text.chars();
    let first = chars.next().map(|c| c.to_uppercase().to_string());
    first.unwrap_or_default() + chars.as_str()
}

/// Everything that changed, with what gives somebody more first.
pub fn compared(old: &Program, new: &Program, changes: &[Change], notes: &[Note]) -> String {
    let sv = swedish(new);
    let words = Words { old, new, sv };
    let rank = |kind: &str| KINDS.iter().position(|(k, _)| *k == kind).unwrap_or(2);
    let title = |rank: usize| if sv { KINDS[rank].1 } else { KINDS[rank].0 };
    // First everybody who got the same change on the same screen.
    type Same<'a> = (usize, &'a str, Line, usize, bool, &'a str);
    let mut people: BTreeMap<Same, (BTreeSet<&str>, Vec<&Fact>)> = BTreeMap::new();
    for change in changes {
        let (line, matters) = words.line(change);
        let fact = change.fact;
        let key = (
            rank(change.kind),
            fact.screen.as_str(),
            line,
            fact.line,
            matters,
            fact.field.as_str(),
        );
        let (who, facts) = people.entry(key).or_default();
        who.insert(fact.who.as_str());
        facts.push(fact);
    }
    // What a plainer line on the same screen tells the same people about, at least as high up.
    let mut told: Vec<(usize, &str, BTreeSet<&str>, &Fact)> = vec![];
    for ((rank, screen, _, _, matters, _), (who, facts)) in &people {
        if *matters {
            told.extend(facts.iter().map(|f| (*rank, *screen, who.clone(), *f)));
        }
    }
    let known = |rank: usize, screen: &str, who: &BTreeSet<&str>, field: &str, facts: &[&Fact]| {
        // These tell something about each of the records, so the plainer line must be about as many. The others
        // are told by the conditions of that line, or by the rule that is saved.
        let every = |f: &Fact| {
            let tells = ["sort by", "filter by", "list", "calculate", "see"];
            tells.contains(&f.action.as_str())
        };
        // Neither how long a text is nor that it can be changed tells what is in it.
        let reads = |t: &Fact| {
            t.how.is_empty() && matches!(t.action.as_str(), "see" | "download" | "download file")
        };
        let enough = |f: &Fact, t: &Fact| {
            !every(f)
                || f.within(t)
                    && (reads(t) || !matches!(f.action.as_str(), "sort by" | "filter by"))
        };
        told.iter().any(|(r, s, w, t)| {
            let rest = t.field.strip_prefix(field);
            *r <= rank
                && *s == screen
                && who.is_subset(w)
                && rest.is_some_and(|rest| rest.is_empty() || rest.starts_with('.'))
                && facts.iter().all(|f| enough(f, t))
        })
    };
    // Changed to another field, which is told as storing that one there.
    let moved = |rank: usize, screen: &str, who: &BTreeSet<&str>, fact: &Fact| {
        // Stored in other records than those it is taken from, which records they are has to be told too.
        let same = !fact.bulk && !fact.how.contains(OUTER) || fact.action == "add";
        matches!(fact.action.as_str(), "change" | "add")
            && same
            && told.iter().any(|(r, s, w, t)| {
                let to = t.action.strip_prefix("move to ");
                *r <= rank && *s == screen && who.is_subset(w) && to == Some(&fact.field)
            })
    };
    type Place<'a> = (usize, &'a str, Vec<&'a str>);
    type Lines<'a> = BTreeMap<Line, Vec<(usize, &'a str)>>;
    let mut places: BTreeMap<Place, Lines> = BTreeMap::new();
    let mut hidden = 0;
    for ((rank, screen, line, number, matters, field), (who, facts)) in people {
        // What only helps to explain is counted, but never the only line about a field.
        let about = counted(field);
        let about = about.as_deref().unwrap_or(field);
        let elsewhere = facts.iter().all(|f| moved(rank, screen, &who, f));
        if !matters && (elsewhere || known(rank, screen, &who, about, &facts)) {
            hidden += 1;
            continue;
        }
        let place = (rank, screen, who.into_iter().collect());
        let lines = places.entry(place).or_default().entry(line).or_default();
        lines.push((number, field));
    }
    let mut out = String::new();
    for ((rank, screen, who), lines) in places {
        let place = if who == [APP] {
            words.t("The app", "Appen").to_string()
        } else {
            let names: Vec<_> = who.iter().map(|w| words.who(w)).collect();
            let names = words.list(&names);
            match screen.strip_prefix(API) {
                Some(api) => format!("{names} {}", given(sv, api)),
                None => format!("{names} {} {}", words.t("on", "på"), words.screen(screen)),
            }
        };
        out += &format!("{} {place}\n", title(rank));
        let mut lines: Vec<_> = lines.into_iter().collect();
        for (_, places) in &mut lines {
            places.sort_unstable();
        }
        lines.sort_by_key(|(_, places)| places[0].0);
        for (line, places) in lines {
            let mut fields: Vec<String> = vec![];
            let mut numbers: Vec<String> = vec![];
            for (number, field) in places {
                let (field, number) = (words.target(field), number.to_string());
                if !fields.contains(&field) {
                    fields.push(field);
                }
                if !numbers.contains(&number) {
                    numbers.push(number);
                }
            }
            out += &format!(
                "  {}.{} ({} {})\n",
                upper(&line.text.replace(HERE, &words.list(&fields))),
                line.records,
                if numbers.len() > 1 {
                    words.t("lines", "rad")
                } else {
                    words.t("line", "rad")
                },
                numbers.join(", ")
            );
        }
    }
    for note in notes {
        out += &format!("{} {}\n", title(rank(note.kind)), note.text);
    }
    if hidden > 0 {
        out += &if sv {
            format!("Dessutom {hidden} mer tekniskt om samma uppgifter. Allt visas med --json.\n")
        } else {
            format!(
                "Also {hidden} more technical about the same things. --json shows everything.\n"
            )
        };
    }
    out
}
