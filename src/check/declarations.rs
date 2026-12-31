//! Purposes, roles, data, functions and screens as they are declared.
use super::*;

impl<'a> Checker<'a> {
    pub(super) fn purposes(&mut self) {
        let tree = self.tree;
        for purpose in &tree.purposes {
            if purpose.reason.trim().chars().count() < 10 {
                self.error(
                    "E024",
                    purpose.name.span,
                    format!("{} has no real reason.", purpose.name.text),
                    "Add reason \"...\" and say what the data is needed for, in at least ten characters.",
                );
            }
            self.who(&purpose.name, &purpose.who);
            self.unique(purpose.to.iter().filter(|n| n.text != "log"));
            for target in &purpose.to {
                if target.text != "log"
                    && !tree.receivers.iter().any(|r| r.name.text == target.text)
                {
                    self.error(
                        "E022",
                        target.span,
                        format!("There is no destination called {}.", target.text),
                        "Declare a receiver or use log.",
                    );
                }
            }
            for (data, field) in &purpose.uses {
                let found = tree
                    .data
                    .iter()
                    .find(|d| d.name.text == data.text)
                    .and_then(|d| d.fields.iter().find(|f| f.name.text == field.text));
                match found {
                    None if self.takes_steps(data, field) => {}
                    None => self.error(
                        "E053",
                        field.span,
                        format!("{}.{} does not exist.", data.text, field.text),
                        "Check the spelling.",
                    ),
                    Some(found) if !found.ty.personal => self.error(
                        "S017",
                        field.span,
                        format!("{} is not protected and needs no purpose.", field.text),
                        "Remove it from uses.",
                    ),
                    Some(_) => {}
                }
            }
            self.opening(purpose);
            self.contract.purposes.push(ir::Purpose {
                name: purpose.name.text.clone(),
                reason: purpose.reason.clone(),
                basis: purpose.basis.clone(),
                who: texts(&purpose.who),
                open: purpose
                    .open
                    .and_then(|(hours, _)| u32::try_from(hours).ok()),
                ..ir::Purpose::default()
            });
        }
    }

    /// Whoever opens a purpose has to be somebody, and what is opened closes by itself.
    fn opening(&mut self, purpose: &Purpose) {
        let Some((hours, span)) = purpose.open else {
            return;
        };
        if !(1..=12).contains(&hours) {
            self.error(
                "E214",
                span,
                "A purpose can be open for 1 to 12 hours, which is how long a login lasts.",
                "Write for example open for 1 hours. Whoever needs it longer opens it again.",
            );
        }
        // In a space people share a code, so nobody could be named in the log.
        if self.tree.roles.is_empty() || self.tree.space.is_some() {
            self.error(
                "E215",
                span,
                "Only somebody with an account can open a purpose, and this app has no accounts.",
                "Remove open, or use roles without space.",
            );
        }
        let anyone = self.tree.screens.iter().find(|s| {
            let named = s.purpose.as_ref();
            s.anyone.is_some() && named.is_some_and(|n| n.text == purpose.name.text)
        });
        if let Some(screen) = anyone {
            self.error(
                "E215",
                span,
                format!(
                    "{} is for anyone, and somebody without an account cannot open a purpose.",
                    screen.name.text
                ),
                "Give the screen a purpose of its own, without open.",
            );
        }
    }

    /// Whoever may invite gets in to the accounts of those roles, so each of them is named.
    pub(super) fn invites(&mut self) {
        let tree = self.tree;
        for (role, invited) in &tree.invites {
            self.unique(invited.iter());
            for name in invited {
                if !tree.roles.iter().any(|r| r.text == name.text) {
                    self.error(
                        "E190",
                        name.span,
                        format!("There is no role called {}.", name.text),
                        "Declare it with the others, before the role that invites it.",
                    );
                }
            }
            if tree.space.is_some() {
                self.error(
                    "E191",
                    role.span,
                    "An app with space cannot use invites.",
                    "People come in to a space with its codes. Remove invites, or remove space.",
                );
            }
        }
    }

