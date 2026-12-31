//! What is on a screen.
use super::*;

impl<'a> Checker<'a> {
    pub(super) fn elements(&mut self, elements: &'a [Element]) -> Vec<ir::Node> {
        let (vars, lets) = (self.vars.len(), self.lets.len());
        let nodes = elements.iter().filter_map(|e| self.element(e)).collect();
        self.forget(vars);
        self.lets.truncate(lets);
        nodes
    }

    pub(super) fn shown(&mut self, expr: &'a Expr) -> Option<ir::Expr> {
        let (lowered, ty) = self.expr(expr)?;
        self.scalar(&ty.base, expr.span)
            .then_some(worded(lowered, &ty))
    }

    pub(super) fn element(&mut self, element: &'a Element) -> Option<ir::Node> {
        if let Element::Named(name, inner) = element {
            return self.entry(name, inner);
        }
        let span = match element {
            Element::Heading(e)
            | Element::File(_, e)
            | Element::Text(e)
            | Element::Warning(e)
            | Element::Link(_, e)
            | Element::Open(_, e) => e.span,
            Element::Let(n, _) | Element::Form { data: n, .. } => n.span,
            Element::Print(_, span) | Element::Button { span, .. } => *span,
            Element::List(list) => list.data.span,
            Element::Export(export) => export.span,
            Element::History { span, .. } => *span,
            Element::If(branch) => branch.span,
            Element::Named(name, _) => name.span,
        };
        self.lines.push(span.line);
        Some(match element {
            Element::Heading(e) => ir::Node::Heading(self.shown(e)?),
            Element::Text(e) => ir::Node::Text(self.shown(e)?),
            Element::Link(kind, e) => {
                let (lowered, ty) = self.expr(e)?;
                self.same(&Base::Text, &ty.base, e.span).then_some(())?;
                if *kind == "map" && ty.personal {
                    self.contract.maps.push(e.span.line);
                }
                ir::Node::Link(kind, lowered)
            }
            Element::File(image, value) => {
                let (e, ty) = self.with_file(value)?;
                let field = self.behind(value).0;
                if !matches!(ty.base, Base::Image | Base::File)
                    || (*image && ty.base != Base::Image)
                    || !matches!(&e,ir::Expr::Field(inner,_) if matches!(**inner, ir::Expr::Item))
                    || field.is_none()
                {
                    self.error(
                        "E220",
                        span,
                        "Expected a file of this record.",
                        "Use image photo for Image, or file receipt for File or Image.",
                    );
                    return None;
                }
                let f = field?;
                ir::Node::File(
                    *image,
                    e,
                    self.item?.name.text.clone(),
                    f.name.text.clone(),
                    f.optional || f.default.is_some(),
                )
            }
            Element::Open(to, label) => {
                self.leads(to);
                ir::Node::Open(to.text.clone(), self.shown(label)?)
            }
            Element::Print(label, _) => ir::Node::Print(label.clone()),
            Element::Export(export) => self.export(export)?,
            Element::History {
                span,
                field,
                person,
            } => self.history(field, *person, *span)?,
            Element::Warning(e) => ir::Node::Warning(self.shown(e)?),
            Element::Let(name, value) => {
                // What the value depends on counts wherever the name is used.
                let before = std::mem::replace(&mut self.in_condition, true);
                let (outer, chosen) = (self.condition_reads.len(), self.chosen_by.len());
                let heard = self.owners.heard.len();
                let outside = std::mem::take(&mut self.shaky);
                let typed = self.expr(value);
                let shaky = std::mem::replace(&mut self.shaky, outside);
                let term = self.term(value);
                let heard = self.owners.heard.split_off(heard);
                let reads = self.condition_reads.split_off(outer);
                self.chosen_by.truncate(chosen);
                self.in_condition = before;
                let ty = typed
                    .as_ref()
                    .map_or(public(Base::Nothing), |(_, t)| t.clone());
                if typed.is_some() && ty.base == Base::Nothing {
                    self.scalar(&ty.base, value.span);
                }
                let from = self.behind(value);
                let slot = self.declare(name, ty);
                let var = self.vars.last_mut()?;
                var.from = from;
                var.shaky = shaky;
                (var.reads, var.heard, var.term) = (reads, heard, term);
                let (lowered, _) = typed?;
                self.lets.push((slot, lowered.clone(), self.depth()));
                ir::Node::Let(slot, lowered)
            }
            Element::Form { data, label } => {
                let found = self.find_data(data)?;
                let anyone = self.tree.screens[self.screen].anyone.is_some();
                if anyone {
                    self.sent_by_anyone(found, data.span);
                }
                self.not_the_space(data);
                if self.item.is_some() {
                    self.error(
                        "E060",
                        data.span,
                        "A form cannot be inside a list.",
                        "Move it out of the list.",
                    );
                }
                if found.fields.iter().all(|f| f.default.is_some()) {
                    self.error(
                        "E061",
                        data.span,
                        format!("The form for {} would be empty.", data.text),
                        "Fields with a default value are not shown. Remove at least one default.",
                    );
                }
                // Collecting a value is a use of it.
                self.collecting = true;
                for field in &found.fields {
                    if field.default.is_none() && field.ty.personal {
                        self.touch(&data.text, &field.name.text, data.span);
                    }
                }
                let reads = self.form_reads.get(&data.text).cloned();
                self.touch_all(reads.unwrap_or_default(), data.span);
                for field in &found.fields {
                    if field.default.is_none() {
                        self.watch_choices(&data.text, field, data.span);
                    }
                    self.touch_rules(&data.text, &field.name.text, data.span);
                }
                self.collecting = false;
                self.pressed(&data.text, data.span, "added", None);
                let reason = self.purpose().map(|i| &self.tree.purposes[i].reason);
                let anyone = anyone.then(|| reason.cloned().unwrap_or_default());
                let (lets, guard) = self.outside();
                let form = ir::Form {
                    screen: self.screen,
                    path: self.path.join("."),
                    data: data.text.clone(),
                    lets,
                    guard,
                };
                self.forms.push(form);
                ir::Node::Form {
                    data: data.text.clone(),
                    label: label.clone(),
                    anyone,
                }
            }
            Element::List(list) => {
                let found = self.find_data(&list.data)?;
                if self.outer.is_some() {
                    self.error(
                        "E062",
                        list.data.span,
                        "Only two lists can be inside each other.",
                        "Show the innermost one on its own screen.",
                    );
                    return None;
                }
                self.clash(found, list.data.span);
                self.listed.insert(list.data.text.clone());
                self.watched.insert((self.screen, list.data.text.clone()));
                let around = self.enter(found);
                let names = self.aliases.len();
                let alias = self.name_record(list.alias.as_ref(), found);
                let known = self.learn(list.filter.as_ref());
                let supposed = self.suppose(list.filter.as_ref(), true);
                let heard = self.owners.heard.len();
                self.see(&list.data.text, "", self.here(), list.data.span);
                self.outer = self.level.replace((list.data.text.clone(), alias));
                let (outer, chosen) = (self.condition_reads.len(), self.chosen_by.len());
                let before = self.raised;
                // What decided which records there are also decides what can be done with them.
                let asking = std::mem::replace(&mut self.in_condition, true);
                let thinned = self.thinned_reads(&list.data.text);
                self.in_condition = asking;
                let before_gone = self.gone;
                if thinned && self.gone.is_none() {
                    self.gone = Some(self.depth());
                    if !self.raised {
                        self.raised_line = list.data.span.line;
                    }
                }
                let filter = list.filter.as_ref().and_then(|f| self.around(f));
                let mut lowered = None;
                if let Some((cond, personal)) = filter {
                    self.raise(personal, list.data.span);
                    self.guard.push((cond.clone(), self.depth()));
                    lowered = Some(cond);
                }
                let search = self.search(found, &list.search);
                let order = self.order(found, &list.order);
                let body = self.elements(&list.body);
                if lowered.is_some() {
                    self.guard.pop();
                }
                self.raised = before;
                self.gone = before_gone;
                self.condition_reads.truncate(outer);
                self.chosen_by.truncate(chosen);
                self.owners.heard.truncate(heard);
                self.unsuppose(supposed);
                self.forget_to(known);
                self.leave(around);
                self.level = self.outer.take();
                self.end_names(names);
                ir::Node::List {
                    data: list.data.text.clone(),
                    alias,
                    filter: lowered,
                    search,
                    order,
                    empty: list.empty.clone(),
                    body,
                }
            }
            Element::Button {
                span,
                label,
                asks,
                who,
                body,
            } => {
                let viewers = self.who.clone();
                if !who.is_empty() {
                    self.who = texts(who);
                }
                let label = self.shown(label);
                let narrowed = std::mem::replace(&mut self.who, viewers.clone());
                self.only_read(*span);
                self.button_who(who);
                self.who = narrowed;
                let heard = self.owners.heard.len();
                self.place = Place::Action;
                self.decided = false;
                self.untaken();
                self.asks(asks, *span);
                let keep = self.vars.len();
                let (body, _) = self.block(body, keep);
                self.tells();
                self.moves();
                self.shared();
                self.owners.heard.truncate(heard);
                self.who = viewers;
                let redact = !self.may_log();
                self.place = Place::Render;
                let id = self.actions.len();
                let here = self.depth();
                let scoped = |value: &ir::Expr, depth: Depth| ir::Scoped {
                    outer: depth == 1 && here == 2,
                    value: value.clone(),
                };
                let lets = self.lets.iter().map(|(s, e, d)| (*s, scoped(e, *d)));
                let lets = lets.collect();
                let guard = self.guard.iter().map(|(e, d)| scoped(e, *d)).collect();
                self.actions.push(ir::Action {
                    screen: self.screen,
                    path: self.path.join("."),
                    own: self.level.clone(),
                    outer: self.outer.clone(),
                    who: texts(who),
                    lets,
                    guard,
                    asks: texts(asks),
                    redact,
                    removes: removes(&body),
                    body,
                });
                ir::Node::Button(label?, id, texts(asks))
            }
            Element::If(branch) => {
                let (outer, chosen) = (self.condition_reads.len(), self.chosen_by.len());
                let heard = self.owners.heard.len();
                let (cond, personal) = self.around(&branch.cond)?;
                let before = self.raised;
                self.raise(personal, branch.span);
                let depth = self.depth();
                self.guard.push((cond.clone(), depth));
                let known = self.learn(Some(&branch.cond));
                let supposed = self.suppose(Some(&branch.cond), true);
                let then = self.elements(&branch.then);
                self.unsuppose(supposed);
                self.forget_to(known);
                self.guard.pop();
                // The rest is for those whose record it is not.
                for (_, own) in &mut self.chosen_by[chosen..] {
                    *own = None;
                }
                let not = ir::Expr::Not(Box::new(cond.clone()));
                self.guard.push((not, depth));
                let supposed = self.suppose(Some(&branch.cond), false);
                let other = branch
                    .other
                    .as_ref()
                    .map_or(vec![], |body| self.elements(body));
                self.unsuppose(supposed);
                self.guard.pop();
                self.raised = before;
                self.owners.heard.truncate(heard);
                self.condition_reads.truncate(outer);
                self.chosen_by.truncate(chosen);
                ir::Node::If(cond, then, other)
            }
            Element::Named(..) => unreachable!("handled above"),
        })
    }

