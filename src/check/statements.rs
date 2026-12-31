//! What buttons and functions do.
use super::*;

/// Two are enough to pair records with each other. Each level multiplies the work.
const MAX_CHANGES: usize = 2;

impl<'a> Checker<'a> {
    /// `keep` is the number of variables that outlive the block.
    pub(super) fn block(&mut self, stmts: &'a [Stmt], keep: usize) -> (Vec<ir::Stmt>, bool) {
        let mut out = vec![];
        let mut returned = false;
        for stmt in stmts {
            let span = match stmt {
                Stmt::Send(n, _) | Stmt::Let(n, _) | Stmt::Assign(n, _) => n.span,
                Stmt::Call(e) => e.span,
                Stmt::Remove(s) | Stmt::Return(s, _) | Stmt::Add { span: s, .. } => *s,
                Stmt::Change(many, _) | Stmt::RemoveAll(many) => many.data.span,
                Stmt::If(i) => i.span,
            };
            if returned {
                self.error("S012", span, "Code after return never runs.", "Remove it.");
                break;
            }
            self.lines.push(span.line);
            let (lowered, returns) = self.stmt(stmt);
            out.extend(lowered);
            returned = returns;
        }
        self.forget(keep);
        (out, returned)
    }

    pub(super) fn forget(&mut self, keep: usize) {
        for var in self.vars.split_off(keep) {
            if !var.used {
                self.error(
                    "S010",
                    var.span,
                    format!("{} is never used.", var.name),
                    "Remove what is not needed.",
                );
            }
        }
    }

    pub(super) fn stmt(&mut self, stmt: &'a Stmt) -> (Option<ir::Stmt>, bool) {
        let lowered = match stmt {
            Stmt::Let(name, value) => {
                // What the value depends on counts wherever the name is used.
                let earlier = std::mem::take(&mut self.button_reads);
                let typed = self.expr(value);
                let reads = std::mem::replace(&mut self.button_reads, earlier);
                self.button_reads.extend(reads.iter().cloned());
                let term = self.term(value);
                let ty = typed
                    .as_ref()
                    .map_or(public(Base::Nothing), |(_, t)| t.clone());
                if typed.is_some() && ty.base == Base::Nothing {
                    self.error(
                        "E034",
                        value.span,
                        "There is no value to store.",
                        "Call the function without let.",
                    );
                }
                let slot = self.declare(name, ty);
                if let Some(var) = self.vars.last_mut() {
                    var.reads = reads.into_iter().collect();
                    var.term = term;
                }
                typed.map(|(e, _)| ir::Stmt::Let(slot, e))
            }
            Stmt::Assign(name, value) => self.assign(name, value),
            Stmt::Remove(span) => {
                if self.many > 0 {
                    self.error(
                        "E035",
                        *span,
                        "A change to many records cannot remove them.",
                        "Write remove, the name of the data and where on its own line.",
                    );
                } else if self.item.is_none() || self.place != Place::Action {
                    self.error(
                        "E035",
                        *span,
                        "There is no record to remove here.",
                        "Use remove in a button inside a list.",
                    );
                } else if self.decided {
                    self.indirect(*span, "removes a record");
                }
                if let Some(data) = self.item {
                    self.may_change(data, self.here(), *span, "remove");
                    self.goes(data, *span);
                    self.removes(data, *span);
                    let own = Some(self.depth());
                    self.pressed(&data.name.text, *span, "removed", own);
                    self.removable.insert(data.name.text.clone());
                }
                Some(ir::Stmt::Remove)
            }
            Stmt::Change(many, body) => self.change(many, Some(body)),
            Stmt::RemoveAll(many) => self.change(many, None),
            Stmt::Send(name, values) => self.send(name, values),
            Stmt::Add { span, data, values } => self.add(data, values, *span),
            Stmt::Return(span, value) => return (self.ret(*span, value.as_ref()), true),
            Stmt::Call(call) => self.call_stmt(call),
            Stmt::If(branch) => {
                let cond = self.condition(&branch.cond);
                let personal = cond.as_ref().is_some_and(|(_, p)| *p);
                let before = self.raised;
                let decided = self.decided;
                self.raise(personal, branch.span);
                self.decided |= personal;
                let keep = self.vars.len();
                let ((then, a), (other, b)) = self.either(
                    &branch.cond,
                    |c| {
                        let known = c.learn(Some(&branch.cond));
                        let supposed = c.suppose(Some(&branch.cond), true);
                        let then = c.block(&branch.then, keep);
                        c.unsuppose(supposed);
                        c.forget_to(known);
                        then
                    },
                    |c| {
                        let supposed = c.suppose(Some(&branch.cond), false);
                        let other = match &branch.other {
                            Some(body) => c.block(body, keep),
                            None => (vec![], false),
                        };
                        c.unsuppose(supposed);
                        other
                    },
                );
                // If a branch can end the function, the rest of the code reveals the condition too.
                let exits =
                    has_return(&branch.then) || branch.other.as_deref().is_some_and(has_return);
                self.raised = before || (self.raised && exits);
                self.decided = decided;
                return (cond.map(|(c, _)| ir::Stmt::If(c, then, other)), a && b);
            }
        };
        (lowered, false)
    }

