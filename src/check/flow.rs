//! Where protected values go, and which purpose answers for them.
use super::*;

/// Stands for who is logged in, which is protected but is no field.
pub(super) fn me() -> FieldId {
    (String::new(), "me".into())
}

impl<'a> Checker<'a> {
    /// The purpose of the current screen, as an index into the declared purposes.
    pub(super) fn purpose(&self) -> Option<usize> {
        let name = self.tree.screens.get(self.screen)?.purpose.as_ref()?;
        self.tree
            .purposes
            .iter()
            .position(|p| p.name.text == name.text)
    }

    /// Records that a protected field is used, and stops it without a matching purpose.
    pub(super) fn touch(&mut self, data: &str, field: &str, span: Span) {
        if self.place == Place::Rule {
            return;
        }
        if let Place::Func(index) = self.place {
            // Functions have no purpose of their own. The calling screen decides.
            self.touched[index].insert((data.to_string(), field.to_string()));
            return;
        }
        let screen = self.tree.screens[self.screen].name.text.clone();
        // Anyone can send protected values in, and never gets any back.
        if self.tree.screens[self.screen].anyone.is_some() && !self.collecting {
            let why = &self.why;
            let message =
                format!("{field} is protected, so a screen for anyone cannot read it.{why}");
            if !self.diags.iter().any(|d| d.message == message) {
                let hint = "Show something open, or move it to a screen for a role.";
                self.error("P006", span, message, hint);
            }
            return;
        }
        let purpose = self.purpose();
        let covered = purpose.is_some_and(|i| {
            self.tree.purposes[i]
                .uses
                .iter()
                .any(|(d, f)| d.text == data && f.text == field)
        });
        if let Some(index) = purpose.filter(|_| covered) {
            self.contract.purposes[index]
                .uses
                .insert(format!("{data}.{field}"));
            self.contract.purposes[index].screens.insert(screen);
            return;
        }
        let hint = match purpose {
            Some(index) => format!(
                "Add {data}.{field} to uses in {}, if the reason covers it.",
                self.tree.purposes[index].name.text
            ),
            None => format!(
                "Declare purpose X {{ reason \"...\" uses {data}.{field} }} and write screen {screen} for X."
            ),
        };
        let why = &self.why;
        let message =
            format!("{field} is protected, and the purpose of {screen} does not include it.{why}");
        // One report per field and screen is enough.
        if !self.diags.iter().any(|d| d.message == message) {
            self.error("P006", span, message, hint);
        }
    }

    pub(super) fn may_log(&self) -> bool {
        !matches!(self.place, Place::Func(_))
            && self
                .purpose()
                .is_some_and(|i| self.tree.purposes[i].to.iter().any(|t| t.text == "log"))
    }

    pub(super) fn is_protected(&self, id: &FieldId) -> bool {
        let data = self.tree.data.iter().find(|d| d.name.text == id.0);
        data.and_then(|d| d.fields.iter().find(|f| f.name.text == id.1))
            .is_some_and(|f| f.ty.personal)
    }

    /// The answer from a rule reveals what the rule reads.
    pub(super) fn touch_all(&mut self, fields: BTreeSet<FieldId>, span: Span) {
        for id in fields {
            if self.is_protected(&id) {
                self.stopped |= self.place == Place::Action;
                self.touch(&id.0, &id.1, span);
            }
        }
    }

    pub(super) fn touch_rules(&mut self, data: &str, field: &str, span: Span) {
        let hit = |r: &&Reads| r.data == data && r.fields.iter().any(|f| f == field);
        for rule in self.rules.iter().filter(hit).cloned().collect::<Vec<_>>() {
            // A rule that looks at other records depends on which ones are left.
            let left = |d: &String| self.thinned.contains_key(d);
            let thinned = left(&rule.data) || rule.watched.iter().any(left);
            self.may_stop(thinned || rule.secret);
            self.why = format!(" The rule on line {} reads it.", rule.line);
            self.touch_all(rule.reads, span);
            let screen = self.screen;
            self.watched
                .extend(rule.watched.into_iter().map(|d| (screen, d)));
            self.why.clear();
        }
    }

    pub(super) fn raise(&mut self, personal: bool, span: Span) {
        if personal && !self.raised {
            self.raised_line = span.line;
        }
        self.raised |= personal;
    }

    pub(super) fn indirect(&mut self, span: Span, what: &str) {
        self.error(
            "P003",
            span,
            format!("A protected value on line {} decides whether the code {what}, which reveals something about it.", self.raised_line),
            if what.ends_with("logs") {
                "Move the line out of that if or where. If the log really needs it, a person can write \"to log\" in the purpose."
            } else {
                "Move the line out of that if or where, or make what it changes personal and add it to the purpose."
            },
        );
    }

