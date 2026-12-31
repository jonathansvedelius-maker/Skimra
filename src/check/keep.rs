//! `keep 30 days` and `keep 365 days after ended`: how long a record is stored. runtime/keep.mjs removes it
//! when the time is over, with no button and nobody there. That a record is gone tells what decided it, so
//! the same stops apply as when a button removes records that a condition chooses.
use super::*;

/// Ten years, as for a space.
const MAX_DAYS: i64 = 3650;

/// Protected data has to say how long it is kept, and so does a history with who took each step. This is asked when the rest is right, because the answer
/// depends on which fields are protected in the end. The data of a space goes with the space.
pub fn unsaid(tree: &Tree) -> Vec<Diag> {
    if tree.space.is_some() {
        return vec![];
    }
    let silent = |d: &&Data| d.keep.is_none() && d.stays.is_none();
    let open = tree.data.iter().filter(silent);
    open.filter_map(|data| {
        let mut fields = data.fields.iter().filter(|f| !f.made);
        let protected = fields.clone().find(|f| f.ty.personal);
        // Without roles nobody has an account, so the history has no names.
        let named = |f: &&Field| !tree.roles.is_empty() && f.steps.is_some();
        let what = match protected {
            Some(field) => field.name.text.clone(),
            None => format!("{}.person", fields.find(named)?.name.text),
        };
        let name = &data.name.text;
        Some(Diag::new(
            "P050",
            data.name.span,
            format!(
                "Nothing says how long {name} is kept, and {what} is protected."
            ),
            "Ask how long it is needed. Add keep 90 days, or keep 90 days after a Date in it, and it goes by itself. What is already over goes at the next start. Only if somebody has to decide each time: keep until removed \"why\".",
        ))
    })
    .collect()
}

impl<'a> Checker<'a> {
    pub(super) fn stays(&mut self, data: &'a Data) -> Option<String> {
        let stays = data.stays.as_ref()?;
        let name = &data.name.text;
        if self.tree.space.is_some() {
            self.error(
                "E213",
                stays.span,
                format!("{name} goes with the space, so it is not kept until somebody removes it."),
                "Remove this keep. The days after space say how long.",
            );
        }
        let letters = stays.why.chars().filter(|c| c.is_alphabetic()).count();
        if stays.why.trim().chars().count() < 10 || letters < 5 {
            self.error(
                "E024",
                stays.span,
                format!("Nothing says why {name} is kept until somebody removes it."),
                "Say why no time can be set, in at least ten characters, or write keep and a number of days.",
            );
        }
        Some(stays.why.clone())
    }

    /// Runs when every screen has been checked, like `removed_in_time`.
    pub(super) fn removed_by_hand(&mut self) {
        let tree = self.tree;
        let free = self.free();
        for data in &tree.data {
            let Some(stays) = &data.stays else {
                continue;
            };
            let name = &data.name.text;
            if tree.space.is_some() {
                continue;
            }
            // A receipt is not enough: the code can be lost, and what a role adds has none.
            let button = self.removable.contains(name);
            let handled = self.handled.contains(name);
            if handled && button && free.contains(name.as_str()) {
                continue;
            }
            let (message, hint) = if button && free.contains(name.as_str()) {
                (
                    format!(
                        "Only the person that a {name} belongs to can remove it, and it stays for ever when their account is gone."
                    ),
                    "Write keep and a number of days, or let a role remove it whoever it belongs to.".into(),
                )
            } else if button {
                let holder = &self.holder(&free, data).name.text;
                (
                    format!(
                        "A {name} can never be removed while a {holder} points to it, and nothing removes a {holder}."
                    ),
                    format!("Give {holder} its own keep or a button that removes it."),
                )
            } else {
                (
                    if self.blocked.contains(name) {
                        format!("Nothing ever removes a {name}: the conditions around remove can never all be true.")
                    } else if data.receipt.as_ref().is_some_and(|r| r.cancel) {
                        format!("Only whoever still has the receipt can remove a {name}.")
                    } else {
                        format!("Nothing ever removes a {name}.")
                    },
                    "Add a button with remove, or write keep and a number of days so that it goes by itself.".into(),
                )
            };
            self.error("E212", stays.span, message, hint);
        }
    }