    pub(super) fn assign(&mut self, name: &'a Name, value: &'a Expr) -> Option<ir::Stmt> {
        let data = self.item.filter(|_| self.place == Place::Action);
        let found =
            data.and_then(|d| Some((d, d.fields.iter().find(|f| f.name.text == name.text)?)));
        let typed = self.given(found.map(|f| f.1), value);
        if let Some((_, field)) = found.filter(|(_, f)| f.made) {
            self.given_by_line(field, name.span);
            return None;
        }
        let Some((data, field)) = found else {
            self.error(
                "E036",
                name.span,
                format!("{} cannot be changed here.", name.text),
                "Only fields can be changed, and only in a button inside a list.",
            );
            return None;
        };
        self.may_change(data, self.here(), name.span, "change");
        self.give(data, field, self.here(), &[], name.span);
        self.moved(field);
        let id = (data.name.text.clone(), field.name.text.clone());
        self.reassigned.insert(id);
        let lowered = self.store(data, field, name, value, typed)?;
        let from = self.step(data, field, value);
        let behind = data.behind(&self.tree.data);
        let line = behind
            .iter()
            .any(|(d, f)| d.name.text == data.name.text && f.name.text == field.name.text);
        Some(ir::Stmt::Assign {
            field: name.text.clone(),
            value: lowered,
            from,
            now: line || field.steps.is_some(),
        })
    }

    /// The same change to many records, or removal when there is no body.
    pub(super) fn change(&mut self, many: &'a Many, body: Option<&'a [Stmt]>) -> Option<ir::Stmt> {
        let span = many.data.span;
        if self.many >= MAX_CHANGES || self.place != Place::Action {
            self.error(
                "E068",
                span,
                "Many records can only be changed in a button, at most two changes deep.",
                "Move it to a button, after or before other changes.",
            );
            return None;
        }
        let data = self.find_data(&many.data)?;
        self.clash(data, span);
        let outer = self.enter(data);
        let names = self.aliases.len();
        let alias = self.name_record(many.alias.as_ref(), data);
        let known = self.learn(many.filter.as_ref());
        // Inside, another change to the same data can reach the records that are still to come.
        let again = body.is_some_and(|b| changes(b, &data.name.text));
        let supposed = self.suppose(many.filter.as_ref().filter(|_| !again), true);
        let stepped = self.stepped();
        self.many += 1;
        let earlier = std::mem::take(&mut self.button_reads);
        let thinned = self.thinned_reads(&data.name.text);
        let cond = many.filter.as_ref().map(|f| self.condition(f));
        let sources = std::mem::replace(&mut self.button_reads, earlier);
        self.button_reads.extend(sources.iter().cloned());
        let before = self.raised;
        let decided = self.decided;
        let mut filter = None;
        let mut protected = thinned;
        self.raise(thinned, span);
        if let Some(Some((cond, personal))) = cond {
            self.raise(personal, span);
            protected |= personal;
            filter = Some(cond);
        }
        let name = data.name.text.clone();
        let lowered = if let Some(body) = body {
            self.will_move(&name, body);
            self.decided |= protected;
            let keep = self.vars.len();
            let (body, _) = self.block(body, keep);
            ir::Stmt::Change {
                data: name,
                alias,
                filter,
                body,
            }
        } else {
            if self.decided {
                self.indirect(span, "removes records");
            }
            self.may_change(data, self.here(), span, "remove");
            self.goes(data, span);
            self.removes(data, span);
            self.pressed(&name, span, "removed", None);
            self.removable.insert(name.clone());
            if protected && sources.is_empty() {
                // Only who pressed the button decides, and no purpose covers that.
                self.indirect(span, "removes records");
            } else if protected {
                self.removals.push(Removal {
                    data: name.clone(),
                    sources,
                    span,
                    what: "removed",
                });
            }
            ir::Stmt::RemoveAll {
                data: name,
                alias,
                filter,
            }
        };
        self.raised = before;
        self.decided = decided;
        self.many -= 1;
        self.end_names(names);
        self.unsuppose(supposed);
        self.forget_to(known);
        self.leave(outer);
        self.aside(stepped);
        Some(lowered)
    }

