//! Which values a Choice may go between: `steps { "New" to "Accepted", "Rejected" }`.
//!
//! The conditions around a button tell which values the field can have there. Every one of them must lead to
//! the value that the button writes, so a button that would be refused is never shown. The server tests each
//! step again, and writes the history by itself.
use super::*;

/// What a condition says about the values of fields.
enum Known {
    Is(owners::Term, String),
    Not(Box<Known>),
    And(Box<Known>, Box<Known>),
    Or(Box<Known>, Box<Known>),
    Always(bool),
    /// Something that is not followed, which can be true or false.
    Unsure,
}

impl Known {
    /// Whether it holds when the field has this value, or nothing when that is not known.
    fn holds(&self, field: &owners::Term, value: &str) -> Option<bool> {
        match self {
            Known::Is(term, text) => (term == field).then(|| text == value),
            Known::Not(inner) => inner.holds(field, value).map(|holds| !holds),
            Known::And(left, right) => {
                match (left.holds(field, value), right.holds(field, value)) {
                    (Some(false), _) | (_, Some(false)) => Some(false),
                    (Some(true), Some(true)) => Some(true),
                    _ => None,
                }
            }
            Known::Or(left, right) => match (left.holds(field, value), right.holds(field, value)) {
                (Some(true), _) | (_, Some(true)) => Some(true),
                (Some(false), Some(false)) => Some(false),
                _ => None,
            },
            Known::Always(answer) => Some(*answer),
            Known::Unsure => None,
        }
    }
}

/// A field that the button has already changed.
#[derive(Clone, PartialEq)]
struct Taken {
    field: owners::Term,
    /// What it can be now, and everything that it could ever be.
    values: BTreeSet<String>,
    choices: Vec<String>,
    /// How many conditions there were then. Those say nothing about it any more.
    at: usize,
    /// A number of its own for each time, since it can become what it already was.
    turn: usize,
}

struct Stepped {
    data: String,
    field: String,
    from: BTreeSet<String>,
    to: String,
}

#[derive(Default)]
pub(super) struct Steps {
    known: Vec<Known>,
    taken: Vec<Taken>,
    turns: usize,
    /// Every step the button has taken. The same record can be there twice.
    stepped: Vec<Stepped>,
    /// Steps that some button takes: data, field, from and to.
    used: HashSet<(String, String, String, String)>,
}

/// The values that a step can lead to from this one.
fn next<'a>(field: &'a Field, from: &str) -> Vec<&'a str> {
    let steps = field.steps.iter().flat_map(|s| &s.all);
    let from = steps.filter(|((value, _), _)| value == from);
    from.flat_map(|(_, to)| to.iter().map(|(value, _)| value.as_str()))
        .collect()
}

impl<'a> Checker<'a> {
    /// The steps as they are declared.
    pub(super) fn steps_of(&mut self, field: &Field) -> Vec<(String, Vec<String>)> {
        let Some(steps) = &field.steps else {
            return vec![];
        };
        let name = &field.name.text;
        if field.ty.base == Base::Choices {
            self.error(
                "E203",
                steps.span,
                format!("{name} is Choices and cannot have steps."),
                "Use Choice(...) for a single value that moves in steps, or remove steps.",
            );
            return vec![];
        }
        if field.choices.is_empty() {
            self.error(
                "E130",
                steps.span,
                format!("{name} has no choices to step between."),
                "Write Choice(\"New\", \"Done\") as its type, or remove steps.",
            );
            return vec![];
        }
        if !matches!(
            field.default.as_ref().map(|d| &d.kind),
            Some(ExprKind::Text(_))
        ) {
            self.error(
                "E131",
                steps.span,
                format!("{name} does not say where it starts."),
                format!(
                    "Write the first value before steps, for example = \"{}\".",
                    field.choices[0]
                ),
            );
        }
        let mut from_seen = HashSet::new();
        let mut named = HashSet::new();
        for ((from, span), to) in &steps.all {
            let mut to_seen = HashSet::from([from]);
            if !from_seen.insert(from) {
                self.error(
                    "E130",
                    *span,
                    format!("The steps from \"{from}\" are there twice."),
                    "Write them on one line, with a comma between.",
                );
            }
            for (value, span) in [(from, span)]
                .into_iter()
                .chain(to.iter().map(|(v, s)| (v, s)))
            {
                named.insert(value);
                if !field.choices.contains(value) {
                    self.error(
                        "E130",
                        *span,
                        format!("{name} can never be \"{value}\"."),
                        format!("The choices are: {}.", field.choices.join(", ")),
                    );
                }
            }
            for (value, span) in to {
                if !to_seen.insert(value) {
                    self.error(
                        "E130",
                        *span,
                        format!("\"{from}\" to \"{value}\" is not a step of its own."),
                        "Name each value that it can become once, and never the value itself.",
                    );
                }
            }
        }
        if let Some(alone) = field.choices.iter().find(|c| !named.contains(c)) {
            self.error(
                "E134",
                steps.span,
                format!("No step leads to or from \"{alone}\"."),
                "Add a step, or remove the choice.",
            );
        }
        let text = |values: &[Value]| values.iter().map(|(v, _)| v.clone()).collect();
        let all = steps.all.iter();
        all.map(|((from, _), to)| (from.clone(), text(to)))
            .collect()
    }