    /// Something is computed that can fail. When it depends on something protected, so does the whole button.
    pub(super) fn may_stop(&mut self, personal: bool) {
        let can = personal || self.raised;
        self.unsure |= self.place == Place::Action && !self.owners.heard.is_empty();
        match self.place {
            _ if !can => {}
            Place::Action => self.stopped = true,
            Place::Render | Place::Rule => self.shaky = true,
            Place::Func(index) => drop(self.func_stops.insert(index)),
        }
    }

    /// Nothing is sent or logged by a button that fails. So when something protected can make it fail, also after
    /// the line that sends, that it was sent tells about it.
    pub(super) fn tells(&mut self) {
        let told = std::mem::take(&mut self.told);
        let stopped = std::mem::take(&mut self.stopped);
        let unsure = std::mem::take(&mut self.unsure);
        for (span, what) in told {
            match what {
                Told::Send(name) if stopped || unsure => self.sends(&name, span),
                // What only `seen by` keeps from others may be told in the log, which is for the operator.
                Told::Log(_) if !stopped => {}
                Told::Send(_) => {}
                Told::Log(_) if self.may_log() => self.logged(span),
                Told::Log(what) => self.error(
                    "P003",
                    span,
                    format!("A protected value can stop this button, and then it does not reach where it {what}, which reveals something about it."),
                    "Move the line to a button that does not use it. If the log really needs it, a person can write \"to log\" in the purpose.",
                ),
            }
        }
    }

    pub(super) fn logged(&mut self, span: Span) {
        if let Some(index) = self.purpose() {
            self.contract.purposes[index].logs.insert(span.line);
        }
    }

    pub(super) fn logs(&self, name: &Name) -> bool {
        self.tree
            .funcs
            .iter()
            .any(|f| f.name.text == name.text && f.logs)
    }

    /// Remembers which protected fields a later write can come from.
    pub(super) fn note(&mut self, fields: impl IntoIterator<Item = FieldId>) {
        match self.place {
            Place::Action => self.button_reads.extend(fields),
            Place::Render if self.in_condition => {
                let from = self.condition_reads.len();
                self.condition_reads.extend(fields);
                let own = self.mine.then(|| self.depth());
                let read = self.condition_reads[from..].iter();
                self.chosen_by.extend(read.map(|f| (f.clone(), own)));
                self.noted(from);
            }
            _ => {}
        }
    }

    /// Stops a value from reaching people through a field that another purpose shows.
    /// Counts everything the button reads, which can stop too much but never too little.
    pub(super) fn moves(&mut self) {
        let pressed = std::mem::take(&mut self.button_reads);
        let mut sources = pressed.clone();
        sources.extend(self.condition_reads.iter().cloned());
        let tree = self.tree;
        let covers = |purpose: &Purpose, field: &FieldId| {
            purpose
                .uses
                .iter()
                .any(|(d, f)| d.text == field.0 && f.text == field.1)
        };
        for write in std::mem::take(&mut self.writes) {
            let sources = write.asked.as_ref().unwrap_or(&sources);
            for source in sources {
                self.dependencies
                    .insert((write.target.clone(), source.clone()));
            }
            if !write.added && self.on_receipt(&write.target.0, &write.target.1) {
                let target = format!("{}.{}", write.target.0, write.target.1);
                // Something protected decides, or it would not be here. When it is no field, it is `me`.
                let from = sources.first().map_or_else(
                    || "Who presses the button".into(),
                    |(data, field)| format!("{data}.{field}"),
                );
                self.told_by_receipt(write.span, &from, &target);
                continue;
            }
            for purpose in tree.purposes.iter().filter(|p| covers(p, &write.target)) {
                let told = |s: &FieldId| pressed.contains(s) || !self.declared(&write.target.0, s);
                let source = sources
                    .iter()
                    .find(|s| **s != write.target && !covers(purpose, s) && told(s));
                if let Some(source) = source {
                    self.error(
                        "P007",
                        write.span,
                        format!(
                            "{} can end up in {}, which {} also uses.",
                            source.1, write.target.1, purpose.name.text
                        ),
                        format!(
                            "{} does not include {}.{}. Write a value that does not depend on it, or use mask(...).",
                            purpose.name.text, source.0, source.1
                        ),
                    );
                    break;
                }
            }
        }
    }