    /// With roles, everything must say who may see it. Silence never means everyone.
    pub(super) fn who(&mut self, owner: &Name, who: &[Name]) {
        let roles = &self.tree.roles;
        self.unique(who.iter());
        for role in who {
            if !roles.iter().any(|r| r.text == role.text) {
                self.error(
                    "E027",
                    role.span,
                    format!("There is no role called {}.", role.text),
                    format!("Add {} to roles at the top of the file.", role.text),
                );
            }
        }
        if who.is_empty() && !roles.is_empty() {
            self.error(
                "E026",
                owner.span,
                format!("{} does not say who may see it.", owner.text),
                format!("Add who and one or more of: {}.", texts(roles).join(", ")),
            );
        }
    }

    pub(super) fn known(&mut self, ty: &Ty, span: Span) {
        if let Base::Record(name) = &ty.base
            && !self.tree.data.iter().any(|d| d.name.text == *name)
        {
            self.error(
                "E030",
                span,
                format!("There is no type called {name}."),
                "Use Text, Bool, Int, Decimal(n), Date, Time or the name of a data declaration.",
            );
        }
    }

    pub(super) fn data(&mut self, data: &'a Data) -> ir::Data {
        self.unique(data.fields.iter().map(|f| &f.name));
        let mut fields = vec![];
        for field in data.fields.iter().filter(|f| !f.made) {
            let label = format!("{}.{}", data.name.text, field.name.text);
            if field.mark == Mark::Public {
                self.contract.public.push(label);
            } else if detect::kind(&field.name.text) == Some(detect::Kind::Sensitive) {
                self.contract.sensitive.push(label);
            }
            self.known(&field.ty, field.ty_span);
            self.field_details(field);
            let default = field.default.as_ref().and_then(|value| {
                let literal = match &value.kind {
                    ExprKind::Text(_)
                    | ExprKind::Int(_)
                    | ExprKind::Decimal(..)
                    | ExprKind::Bool(_)
                    | ExprKind::Date(_)
                    | ExprKind::Time(_) => true,
                    ExprKind::Name(name) => ["me", "today", "now"].contains(&name.as_str()),
                    ExprKind::Neg(inner) => {
                        matches!(inner.kind, ExprKind::Int(_) | ExprKind::Decimal(..))
                    }
                    _ => false,
                };
                if none(value) {
                    return self.missing(field, value.span).map(|(empty, _)| empty);
                }
                if !literal {
                    self.error(
                        "E032",
                        value.span,
                        "A default value must be written out in the code.",
                        "Write for example false, 0, \"\", today, now or me.",
                    );
                    return None;
                }
                let typed = self.expr(value);
                let (lowered, ty) = as_person(&field.ty.base, value, typed)?;
                self.same(&field.ty.base, &ty.base, value.span)
                    .then_some(lowered)
            });
            let steps = self.steps_of(field);
            fields.push(ir::Field {
                steps,
                line: field.name.span.line,
                name: field.name.text.clone(),
                base: field.ty.base.clone(),
                personal: field.ty.personal,
                open: field.mark == Mark::Public,
                label: field.label.clone(),
                choices: field.choices.clone(),
                optional: field.optional,
                filter: None,
                default,
            });
        }
        let (seen, changed) = self.owners.audiences(&data.name.text);
        ir::Data {
            seen,
            changed,
            receipt: data.receipt.as_ref().map(|r| ir::Receipt {
                line: r.span.line,
                changes: texts(&r.changes),
                cancel: r.cancel,
            }),
            name: data.name.text.clone(),
            label: data.label.clone(),
            alias: None,
            shown: None,
            fields,
            rules: vec![],
            places: None,
            keep: self.keep(data),
            stays: self.stays(data),
        }
    }