    /// The names and conditions around something that is not in a list.
    fn outside(&self) -> (Vec<(usize, ir::Scoped)>, Vec<ir::Scoped>) {
        let plain = |value: &ir::Expr| ir::Scoped {
            outer: false,
            value: value.clone(),
        };
        let lets = self.lets.iter().map(|(s, e, _)| (*s, plain(e)));
        (
            lets.collect(),
            self.guard.iter().map(|(e, _)| plain(e)).collect(),
        )
    }

    /// What is in the file is read here, just as if it had been shown on the screen.
    fn export(&mut self, export: &'a Export) -> Option<ir::Node> {
        let data = self.find_data(&export.data)?;
        if self.tree.screens[self.screen].anyone.is_some() {
            self.error(
                "P020",
                export.span,
                "Someone without a login cannot download data.",
                "Move it to a screen for a role.",
            );
            return None;
        }
        if self.item.is_some() {
            self.error(
                "E104",
                export.span,
                "A download cannot be inside a list.",
                "Put it beside the list, with the same where. It takes every record at once.",
            );
            return None;
        }
        self.button_who(&export.who);
        self.clash(data, export.data.span);
        self.listed.insert(export.data.text.clone());
        self.watched.insert((self.screen, export.data.text.clone()));
        let viewers = self.who.clone();
        if !export.who.is_empty() {
            self.who = texts(&export.who);
        }
        let around = self.enter(data);
        let names = self.aliases.len();
        let alias = self.name_record(export.alias.as_ref(), data);
        let known = self.learn(export.filter.as_ref());
        let heard = self.owners.heard.len();
        self.see(&export.data.text, "", self.here(), export.data.span);
        let (outer, chosen) = (self.condition_reads.len(), self.chosen_by.len());
        let filter = export.filter.as_ref().and_then(|f| self.condition(f));
        self.condition_reads.truncate(outer);
        self.chosen_by.truncate(chosen);
        let order = self.order(data, &export.order);
        let columns = self.columns(data, &export.columns).into_iter();
        let columns = columns.map(|(column, _)| column).collect();
        self.owners.heard.truncate(heard);
        self.forget_to(known);
        self.end_names(names);
        self.leave(around);
        self.who = viewers;
        let (lets, guard) = self.outside();
        self.exports.push(ir::Export {
            screen: self.screen,
            line: export.span.line,
            who: texts(&export.who),
            data: export.data.text.clone(),
            alias,
            filter: filter.map(|(f, _)| f),
            order,
            columns,
            lets,
            guard,
        });
        Some(ir::Node::Export(
            export.label.clone(),
            self.exports.len() - 1,
        ))
    }