    /// `Fault.status.person` in a purpose: who took the steps.
    pub(super) fn takes_steps(&self, data: &Name, field: &Name) -> bool {
        let mut all = self.tree.data.iter().filter(|d| d.name.text == data.text);
        let fields = all.next().map_or(&[][..], |d| &d.fields);
        let name = field.text.strip_suffix(".person");
        fields
            .iter()
            .any(|f| f.steps.is_some() && Some(f.name.text.as_str()) == name)
    }

    fn knows(&self, cond: &Expr) -> Known {
        let both =
            |left: &Expr, right: &Expr| (Box::new(self.knows(left)), Box::new(self.knows(right)));
        match &cond.kind {
            ExprKind::Bool(answer) => Known::Always(*answer),
            ExprKind::Not(inner) => Known::Not(Box::new(self.knows(inner))),
            ExprKind::Bin(Op::And, left, right) => {
                let (left, right) = both(left, right);
                Known::And(left, right)
            }
            ExprKind::Bin(Op::Or, left, right) => {
                let (left, right) = both(left, right);
                Known::Or(left, right)
            }
            ExprKind::Bin(op @ (Op::Eq | Op::Ne), left, right) => {
                let (field, text) = match (&left.kind, &right.kind) {
                    (_, ExprKind::Text(text)) => (left, text),
                    (ExprKind::Text(text), _) => (right, text),
                    _ => return Known::Unsure,
                };
                let Some(term) = self.term(field) else {
                    return Known::Unsure;
                };
                // A name for the value from before the change says nothing about what it is now, and the other
                // way around.
                let named = matches!(&field.kind, ExprKind::Name(n) if self.vars.iter().any(|v| v.name == *n));
                if named && self.steps.taken.iter().any(|t| t.field == term) {
                    return Known::Unsure;
                }
                let is = Known::Is(term, text.clone());
                if *op == Op::Eq {
                    is
                } else {
                    Known::Not(Box::new(is))
                }
            }
            _ => Known::Unsure,
        }
    }

    /// Remembers that a condition holds, or does not, until `unsuppose` is called with the answer.
    pub(super) fn suppose(&mut self, cond: Option<&Expr>, holds: bool) -> usize {
        let before = self.steps.known.len();
        if let Some(cond) = cond {
            let known = self.knows(cond);
            self.steps.known.push(if holds {
                known
            } else {
                Known::Not(Box::new(known))
            });
        }
        before
    }

    pub(super) fn unsuppose(&mut self, before: usize) {
        self.steps.known.truncate(before);
        for taken in &mut self.steps.taken {
            taken.at = taken.at.min(before);
        }
    }

    /// A new button. Nothing has been changed yet.
    pub(super) fn untaken(&mut self) {
        self.steps.taken.clear();
        self.steps.stepped.clear();
    }

    /// How much has been stepped so far, for `aside`.
    pub(super) fn stepped(&self) -> usize {
        self.steps.stepped.len()
    }

    /// A change to many records is done, and the record outside it can have been one of them.
    pub(super) fn aside(&mut self, from: usize) {
        let (Some(data), Some((record, _))) = (self.item, self.here()) else {
            return;
        };
        for field in data.fields.iter().filter(|f| f.steps.is_some()) {
            let term = (record, vec![field.name.text.clone()]);
            let before = self.possible(&term, &field.choices);
            let mut values = before.clone();
            let all = self.steps.stepped[from..].iter();
            let same: Vec<_> = all
                .filter(|s| s.data == data.name.text && s.field == field.name.text)
                .collect();
            // Only a step from what it can be takes it further, and that can lead to one more.
            while let Some(step) = same
                .iter()
                .find(|s| !values.contains(&s.to) && !values.is_disjoint(&s.from))
            {
                values.insert(step.to.clone());
            }
            if values != before {
                self.becomes(term, &field.choices, values);
            }
        }
    }