    pub(super) fn shown_as(&mut self, data: &'a Data) -> Option<ir::Expr> {
        let shown = data.shown.as_ref()?;
        let around = self.enter(data);
        let (lowered, needs) = self.showing(|c| c.shown(shown));
        self.shown_needs(&data.name.text, needs);
        self.leave(around);
        let reads = std::mem::take(&mut self.rule_reads);
        self.shown_reads.insert(data.name.text.clone(), reads);
        let watched = std::mem::take(&mut self.rule_watch);
        self.shown_watch.insert(data.name.text.clone(), watched);
        let base = Base::Record(data.name.text.clone());
        let mut fields = self.tree.data.iter().flat_map(|d| &d.fields);
        if !fields.any(|f| f.ty.base == base) {
            self.error(
                "S010",
                shown.span,
                format!("Nobody chooses {}, so shown is never used.", data.name.text),
                "Remove the line.",
            );
        }
        lowered
    }

    pub(super) fn rules(&mut self, data: &'a Data, out: &mut ir::Data) {
        let mut form = BTreeSet::new();
        for (field, lowered) in data.fields.iter().zip(&mut out.fields) {
            let Base::Record(target) = &field.ty.base else {
                if let Some(filter) = &field.filter {
                    self.error(
                        "E066",
                        filter.span,
                        "Only a field that points to another record can have where.",
                        "Remove it, or write a check rule.",
                    );
                }
                continue;
            };
            let Some(target) = self.tree.data.iter().find(|d| d.name.text == *target) else {
                continue;
            };
            // The person chooses from a list that shows the first field of each record.
            let Some(first) = target.fields.first() else {
                continue;
            };
            let shown = self.shown_reads.get(&target.name.text).cloned();
            if shown.is_none()
                && matches!(first.ty.base, Base::Record(_) | Base::Image | Base::File)
            {
                self.error(
                    "E066",
                    field.ty_span,
                    format!("{} cannot be shown in a choice.", target.name.text),
                    format!(
                        "Its first field is what people see. Put a text before {}, or write shown and a text with values.",
                        first.name.text
                    ),
                );
            }
            let around = self.enter(target);
            let (filter, needs) = self.showing(|c| {
                let known = c.learn(field.filter.as_ref());
                let filter = field.filter.as_ref().and_then(|f| c.condition(f));
                c.see_name(target, first, field.ty_span);
                c.forget_to(known);
                filter
            });
            let secret = filter.as_ref().is_some_and(|(_, secret)| *secret);
            lowered.filter = filter.map(|(f, _)| f);
            let id = (data.name.text.clone(), field.name.text.clone());
            self.choice_needs(id, needs);
            let mut sources = self.rule_reads.clone();
            // Protected without a field behind it: it comes from `me`.
            if secret && !sources.iter().any(|s| self.is_protected(s)) {
                sources.insert(flow::me());
            }
            let counted = self.rule_watch.iter().chain([&target.name.text]);
            sources.extend(
                counted
                    .filter_map(|d| self.thinned.get(d))
                    .flatten()
                    .cloned(),
            );
            let target_id = (data.name.text.clone(), field.name.text.clone());
            self.choice_sources.insert(target_id, sources);
            if let Some(shown) = shown {
                self.rule_reads.extend(shown);
            } else {
                self.read(target, first, field.ty_span);
            }
            self.leave(around);
            let reads = std::mem::take(&mut self.rule_reads);
            form.extend(reads.iter().cloned());
            let id = (data.name.text.clone(), field.name.text.clone());
            self.choice_reads.insert(id.clone(), reads);
            let mut watched = std::mem::take(&mut self.rule_watch);
            let shown = self.shown_watch.get(&target.name.text);
            watched.extend(shown.into_iter().flatten().cloned());
            self.choice_watch.insert(id, watched);
        }
        let around = self.enter(data);
        out.places = self.places(data);
        out.alias = self.name_record(data.alias.as_ref(), data);
        for rule in &data.rules {
            let mut unique = vec![];
            let secret;
            let test = match &rule.kind {
                RuleKind::Check(test) => {
                    let Some((test, personal)) = self.condition(test) else {
                        self.rule_reads.clear();
                        self.rule_watch.clear();
                        continue;
                    };
                    secret = personal;
                    Some(test)
                }
                RuleKind::Unique(names, filter) => {
                    unique = texts(names);
                    self.unique(names.iter());
                    for name in names {
                        match data.fields.iter().find(|f| f.name.text == name.text) {
                            // Refuses a field that is calculated from the line.
                            Some(field) => {
                                if matches!(field.ty.base, Base::Image | Base::File) {
                                    self.error(
                                        "E222",
                                        name.span,
                                        "A file cannot be unique.",
                                        "Choose another field.",
                                    );
                                }
                                self.read(data, field, name.span);
                            }
                            None => self.error(
                                "E053",
                                name.span,
                                format!("{} has no field called {}.", data.name.text, name.text),
                                fields_hint(data),
                            ),
                        }
                    }
                    let filter = filter.as_ref().map(|f| self.condition(f));
                    let filter = filter.flatten();
                    secret = filter.as_ref().is_some_and(|(_, personal)| *personal);
                    filter.map(|(f, _)| f)
                }
            };
            let reads = std::mem::take(&mut self.rule_reads);
            let fields: Vec<_> = data
                .fields
                .iter()
                .map(|f| &f.name.text)
                .filter(|f| reads.contains(&(data.name.text.clone(), f.to_string())))
                .cloned()
                .collect();
            let unknown = matches!(&rule.kind, RuleKind::Unique(..)) && fields.is_empty();
            if fields.is_empty() && !unknown {
                self.error(
                    "E067",
                    rule.span,
                    format!("The rule says nothing about {}.", data.name.text),
                    "Use at least one of its fields.",
                );
            }
            if rule.message.trim().is_empty() {
                self.error(
                    "E067",
                    rule.span,
                    "The rule does not say what is wrong.",
                    "Write what the person should do, for example \"Choose a later date\".",
                );
            }
            let mut watched = std::mem::take(&mut self.rule_watch);
            if !unique.is_empty() {
                watched.insert(data.name.text.clone());
            }
            let found = Reads {
                secret,
                watched,
                data: data.name.text.clone(),
                fields: fields.clone(),
                reads,
                line: rule.span.line,
            };
            self.telling(&found);
            self.rules.push(found);
            out.rules.push(ir::Rule {
                line: rule.span.line,
                fields,
                unique,
                test,
                message: rule.message.clone(),
            });
        }
        self.end_names(0);
        self.leave(around);
        self.form_reads.insert(data.name.text.clone(), form);
    }