    /// Whoever searches learns what the fields hold, so it is a use of them like showing them.
    fn search(&mut self, data: &'a Data, paths: &'a [Path]) -> Option<ir::Search> {
        let span = paths.first()?.first()?.span;
        if self.outer.is_some() {
            self.error(
                "E102",
                span,
                "A list inside another list cannot be searched.",
                "Put search on the outer list, or show the inner one on its own screen.",
            );
        }
        // Everyone who searches needs a drawing of their own, which strangers could ask for without end.
        if self.tree.screens[self.screen].anyone.is_some() {
            self.error(
                "E103",
                span,
                "A list on a screen for anyone cannot be searched.",
                "Remove search, or move the list to a screen for a role.",
            );
        }
        let columns = self.columns(data, paths);
        for (path, (_, base)) in paths.iter().zip(&columns) {
            if *base == Base::Bool {
                self.error(
                    "E101",
                    path.last()?.span,
                    "Yes and no cannot be searched for.",
                    "Search in a text, a number, a date or a time.",
                );
            }
        }
        self.searches.push(self.screen);
        Some(ir::Search {
            id: self.searches.len() - 1,
            columns: columns.into_iter().map(|(column, _)| column).collect(),
        })
    }

    /// Fields that are read from each record, directly or through links. Those with an error are left out.
    fn columns(&mut self, data: &'a Data, paths: &'a [Path]) -> Vec<(ir::Column, Base)> {
        let mut seen = HashSet::new();
        let mut columns = vec![];
        for path in paths {
            let names: Vec<_> = path.iter().map(|n| n.text.as_str()).collect();
            if !seen.insert(names.join(".")) {
                self.error(
                    "E106",
                    path[0].span,
                    format!("{} is there twice.", names.join(".")),
                    "Remove one of them.",
                );
            }
            columns.extend(self.column(data, path));
        }
        columns
    }