    /// Reads one way through the button and then the other. Afterwards either of them can have happened.
    pub(super) fn either<A, B>(
        &mut self,
        cond: &Expr,
        one: impl FnOnce(&mut Self) -> A,
        other: impl FnOnce(&mut Self) -> B,
    ) -> (A, B) {
        let start = self.steps.taken.clone();
        let first = one(self);
        let left = std::mem::replace(&mut self.steps.taken, start.clone());
        let second = other(self);
        let right = std::mem::replace(&mut self.steps.taken, start.clone());
        let mut changed: Vec<Taken> = vec![];
        for taken in left.iter().chain(&right) {
            if !start.contains(taken) && changed.iter().all(|t| t.field != taken.field) {
                changed.push(taken.clone());
            }
        }
        for taken in changed {
            let mut values = BTreeSet::new();
            for (way, holds) in [(&left, true), (&right, false)] {
                let there = way.iter().find(|t| t.field == taken.field);
                if let Some(there) = there.filter(|t| !start.contains(t)) {
                    values.extend(there.values.iter().cloned());
                } else {
                    // It is what it was, where the condition holds or does not.
                    let known = self.steps.known.len();
                    self.suppose(Some(cond), holds);
                    values.extend(self.possible(&taken.field, &taken.choices));
                    self.steps.known.truncate(known);
                }
            }
            self.becomes(taken.field, &taken.choices, values);
        }
        (first, second)
    }

    /// What the field of this record can be here.
    fn possible(&self, term: &owners::Term, choices: &[String]) -> BTreeSet<String> {
        let taken = self.steps.taken.iter().find(|t| t.field == *term);
        let (values, from) = taken.map_or_else(
            || (choices.iter().cloned().collect(), 0),
            |t| (t.values.clone(), t.at.min(self.steps.known.len())),
        );
        let known = &self.steps.known[from..];
        let can = |v: &String| known.iter().all(|k| k.holds(term, v) != Some(false));
        values.into_iter().filter(can).collect()
    }

    fn becomes(&mut self, field: owners::Term, choices: &[String], values: BTreeSet<String>) {
        let at = self.steps.known.len();
        self.steps.turns += 1;
        let turn = self.steps.turns;
        self.steps.taken.retain(|t| t.field != field);
        self.steps.taken.push(Taken {
            field,
            values,
            choices: choices.to_vec(),
            at,
            turn,
        });
    }

    fn uses_step(&mut self, data: &Data, field: &Field, from: &str, to: &str) {
        let names = [&data.name.text, &field.name.text].map(|n| n.to_string());
        let [data, field] = names;
        self.steps
            .used
            .insert((data, field, from.to_string(), to.to_string()));
    }

    /// A button writes a value. Returns where the step can start.
    pub(super) fn step(&mut self, data: &Data, field: &Field, value: &Expr) -> Vec<String> {
        if field.steps.is_none() {
            return vec![];
        }
        let name = &field.name.text;
        let ExprKind::Text(to) = &value.kind else {
            self.error(
                "E133",
                value.span,
                format!("It does not show which step {name} takes."),
                format!("Write the value directly, or let the person choose with asks {name}."),
            );
            return vec![];
        };
        let Some((record, _)) = self.here() else {
            return vec![];
        };
        let term = (record, vec![name.clone()]);
        let from = self.possible(&term, &field.choices);
        let leads = |from: &String| from == to || next(field, from).contains(&to.as_str());
        if let Some(wrong) = from
            .iter()
            .find(|f| !leads(f))
            .filter(|_| field.choices.contains(to))
        {
            let ways: Vec<_> = field
                .choices
                .iter()
                .filter(|from| next(field, from).contains(&to.as_str()))
                .map(|from| format!("{name} == \"{from}\""))
                .collect();
            let hint = if ways.is_empty() {
                format!("No step leads to \"{to}\". Ask whether one should.")
            } else {
                format!(
                    "Put the button inside if {} {{ ... }}. Ask before you add a step.",
                    ways.join(" or ")
                )
            };
            self.error(
                "E132",
                value.span,
                format!(
                    "{name} can be \"{wrong}\" here, and no step leads from there to \"{to}\"."
                ),
                hint,
            );
        }
        for from in from.iter().filter(|from| *from != to) {
            self.uses_step(data, field, from, to);
        }
        self.steps.stepped.push(Stepped {
            data: data.name.text.clone(),
            field: name.clone(),
            from: from.clone(),
            to: to.clone(),
        });
        self.becomes(term, &field.choices, BTreeSet::from([to.clone()]));
        from.into_iter().filter(|from| from != to).collect()
    }