    pub(super) fn field_details(&mut self, field: &Field) {
        self.label(&field.name, field.label.as_ref());
        if field.optional {
            if !field.choices.is_empty()
                || matches!(
                    field.ty.base,
                    Base::Int | Base::Decimal(_) | Base::Bool | Base::Choices
                )
            {
                self.error(
                    "E064",
                    field.ty_span,
                    "Only Text, Date, Time, Person and another record can be optional.",
                    "Remove optional, or add a choice such as \"Unknown\".",
                );
            } else if field.default.as_ref().is_some_and(|d| !none(d)) {
                self.error(
                    "E064",
                    field.ty_span,
                    "A field with a default value is never asked for in the form.",
                    "Remove optional or the default value. If it should start empty, write = none.",
                );
            }
        }
        if field.choices.is_empty() {
            return;
        }
        let mut seen = HashSet::new();
        let kind = if field.ty.base == Base::Choices {
            "Choices"
        } else {
            "Choice"
        };
        if field.choices.len() < 2
            || !field
                .choices
                .iter()
                .all(|c| !c.trim().is_empty() && seen.insert(c.to_lowercase()))
        {
            self.error(
                "E063",
                field.ty_span,
                format!("{kind} needs at least two different values."),
                format!("Write for example {kind}(\"Low\", \"High\")."),
            );
        }
        if field.ty.base != Base::Choices
            && let Some(value) = &field.default
        {
            self.among(&field.choices, &field.name.text, value);
        }
    }

    pub(super) fn label(&mut self, name: &Name, label: Option<&String>) {
        if label.is_some_and(|l| l.trim().is_empty() || *l == automatic_label(&name.text)) {
            self.error(
                "S018",
                name.span,
                format!("The label of {} adds nothing.", name.text),
                "Remove it. The screen already makes a label from the name.",
            );
        }
    }