    fn column(&mut self, mut data: &'a Data, path: &'a Path) -> Option<(ir::Column, Base)> {
        let tree = self.tree;
        let mut value = ir::Expr::Item;
        let mut reads = vec![];
        let mut labels = vec![];
        for (index, name) in path.iter().enumerate() {
            let Some(field) = data.fields.iter().find(|f| f.name.text == name.text) else {
                self.error(
                    "E053",
                    name.span,
                    format!("{} has no field called {}.", data.name.text, name.text),
                    fields_hint(data),
                );
                return None;
            };
            let ty = self.read(data, field, name.span);
            let through = path[..index].iter().map(|n| n.text.clone()).collect();
            let record = self.here().map(|(id, _)| (id, through));
            self.see(&data.name.text, &name.text, record, name.span);
            reads.push((data.name.text.clone(), name.text.clone()));
            let label = field.label.clone();
            labels.push(label.unwrap_or_else(|| automatic_label(&name.text)));
            value = follow(ir::Expr::Field(Box::new(value), name.text.clone()), &ty);
            if index + 1 == path.len() {
                let column = ir::Column {
                    label: labels.join(": "),
                    reads,
                    value: worded(value, &ty),
                    decimal: matches!(ty.base, Base::Decimal(_)),
                };
                return self
                    .scalar(&ty.base, name.span)
                    .then_some((column, ty.base));
            }
            let Base::Record(next) = &ty.base else {
                self.error(
                    "E052",
                    path[index + 1].span,
                    format!("{} has no fields.", show(&ty.base)),
                    "Remove the dot and the field name.",
                );
                return None;
            };
            data = tree.data.iter().find(|d| d.name.text == *next)?;
        }
        None
    }