    /// The person chooses the step. The page only offers those that there are.
    pub(super) fn step_asked(&mut self, data: &Data, field: &Field, span: Span) {
        let Some((record, _)) = self.here().filter(|_| field.steps.is_some()) else {
            return;
        };
        self.may_stop(field.ty.personal);
        let term = (record, vec![field.name.text.clone()]);
        let from = self.possible(&term, &field.choices);
        let mut after = from.clone();
        for from in &from {
            for to in next(field, from) {
                self.uses_step(data, field, from, to);
                after.insert(to.to_string());
                self.steps.stepped.push(Stepped {
                    data: data.name.text.clone(),
                    field: field.name.text.clone(),
                    from: BTreeSet::from([from.clone()]),
                    to: to.to_string(),
                });
            }
        }
        if from.iter().all(|f| next(field, f).is_empty()) {
            let from: Vec<_> = from.iter().map(|f| format!("\"{f}\"")).collect();
            self.error(
                "E132",
                span,
                format!(
                    "{} can only be {} here, and no step leads from there.",
                    field.name.text,
                    from.join(" or ")
                ),
                "Remove the button, or show it for a value that can change.",
            );
        }
        self.becomes(term, &field.choices, after);
    }

    /// Every record starts at the first value, or `add` would be a way past the steps.
    pub(super) fn starts(&mut self, field: &Field, value: &Expr) {
        let start = field.default.as_ref().map(|d| &d.kind);
        let (Some(_), Some(ExprKind::Text(start))) = (&field.steps, start) else {
            return;
        };
        if !matches!(&value.kind, ExprKind::Text(text) if text == start) {
            self.error(
                "E133",
                value.span,
                format!("{} always starts as \"{start}\".", field.name.text),
                "Remove the line. The first value is filled in by itself.",
            );
        }
    }

    pub(super) fn history(&mut self, name: &Name, person: bool, span: Span) -> Option<ir::Node> {
        let found = self
            .item
            .and_then(|d| Some((d, d.fields.iter().find(|f| f.name.text == name.text)?)));
        let Some((data, field)) = found.filter(|(_, f)| f.steps.is_some()) else {
            self.error(
                "E136",
                name.span,
                format!("There is no history of {} here.", name.text),
                "Use history in a list, with a field that has steps.",
            );
            return None;
        };
        self.read(data, field, name.span);
        // The field can be public. What has happened to somebody's record is still for those who may see it.
        let what = format!("the history of {}", name.text);
        self.closed(&data.name.text, &what, self.here(), span);
        if person {
            if self.tree.roles.is_empty() {
                self.error(
                    "E137",
                    span,
                    "Nobody logs in here, so nobody knows who took a step.",
                    "Remove with person, or add roles at the top of the file.",
                );
                return None;
            }
            self.touch(&data.name.text, &format!("{}.person", name.text), span);
        }
        Some(ir::Node::History(
            data.name.text.clone(),
            name.text.clone(),
            person,
        ))
    }

    /// Steps that are allowed but that no button takes.
    pub(super) fn unused_steps(&mut self) {
        let tree = self.tree;
        for data in &tree.data {
            for field in &data.fields {
                for ((from, _), to) in field.steps.iter().flat_map(|s| &s.all) {
                    for (to, span) in to {
                        let texts = [&data.name.text, &field.name.text, from, to];
                        let [d, f, a, b] = texts.map(|t| t.to_string());
                        if !self.steps.used.contains(&(d, f, a, b)) {
                            self.error(
                                "E135",
                                *span,
                                format!("No button takes {} from \"{from}\" to \"{to}\".", field.name.text),
                                "Remove the step, or add a button. The app should not allow more than it needs.",
                            );
                        }
                    }
                }
            }
        }
    }
}