    /// Whether something can be removed reveals if other records point to it.
    pub(super) fn removes(&mut self, data: &Data, span: Span) {
        for other in &self.tree.data {
            for field in &other.fields {
                if field.ty.base != Base::Record(data.name.text.clone()) {
                    continue;
                }
                self.why = format!(
                    " Removing tells whether any {} points to the record.",
                    other.name.text
                );
                // Something protected decides which of them are left, and so whether this one can go.
                if let Some(sources) = self.thinned.get(&other.name.text).cloned() {
                    self.may_stop(true);
                    for (_, source) in sources.iter().filter(|(d, _)| *d == other.name.text) {
                        self.points_here(&other.name.text, source, span);
                    }
                    self.touch_all(sources, span);
                }
                self.points_here(&other.name.text, &field.name.text, span);
                self.why.clear();
                if field.ty.personal {
                    self.why = format!(
                        " Removing tells whether any {} points to the record.",
                        other.name.text
                    );
                    self.may_stop(true);
                    self.touch(&other.name.text, &field.name.text, span);
                    self.why.clear();
                }
            }
        }
    }

    pub(super) fn add(
        &mut self,
        name: &'a Name,
        values: &'a [(Name, Expr)],
        span: Span,
    ) -> Option<ir::Stmt> {
        if self.place != Place::Action {
            self.error(
                "E068",
                span,
                "Records can only be added in a button.",
                "Move it to a button, or use a form.",
            );
            return None;
        }
        let data = self.find_data(name)?;
        self.not_the_space(name);
        self.unique(values.iter().map(|(name, _)| name));
        if self.decided {
            self.indirect(span, "adds a record");
        }
        self.pressed(&name.text, span, "added", None);
        let mut lowered = vec![];
        let (writes, gifts) = (self.writes.len(), self.owners.gifts());
        for (field, value) in values {
            let found = data.fields.iter().find(|f| f.name.text == field.text);
            let typed = self.given(found, value);
            let Some(found) = found else {
                self.error(
                    "E053",
                    field.span,
                    format!("{} has no field called {}.", data.name.text, field.text),
                    fields_hint(data),
                );
                continue;
            };
            if found.made {
                self.given_by_line(found, field.span);
                continue;
            }
            self.starts(found, value);
            if let Some(value) = self.store(data, found, field, value, typed) {
                lowered.push((field.text.clone(), value));
            }
        }
        let given = |f: &Field| values.iter().any(|(name, _)| name.text == f.name.text);
        let made = Some((self.owners.record(), vec![]));
        let values_in = values.iter().map(|(name, value)| (&name.text, value));
        let filled = data.fields.iter().filter(|f| !given(f));
        let filled = filled.filter_map(|f| Some((&f.name.text, f.default.as_ref()?)));
        let parts: Vec<_> = values_in
            .chain(filled)
            .filter_map(|(name, value)| Some((name.clone(), self.term(value)?)))
            .collect();
        for field in data.fields.iter().filter(|f| !f.made) {
            self.give(data, field, made.clone(), &parts, span);
            self.touch_rules(&data.name.text, &field.name.text, span);
            if field.default.is_none() && !field.optional && !given(field) {
                self.error(
                    "E069",
                    span,
                    format!("The new {} has no {}.", data.name.text, field.name.text),
                    format!("Write {} = and a value.", field.name.text),
                );
            }
        }
        for write in &mut self.writes[writes..] {
            write.added = true;
        }
        self.owners.added(gifts);
        Some(ir::Stmt::Add(name.text.clone(), lowered))
    }

    /// A value for a field, which can be none.
    pub(super) fn given(&mut self, field: Option<&'a Field>, value: &'a Expr) -> Typed {
        match field {
            Some(field) if none(value) => self.missing(field, value.span),
            Some(field) => as_person(&field.ty.base, value, self.expr(value)),
            None => self.expr(value),
        }
    }

    pub(super) fn missing(&mut self, field: &Field, span: Span) -> Typed {
        let empty = empty(&field.ty.base).filter(|_| field.optional);
        if empty.is_none() {
            self.error(
                "E070",
                span,
                format!("{} cannot be none.", field.name.text),
                "Only an optional Date, Time or link can. Write \"\" for an empty text.",
            );
        }
        Some((empty?, public(field.ty.base.clone())))
    }