    fn order(&mut self, data: &Data, order: &'a [(Name, bool)]) -> Vec<ir::Order> {
        self.unique(order.iter().map(|(field, _)| field));
        let mut lowered = vec![];
        for (field, down) in order {
            let Some(by) = data.fields.iter().find(|f| f.name.text == field.text) else {
                self.error(
                    "E053",
                    field.span,
                    format!("{} has no field called {}.", data.name.text, field.text),
                    fields_hint(data),
                );
                continue;
            };
            self.read(data, by, field.span);
            self.see(&data.name.text, &by.name.text, self.here(), field.span);
            if by.ty.base == Base::Person {
                self.error(
                    "E096",
                    field.span,
                    "A list cannot be sorted by a person.",
                    "Sort by another field.",
                );
            }
            if by.ty.base == Base::Choices {
                self.error(
                    "E204",
                    field.span,
                    "A list cannot be sorted by Choices.",
                    "Sort by another field.",
                );
            }
            if matches!(by.ty.base, Base::Record(_) | Base::File | Base::Image) {
                self.scalar(&by.ty.base, field.span);
            }
            lowered.push(ir::Order {
                field: field.text.clone(),
                down: *down,
                text: by.ty.base == Base::Text,
            });
        }
        lowered
    }

    /// Everyone who sees the way to a screen must be let in there.
    fn leads(&mut self, to: &Name) {
        let tree = self.tree;
        let from = &tree.screens[self.screen];
        let who = match (
            &tree.space,
            tree.screens
                .iter()
                .find(|s| s.name.text == to.text && !s.api),
        ) {
            (_, Some(screen)) if screen.name.text == from.name.text => {
                return self.error(
                    "E075",
                    to.span,
                    "The screen leads to itself.",
                    "Name another screen, or remove the line.",
                );
            }
            (_, Some(screen)) if screen.anyone.is_some() || tree.roles.is_empty() => return,
            (_, Some(screen)) => {
                let purpose = screen.purpose.as_ref();
                let purpose =
                    purpose.and_then(|n| tree.purposes.iter().find(|p| p.name.text == n.text));
                texts(purpose.map_or(&screen.who, |p| &p.who))
            }
            (Some(space), None) if to.text == "codes" => vec![space.role.text.clone()],
            _ => {
                let screens = tree.screens.iter().filter(|s| !s.api);
                let names: Vec<_> = screens.map(|s| s.name.text.as_str()).collect();
                return self.error(
                    "E075",
                    to.span,
                    format!("There is no screen called {}.", to.text),
                    format!("The screens are: {}.", names.join(", ")),
                );
            }
        };
        let shut = self.who.iter().find(|role| !who.contains(role)).cloned();
        if let Some(role) = shut.filter(|_| from.anyone.is_none()) {
            self.error(
                "E075",
                to.span,
                format!("{role} sees this but cannot open {}.", to.text),
                "Lead to a screen for everyone here, or put this on a screen for fewer roles.",
            );
        } else if from.anyone.is_some() {
            self.error(
                "E075",
                to.span,
                format!("Someone without a login cannot open {}.", to.text),
                "Lead to a screen for anyone.",
            );
        }
    }

    /// Anyone may send a record in. Nothing that is already there may show through it.
    fn sent_by_anyone(&mut self, data: &Data, span: Span) {
        for field in &data.fields {
            if field.default.as_ref().is_some_and(owners::is_me) && field.ty.base == Base::Person {
                self.error(
                    "E095",
                    span,
                    format!("Someone without a login cannot be {}.", field.name.text),
                    "Collect into data of its own, and let a role move each on with add and remove.",
                );
            } else if field.default.is_some() {
                continue;
            }
            if matches!(field.ty.base, Base::Record(_) | Base::Person) && field.default.is_none() {
                self.error(
                    "E074",
                    span,
                    format!("Someone without a login cannot choose {}.", field.name.text),
                    "Write = none, or remove the field.",
                );
            }
        }
        let rules = self.rules.iter();
        let others = rules.filter(|r| r.data == data.name.text && !r.watched.is_empty());
        let mut telling = others.filter_map(|rule| {
            // Also what is not protected can be only for those that `seen by` names.
            let hidden = |id: &&FieldId| self.is_protected(id) || self.kept_from_some(id);
            if let Some((_, field)) = rule.reads.iter().find(hidden) {
                return Some((field.clone(), rule.line));
            }
            let mut all = rule.watched.iter();
            let secret = all.find(|d| **d != data.name.text && self.unseen(d))?;
            Some((secret.clone(), rule.line))
        });
        if let Some((field, line)) = telling.next() {
            self.error(
                "E074",
                span,
                format!(
                    "The rule on line {line} would tell anyone about {field} in other records."
                ),
                "Remove the rule. Whoever reads what was sent can see doubles.",
            );
        }
    }