    pub(super) fn keep(&mut self, data: &'a Data) -> Option<ir::Keep> {
        let keep = data.keep.as_ref()?;
        let name = &data.name.text;
        if !(1..=MAX_DAYS).contains(&keep.days) {
            self.error(
                "E210",
                keep.days_span,
                format!("Keep it from 1 to {MAX_DAYS} days."),
                "Say how long it is needed.",
            );
        }
        let space = self.tree.space.as_ref();
        if space.is_some_and(|s| s.data.text == *name) {
            self.error(
                "E213",
                keep.span,
                format!("The space already says how long {name} is kept."),
                "Change the days after space, or remove this keep.",
            );
        }
        if let Some(after) = &keep.after {
            match data.fields.iter().find(|f| f.name.text == after.text) {
                None => self.error(
                    "E053",
                    after.span,
                    format!("{name} has no field called {}.", after.text),
                    fields_hint(data),
                ),
                Some(field) if field.ty.base != Base::Date || field.made => self.error(
                    "E211",
                    after.span,
                    format!("{} is not a Date, so nothing can be counted from it.", after.text),
                    "Name a Date field, or write keep without after to count from when it was made.",
                ),
                Some(_) => {}
            }
        }
        Some(ir::Keep {
            line: keep.span.line,
            days: keep.days,
            after: keep.after.as_ref().map(|a| a.text.clone()),
        })
    }

    /// Runs when every screen has been checked, so that all that sets or removes something is known.
    pub(super) fn removed_in_time(&mut self) {
        let tree = self.tree;
        let free = self.free();
        for data in &tree.data {
            let Some(keep) = &data.keep else {
                continue;
            };
            let name = &data.name.text;
            let mut sources = BTreeSet::new();
            // Open to those who see the record, but not to whoever only has its receipt.
            let mut hidden = BTreeSet::new();
            // What decides it, and is kept from some of those who see that the record is there.
            let mut beyond = None;
            let after = keep.after.as_ref();
            let found = after.and_then(|a| data.fields.iter().find(|f| f.name.text == a.text));
            if let Some(field) = found {
                let id = (name.clone(), field.name.text.clone());
                // Whether it is ever set. A form asks for a field without a default, and `add` sets it too.
                if field.default.as_ref().is_some_and(none) && !self.filled.contains(&id) {
                    self.error(
                        "E212",
                        keep.span,
                        format!(
                            "Nothing ever sets {}, so no {name} is removed.",
                            field.name.text
                        ),
                        "Let a form or a button set it, or count from when the record was made.",
                    );
                }
                // Left empty in the form, it stays empty when nothing sets it later.
                let empty = field.optional && field.default.is_none();
                if empty && !self.reassigned.contains(&id) && !self.removable.contains(name) {
                    self.error(
                        "E212",
                        keep.span,
                        format!(
                            "A {name} where {} is left empty is never removed, because nothing sets it later.",
                            field.name.text
                        ),
                        "Let a button set it or remove the record, make the date required, or count from when the record was made.",
                    );
                }
                self.read.insert(id.clone());
                if self.kept(&id) {
                    hidden.insert(id.clone());
                }
                if self.seen_beyond(data, &id, None) {
                    beyond = Some(id.clone());
                }
                if field.ty.personal {
                    sources.insert(id);
                }
            }
            // A record that others point to waits, so whether it is still there tells about the links.
            for other in &tree.data {
                let links = other.fields.iter();
                for field in links.filter(|f| f.ty.base == Base::Record(name.clone())) {
                    let id = (other.name.text.clone(), field.name.text.clone());
                    if self.kept(&id) {
                        hidden.insert(id.clone());
                    }
                    if self.seen_beyond(data, &id, Some(&field.name.text)) {
                        beyond.get_or_insert(id.clone());
                    }
                    if field.ty.personal {
                        sources.insert(id.clone());
                    }
                    let gone = self.thinned.get(&other.name.text);
                    sources.extend(gone.into_iter().flatten().cloned());
                    if self.holds_on(&free, other, field) {
                        let holder = self.holder(&free, other);
                        let why = if holder.name.text != other.name.text {
                            format!(
                                "a {} waits for a {}, which nothing removes",
                                other.name.text, holder.name.text
                            )
                        } else {
                            format!(
                                "nothing removes a {} or changes {}",
                                other.name.text, field.name.text
                            )
                        };
                        self.error(
                            "E212",
                            keep.span,
                            format!(
                                "A {name} that {}.{} points to is never removed, because {why}.",
                                other.name.text, field.name.text
                            ),
                            format!(
                                "Give {} its own keep or a button that removes it, or remove this keep.",
                                holder.name.text
                            ),
                        );
                    }
                }
            }
            // Records belong to people, but they all stand in the same line.
            let lined = data.places.is_some() && data.seen.is_some();
            if let Some((from, field)) = hidden.first().filter(|_| lined) {
                self.error(
                    "P007",
                    keep.span,
                    format!(
                        "Whoever waits behind a {name} moves up when it is removed, which reveals {from}.{field}."
                    ),
                    "Count from a field that is public, or from when the record was made.",
                );
            }
            // A protected one is stopped with the other removals.
            let mut unfilled = hidden.iter().filter(|(d, f)| !self.on_receipt(d, f));
            let told = unfilled
                .next()
                .filter(|_| data.receipt.is_some() && sources.is_empty());
            if let Some((from, field)) = told {
                self.error(
                    "P032",
                    keep.span,
                    format!(
                        "{from}.{field} decides which {name} are removed, and whoever has a receipt notices when theirs is."
                    ),
                    "Count from a field that they filled in or that is public, or from when the record was made.",
                );
            }
            // The same as when a button removes it.
            if let Some((from, field)) = beyond.filter(|_| told.is_none() && !lined) {
                self.error(
                    "P018",
                    keep.span,
                    format!(
                        "{from}.{field} decides when a {name} is removed, which others than those who may see it can notice."
                    ),
                    "Let something public decide, or count from when the record was made.",
                );
            }
            if !sources.is_empty() {
                self.removals.push(Removal {
                    data: name.clone(),
                    sources,
                    span: keep.span,
                    what: "removed",
                });
            }
        }
    }