    /// Remembers that who is logged in decides, when it is not only about whose the record is.
    pub(super) fn note_me(&mut self) {
        if self.place == Place::Render && self.in_condition && !self.mine {
            self.chosen_by.push((me(), None));
        }
    }

    /// Whether a protected value has decided which of these records are left.
    pub(super) fn thinned_reads(&mut self, data: &str) -> bool {
        let sources = self.thinned.get(data).cloned();
        let found = sources.is_some();
        self.note(sources.unwrap_or_default());
        found
    }

    /// A button that is only there for some protected values tells about them when it is pressed.
    /// Anyone may remove what is their own, so `owner == me` tells nothing about whose it was. That
    /// only holds for the record itself: `own` is how many lists there are around it.
    pub(super) fn pressed(
        &mut self,
        data: &str,
        span: Span,
        what: &'static str,
        own: Option<Depth>,
    ) {
        let sources = self.decided_by(own);
        if sources.is_empty() {
            // What only some people can do tells that it was one of them, and no purpose covers that.
            if self.chosen_by.iter().any(|(field, _)| *field == me()) {
                self.indirect(span, &format!("has a record {what}"));
            }
        } else {
            self.removals.push(Removal {
                data: data.to_string(),
                sources,
                span,
                what,
            });
        }
    }

    /// What decided that this part of the screen is there, except that the record is the person's own.
    pub(super) fn decided_by(&self, own: Option<Depth>) -> BTreeSet<FieldId> {
        let others = self.chosen_by.iter();
        let others =
            others.filter(|(field, depth)| *field != me() && (depth.is_none() || *depth != own));
        others.map(|(field, _)| field.clone()).collect()
    }

    /// Whether a protected value decides that a field gets a new value. Whoever sees the records in a list
    /// may know why they are there, or P007 stops the app. So only what goes further than that counts.
    pub(super) fn led(&self) -> bool {
        let further = |depth| self.many > 0 || depth < self.depth();
        self.raised || self.gone.is_some_and(further)
    }

    /// The condition around a part of the screen.
    pub(super) fn around(&mut self, cond: &'a Expr) -> Option<(ir::Expr, bool)> {
        self.own = self.own_parts(cond);
        self.condition(cond)
    }