    /// Someone who has not logged in can send a form, but never change what is there.
    fn only_read(&mut self, span: Span) {
        if self.tree.screens[self.screen].anyone.is_some() {
            self.error(
                "E029",
                span,
                "A screen for anyone can only be read.",
                "Move it to a screen for a role.",
            );
        }
    }

    pub(super) fn depth(&self) -> Depth {
        usize::from(self.level.is_some()) + usize::from(self.outer.is_some())
    }

    pub(super) fn button_who(&mut self, who: &[Name]) {
        self.unique(who.iter());
        for role in who {
            if !self.who.contains(&role.text) {
                self.error(
                    "E027",
                    role.span,
                    format!("{} does not see this screen.", role.text),
                    format!("The screen is for: {}.", self.who.join(", ")),
                );
            }
        }
        if !who.is_empty() && who.len() >= self.who.len() {
            self.error(
                "S035",
                who[0].span,
                "Everyone who sees the screen can use the button.",
                "Remove who from the button.",
            );
        }
    }

    /// The person sees the records that can be chosen.
    pub(super) fn watch_choices(&mut self, data: &str, field: &Field, span: Span) {
        self.choose(data, field, span);
        if let Base::Record(target) = &field.ty.base {
            self.watched.insert((self.screen, target.clone()));
            let id = (data.to_string(), field.name.text.clone());
            self.choosable.insert(id.clone());
            let also = self.choice_watch.get(&id).into_iter().flatten();
            self.watched.extend(also.map(|d| (self.screen, d.clone())));
        }
    }

    /// Asking shows the current value and stores the new one, so it is a use of the field.
    pub(super) fn asks(&mut self, asks: &'a [Name], span: Span) {
        self.unique(asks.iter());
        let Some(data) = self.item else {
            if !asks.is_empty() {
                self.error(
                    "E036",
                    span,
                    "There is no record to change here.",
                    "Use asks in a button inside a list.",
                );
            }
            return;
        };
        for name in asks {
            self.touch_rules(&data.name.text, &name.text, name.span);
            let id = (data.name.text.clone(), name.text.clone());
            self.changed.insert(id.clone());
            self.filled.insert(id.clone());
            self.reassigned.insert(id.clone());
            let reads = self.choice_reads.get(&id).cloned();
            self.touch_all(reads.unwrap_or_default(), name.span);
            // A record that is no longer there to choose stops the button.
            let decides = self.choice_sources.get(&id).into_iter().flatten();
            let decided = decides
                .into_iter()
                .any(|s| *s == flow::me() || self.is_protected(s));
            self.may_stop(decided);
            let found = data.fields.iter().find(|f| f.name.text == name.text);
            if let Some(field) = found.filter(|f| f.made) {
                self.given_by_line(field, name.span);
                continue;
            }
            if let Some(field) = found {
                self.step_asked(data, field, name.span);
                self.watch_choices(&data.name.text, field, name.span);
                self.see_asked(data, field, name.span);
                self.may_change(data, self.here(), name.span, "change");
                self.give(data, field, self.here(), &[], name.span);
                self.moved(data, field);
            }
            if found.is_some_and(|f| f.ty.personal) {
                self.touch(&data.name.text, &name.text, name.span);
            }
            if self.asked_on_receipt(&id, name.span) {
                continue;
            }
            match found {
                Some(field) if field.ty.personal => {
                    let sources = self.decided_by(Some(self.depth()));
                    if self.led() && !sources.is_empty() {
                        self.writes.push(Write {
                            target: id,
                            span: name.span,
                            asked: Some(sources),
                            added: false,
                        });
                    }
                }
                Some(_) if self.led() => {
                    self.indirect(name.span, &format!("changes {}", name.text));
                }
                Some(_) => {}
                None => self.error(
                    "E053",
                    name.span,
                    format!("{} has no field called {}.", data.name.text, name.text),
                    fields_hint(data),
                ),
            }
        }
    }
}

fn removes(stmts: &[ir::Stmt]) -> bool {
    stmts.iter().any(|s| match s {
        ir::Stmt::Remove | ir::Stmt::RemoveAll { .. } => true,
        ir::Stmt::Change { body, .. } => removes(body),
        ir::Stmt::If(_, then, other) => removes(then) || removes(other),
        _ => false,
    })
}