    /// Checks one value on its way into a field.
    pub(super) fn store(
        &mut self,
        data: &'a Data,
        field: &'a Field,
        name: &'a Name,
        value: &'a Expr,
        typed: Typed,
    ) -> Option<ir::Expr> {
        let (lowered, ty) = typed?;
        if !self.same(&field.ty.base, &ty.base, value.span) {
            return None;
        }
        if !field.choices.is_empty() {
            let choices = &field.choices;
            if field.ty.base == Base::Text && matches!(value.kind, ExprKind::Text(_)) {
                self.among(choices, &name.text, value);
            } else if self.named(value).is_none_or(|f| f.choices != *choices) {
                self.error(
                    "E063",
                    value.span,
                    format!("{} can only get one of its choices.", name.text),
                    format!("Write one of them directly: {}.", choices.join(", ")),
                );
            }
        }
        // A text that is put together can become too long. One from a field is as long as it may be.
        let written = matches!(value.kind, ExprKind::Text(_));
        if ty.base == Base::Text && !written && self.named(value).is_none() {
            self.may_stop(ty.personal);
        }
        let id = (data.name.text.clone(), name.text.clone());
        if !none(value) {
            self.filled.insert(id.clone());
        }
        self.changed.insert(id);
        self.touch_rules(&data.name.text, &name.text, name.span);
        let lowered = match &ty.base {
            Base::Record(_) => identity(lowered),
            _ => lowered,
        };
        if field.ty.personal {
            self.touch(&data.name.text, &name.text, name.span);
            if ty.personal || self.led() {
                self.writes.push(Write {
                    asked: None,
                    added: false,
                    target: (data.name.text.clone(), name.text.clone()),
                    span: name.span,
                });
            }
        } else if ty.personal {
            self.error(
                "P002",
                value.span,
                format!(
                    "A protected value is stored in {}, which is open.",
                    name.text
                ),
                format!(
                    "Make the field personal {} or use mask(...).",
                    show(&field.ty.base)
                ),
            );
        } else if self.led() {
            self.indirect(name.span, &format!("changes {}", name.text));
        }
        Some(lowered)
    }

    pub(super) fn ret(&mut self, span: Span, value: Option<&'a Expr>) -> Option<ir::Stmt> {
        let typed = value.map(|v| self.expr(v));
        let Place::Func(index) = self.place else {
            self.error(
                "E037",
                span,
                "return only works in a function.",
                "Remove the line.",
            );
            return None;
        };
        let func = &self.tree.funcs[index];
        let want = &func.result;
        match typed {
            None => {
                self.same(&want.base, &Base::Nothing, span);
                Some(ir::Stmt::Return(None))
            }
            Some(typed) => {
                let (lowered, ty) = typed?;
                if self.same(&want.base, &ty.base, span)
                    && !want.personal
                    && (ty.personal || self.raised)
                {
                    let what = if ty.personal {
                        "returns a protected value"
                    } else {
                        "chooses its answer by a protected value"
                    };
                    self.error(
                        "P004",
                        span,
                        format!("{} {what} but does not say so.", func.name.text),
                        format!("Write -> personal {} or use mask(...).", show(&want.base)),
                    );
                }
                Some(ir::Stmt::Return(Some(lowered)))
            }
        }
    }

    pub(super) fn call_stmt(&mut self, call: &'a Expr) -> Option<ir::Stmt> {
        let ExprKind::Call(name, args) = &call.kind else {
            unreachable!("the parser only lets calls through")
        };
        if name.text != "log" {
            let (lowered, ty) = self.expr(call)?;
            if ty.base != Base::Nothing && !self.logs(name) {
                self.error(
                    "S013",
                    call.span,
                    "The result is not used.",
                    "Remove the call.",
                );
            }
            return Some(ir::Stmt::Call(lowered));
        }
        let [arg] = args.as_slice() else {
            self.error(
                "E040",
                call.span,
                "log takes exactly one value.",
                "Write for example log(title).",
            );
            return None;
        };
        let typed = self.expr(arg);
        if let Place::Func(index) = self.place
            && !self.tree.funcs[index].logs
        {
            self.error(
                "E041",
                call.span,
                format!(
                    "{} logs but does not say so.",
                    self.tree.funcs[index].name.text
                ),
                "Add uses log before the opening brace of the function.",
            );
        }
        let (lowered, ty) = typed?;
        if !self.scalar(&ty.base, arg.span) {
            return None;
        }
        self.contract.logs.push(call.span.line);
        if ty.personal || self.raised || self.gone.is_some() {
            if self.may_log() {
                self.logged(call.span);
            } else if ty.personal {
                self.error(
                    "P001",
                    arg.span,
                    "A protected value is sent to the log.",
                    "Wrap it in mask(...). If the log really needs it, a person can write \"to log\" in the purpose.",
                );
            } else {
                self.indirect(call.span, "logs");
            }
        } else if self.place == Place::Action {
            self.told.push((call.span, Told::Log("logs".into())));
        }
        Some(ir::Stmt::Log(worded(lowered, &ty)))
    }
}

/// Whether a change to records of this kind is among them.
fn changes(stmts: &[Stmt], data: &str) -> bool {
    stmts.iter().any(|s| match s {
        Stmt::Change(many, body) => many.data.text == data || changes(body, data),
        Stmt::If(branch) => {
            let other = branch.other.as_deref();
            changes(&branch.then, data) || other.is_some_and(|b| changes(b, data))
        }
        _ => false,
    })
}