    /// The comparisons that make the record the person's own, of those that all have to hold:
    /// `owner == me and day > today` has one. The field must be filled in with who made the record.
    fn own_parts(&self, cond: &'a Expr) -> Vec<&'a Expr> {
        let me = |e: &Expr| matches!(&e.kind, ExprKind::Name(name) if name == "me");
        let owner = |e: &Expr| {
            let name = match &e.kind {
                ExprKind::Name(name) => name,
                ExprKind::Field(it, field) if matches!(&it.kind, ExprKind::Name(name) if name == "it") => {
                    &field.text
                }
                _ => return false,
            };
            let mut fields = self.item.iter().flat_map(|d| &d.fields);
            let filled = fields.any(|f| f.name.text == *name && f.default.as_ref().is_some_and(me));
            // A field that can get another value may be about someone else.
            let data = self.item.map(|d| d.name.text.clone()).unwrap_or_default();
            filled && !self.all_changed.contains(&(data, name.clone()))
        };
        match &cond.kind {
            ExprKind::Bin(Op::And, left, right) => {
                let mut found = self.own_parts(left);
                found.extend(self.own_parts(right));
                found
            }
            ExprKind::Bin(Op::Eq, left, right)
                if me(left) && owner(right) || me(right) && owner(left) =>
            {
                vec![cond]
            }
            _ => vec![],
        }
    }

    /// Which records can be chosen shows in the choice, so whoever sees it learns what decided that.
    pub(super) fn choices(&mut self) {
        let tree = self.tree;
        for target in std::mem::take(&mut self.choosable) {
            let data = tree.data.iter().find(|d| d.name.text == target.0);
            let field = data.and_then(|d| d.fields.iter().find(|f| f.name.text == target.1));
            let (Some(field), Some(sources)) = (field, self.choice_sources.remove(&target)) else {
                continue;
            };
            // Then the record tells who chose it, or who did not.
            if !field.ty.personal && sources.contains(&me()) {
                let span = field.filter.as_ref().map_or(field.ty_span, |f| f.span);
                self.error(
                    "P007",
                    span,
                    format!(
                        "What is chosen in {}, which is open, tells about who chose it.",
                        target.1
                    ),
                    "Remove public, or let something else than me decide which records can be chosen.",
                );
                continue;
            }
            let covers = |p: &Purpose, id: &FieldId| {
                let mut uses = p.uses.iter();
                uses.any(|(d, f)| d.text == id.0 && f.text == id.1)
            };
            for source in &sources {
                if self.is_protected(source) {
                    self.dependencies.insert((target.clone(), source.clone()));
                }
            }
            let found = sources
                .iter()
                .filter(|s| self.is_protected(s))
                .find_map(|s| {
                    if !field.ty.personal {
                        return Some((s, "is open".to_string()));
                    }
                    let mut purposes = tree.purposes.iter();
                    let blind = purposes.find(|p| covers(p, &target) && !covers(p, s))?;
                    Some((s, format!("{} also uses", blind.name.text)))
                });
            if let Some((source, why)) = found {
                let span = field.filter.as_ref().map_or(field.ty_span, |f| f.span);
                self.error(
                    "P007",
                    span,
                    format!(
                        "What is chosen in {}, which {why}, tells about {}.",
                        target.1, source.1
                    ),
                    "Let something open decide which records can be chosen.",
                );
            }
        }
    }

    /// People who see the records can tell which ones were removed, and so what decided it.
    pub(super) fn vanished(&mut self) {
        let tree = self.tree;
        for removal in std::mem::take(&mut self.removals) {
            self.gone_from_receipt(&removal);
            // Also those whose screens show nothing about it, and those without a code.
            let space = tree.space.as_ref().map(|s| &s.data.text);
            if let Some((_, field)) = removal
                .sources
                .first()
                .filter(|_| space == Some(&removal.data))
            {
                self.error(
                    "P007",
                    removal.span,
                    format!(
                        "Everyone notices that the {} is gone, which reveals {field}.",
                        removal.data
                    ),
                    "Let something open decide instead.",
                );
                continue;
            }
            let covers = |screen: &Screen, (data, field): &FieldId| {
                if screen.anyone.is_some() {
                    return false;
                }
                let name = screen.purpose.as_ref().map(|p| &p.text);
                let purpose = tree.purposes.iter().find(|p| Some(&p.name.text) == name);
                purpose.is_some_and(|p| {
                    let mut uses = p.uses.iter();
                    uses.any(|(d, f)| d.text == *data && f.text == *field)
                })
            };
            for (index, data) in &self.watched {
                if *data == removal.data
                    && let Some(name) = &tree.screens[*index].purpose
                    && let Some(p) = self
                        .contract
                        .purposes
                        .iter_mut()
                        .find(|p| p.name == name.text)
                {
                    for (data, field) in &removal.sources {
                        p.uses.insert(format!("{data}.{field}"));
                    }
                }
            }
            let found = self.watched.iter().find_map(|(index, data)| {
                let screen = &tree.screens[*index];
                let source = removal.sources.iter().find(|s| !covers(screen, s))?;
                (*data == removal.data).then_some((&screen.name.text, source))
            });
            if let Some((screen, (data, field))) = found {
                self.error(
                    "P007",
                    removal.span,
                    format!("Which records are {} reveals {field} on {screen}, which shows or counts {}.", removal.what, removal.data),
                    format!("The purpose of {screen} does not include {data}.{field}. Let something open decide instead."),
                );
            }
        }
    }

    /// Every function that can run when `start` is called, itself included.
    pub(super) fn reach(&self, start: usize) -> HashSet<usize> {
        let mut found = HashSet::new();
        let mut next = vec![start];
        while let Some(index) = next.pop() {
            if found.insert(index) {
                next.extend(
                    self.inner_calls
                        .iter()
                        .filter(|c| c.0 == index)
                        .map(|c| c.1),
                );
            }
        }
        found
    }

    /// Without recursion every program finishes, so a mistake cannot hang the server.
    pub(super) fn recursion(&mut self) {
        for (index, func) in self.tree.funcs.iter().enumerate() {
            let circular = self
                .inner_calls
                .iter()
                .any(|c| c.0 == index && self.reach(c.1).contains(&index));
            if circular {
                self.error(
                    "E057",
                    func.name.span,
                    format!("{} calls itself.", func.name.text),
                    "Functions cannot call themselves, directly or through each other.",
                );
            }
        }
    }

    /// A function can read protected fields from a record. The calling screen answers for that.
    pub(super) fn calls_touch(&mut self) {
        for (screen, func, span) in std::mem::take(&mut self.screen_calls) {
            self.screen = screen;
            let mut fields = BTreeSet::new();
            for index in self.reach(func) {
                fields.extend(self.touched[index].iter().cloned());
            }
            for (data, field) in fields {
                self.touch(&data, &field, span);
            }
            self.screen_calls.push((screen, func, span));
        }
    }
}