    pub(super) fn func(&mut self, index: usize, func: &'a Func) -> ir::Func {
        self.place = Place::Func(index);
        self.slots = 0;
        for (ty, span) in std::iter::once((&func.result, func.name.span))
            .chain(func.params.iter().map(|p| (&p.ty, p.ty_span)))
        {
            if matches!(ty.base, Base::File | Base::Image) {
                self.error(
                    "E221",
                    span,
                    "Only a field can hold a file.",
                    "Show it with image or file on a screen.",
                );
            }
        }
        self.known(&func.result, func.name.span);
        for param in &func.params {
            self.known(&param.ty, param.ty_span);
            self.declare(&param.name, param.ty.clone());
            self.param(index);
        }
        let params = (0..func.params.len()).collect();
        let (body, returns) = self.block(&func.body, 0);
        if func.result.base != Base::Nothing && !returns {
            self.error(
                "E033",
                func.name.span,
                format!("{} does not always return a value.", func.name.text),
                "Add return to every path through the function.",
            );
        }
        self.raised = false;
        ir::Func {
            lines: std::mem::take(&mut self.lines),
            name: func.name.text.clone(),
            params,
            body,
        }
    }

    pub(super) fn screen(&mut self, screen: &'a Screen) -> ir::Screen {
        if let Some(name) = &screen.purpose
            && self.purpose().is_none()
        {
            self.error(
                "E025",
                name.span,
                format!("There is no purpose called {}.", name.text),
                format!("Add purpose {} {{ ... }}.", name.text),
            );
        }
        self.label(&screen.name, screen.label.as_ref());
        if ["codes", "enter", "login", "new", "receipt"].contains(&screen.name.text.as_str()) {
            self.error(
                "E021",
                screen.name.span,
                format!("The page has a {} of its own.", screen.name.text),
                "Choose another name for the screen.",
            );
        }
        let roles = &self.tree.roles;
        if let Some(span) = screen.anyone {
            if roles.is_empty() {
                self.error(
                    "E029",
                    span,
                    "Without roles every screen is already for anyone.",
                    "Remove who from the screen.",
                );
            } else if screen.purpose.is_some() && !collects(&screen.body) {
                self.error(
                    "E029",
                    span,
                    "A screen for anyone cannot show protected data, so it needs a purpose only to collect it.",
                    "Add a form, remove who, or remove the purpose.",
                );
            }
        }
        let who = match (&screen.purpose, self.purpose()) {
            _ if screen.anyone.is_some() => roles,
            (None, _) => {
                self.who(&screen.name, &screen.who);
                &screen.who
            }
            (Some(_), Some(index)) => {
                if let Some(extra) = screen.who.first() {
                    self.error(
                        "E028",
                        extra.span,
                        "The purpose already says who may see the screen.",
                        "Remove who from the screen.",
                    );
                }
                &self.tree.purposes[index].who
            }
            (Some(_), None) => &screen.who,
        };
        self.who = texts(who);
        self.slots = 0;
        if screen.api {
            self.names_in(&screen.body);
        }
        ir::Screen {
            api: screen.api,
            name: screen.name.text.clone(),
            label: screen.label.clone(),
            purpose: screen.purpose.as_ref().map(|p| p.text.clone()),
            anyone: screen.anyone.is_some(),
            who: self.who.clone(),
            body: self.elements(&screen.body),
            lines: std::mem::take(&mut self.lines),
            line: screen.name.span.line,
        }
    }
}

/// Whether there is a form on the screen. A form is never inside a list.
fn collects(body: &[Element]) -> bool {
    body.iter().any(|element| match element {
        Element::Form { .. } => true,
        Element::Named(_, inner) => matches!(**inner, Element::Form { .. }),
        Element::If(branch) => {
            collects(&branch.then) || branch.other.as_deref().is_some_and(collects)
        }
        _ => false,
    })
}