    /// Whether something removes these records.
    fn goes_away(&self, data: &Data) -> bool {
        data.keep.is_some()
            || data.receipt.as_ref().is_some_and(|r| r.cancel)
            || self.removable.contains(&data.name.text)
    }

    /// Whether what the link points to can never go because of it.
    fn holds_on(&self, free: &HashSet<&str>, data: &Data, field: &Field) -> bool {
        let id = (data.name.text.clone(), field.name.text.clone());
        let set = !field.default.as_ref().is_some_and(none) || self.filled.contains(&id);
        set && !self.reassigned.contains(&id) && !free.contains(data.name.text.as_str())
    }

    /// Data whose records can go: something removes them, and nothing that never goes points to them.
    fn free(&self) -> HashSet<&'a str> {
        let tree = self.tree;
        let all = tree.data.iter().filter(|d| self.goes_away(d));
        let mut free: HashSet<_> = all.map(|d| d.name.text.as_str()).collect();
        loop {
            let held = free.iter().copied().find(|name| {
                let links = tree
                    .data
                    .iter()
                    .flat_map(|d| d.fields.iter().map(move |f| (d, f)));
                let mut links = links.filter(|(_, f)| f.ty.base == Base::Record(name.to_string()));
                links.any(|(d, f)| self.holds_on(&free, d, f))
            });
            let Some(held) = held else { return free };
            free.remove(held);
        }
    }

    /// What nothing removes, at the end of the links that keep this data.
    fn holder(&self, free: &HashSet<&str>, data: &'a Data) -> &'a Data {
        let mut found = vec![data];
        let mut next = 0;
        while let Some(&at) = found.get(next) {
            if !self.goes_away(at) {
                return at;
            }
            for other in &self.tree.data {
                let here = |f: &&Field| f.ty.base == Base::Record(at.name.text.clone());
                let holds = |f: &Field| self.holds_on(free, other, f);
                let known = found.iter().any(|d| d.name.text == other.name.text);
                if !known && other.fields.iter().filter(here).any(holds) {
                    found.push(other);
                }
            }
            next += 1;
        }
        data
    }

    /// Whether somebody who may not see the field sees that a record of the data is there. `link` is the field
    /// that leads to the record, when what decides is in another one.
    fn seen_beyond(&self, data: &Data, source: &FieldId, link: Option<&String>) -> bool {
        if !self.kept_from_some(source) {
            return false;
        }
        let knows = &self.owners.seen[&source.0];
        let open = data.fields.iter().any(|f| f.mark == Mark::Public);
        let seen = self.owners.seen.get(&data.name.text);
        match seen.filter(|_| !open) {
            None => {
                let anyone = self.tree.screens.iter().any(|s| s.anyone.is_some());
                let mut roles = self.tree.roles.iter();
                anyone || roles.any(|r| !knows.roles.contains(&r.text))
            }
            Some(seen) => {
                let known = |path: &Vec<String>| {
                    let path: Vec<_> = link.into_iter().chain(path).cloned().collect();
                    knows.people.contains(&path)
                };
                seen.roles.iter().any(|r| !knows.roles.contains(r))
                    || !seen.people.iter().all(known)
            }
        }
    }
}
