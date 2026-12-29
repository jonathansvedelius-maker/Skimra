//! Values: their type, and whether they are protected.
use super::*;

/// What can be read from a date. `week` is the Monday of the week and not a number: a number would
/// mix up the weeks of different years, and would come out wrong around New Year.
const DATE_PARTS: [&str; 4] = ["year", "month", "weekday", "week"];

impl<'a> Checker<'a> {
    /// Stops a written-out text that is not one of the choices, which is almost always a typo.
    pub(super) fn among(&mut self, choices: &[String], field: &str, value: &Expr) {
        if let ExprKind::Text(text) = &value.kind
            && !choices.contains(text)
        {
            self.error(
                "E063",
                value.span,
                format!("{field} can never be \"{text}\"."),
                format!("The choices are: {}.", choices.join(", ")),
            );
        }
    }

    /// The field that an expression names directly, if any.
    pub(super) fn named(&self, expr: &Expr) -> Option<&'a Field> {
        let tree = self.tree;
        let (data, field) = match &expr.kind {
            ExprKind::Name(name) if !self.vars.iter().any(|v| v.name == *name) => {
                (self.item?, name)
            }
            ExprKind::Field(record, field) => {
                let ExprKind::Name(name) = &record.kind else {
                    return None;
                };
                let data = match self.vars.iter().find(|v| v.name == *name) {
                    Some(var) => match &var.ty.base {
                        Base::Record(data) => tree.data.iter().find(|d| d.name.text == *data)?,
                        _ => return None,
                    },
                    None if name == "it" => self.item?,
                    None => self.aliases.iter().find(|a| a.name == *name)?.data,
                };
                (data, &field.text)
            }
            _ => return None,
        };
        data.fields.iter().find(|f| f.name.text == *field)
    }

    pub(super) fn same(&mut self, want: &Base, got: &Base, span: Span) -> bool {
        if want != got {
            let hint = match (want, got) {
                (Base::Decimal(n), Base::Decimal(_)) => {
                    format!("Change the value or use round(value, {n}) so that the decimals match.")
                }
                _ => "Change the value or the type so that they match.".into(),
            };
            self.error(
                "E050",
                span,
                format!("Expected {} but the value is {}.", show(want), show(got)),
                hint,
            );
        }
        want == got
    }

    pub(super) fn scalar(&mut self, base: &Base, span: Span) -> bool {
        if matches!(base, Base::Image | Base::File) {
            self.error(
                "E221",
                span,
                "Files cannot be exported, sent, searched or sorted.",
                "Choose a text field instead.",
            );
            return false;
        }
        let ok = matches!(
            base,
            Base::Text
                | Base::Bool
                | Base::Int
                | Base::Decimal(_)
                | Base::Date
                | Base::Time
                | Base::Choices
                | Base::Person
        );
        if !ok {
            self.error(
                "E051",
                span,
                format!("{} cannot be used as a single value.", show(base)),
                "Choose a field, for example it.title.",
            );
        }
        ok
    }

    pub(super) fn condition(&mut self, cond: &'a Expr) -> Option<(ir::Expr, bool)> {
        let before = std::mem::replace(&mut self.in_condition, true);
        let outer = std::mem::take(&mut self.shaky);
        let typed = self.expr(cond);
        self.in_condition = before;
        // What is there only when the condition can be worked out tells that it could.
        let shaky = self.shaky;
        self.shaky |= outer;
        let (lowered, ty) = typed?;
        self.same(&Base::Bool, &ty.base, cond.span)
            .then_some((lowered, ty.personal || shaky))
    }

    pub(super) fn expr(&mut self, expr: &'a Expr) -> Typed {
        let (e, ty) = self.with_file(expr)?;
        if matches!(ty.base, Base::File | Base::Image) {
            self.error("E221",expr.span,"A file cannot be used as a value.","Use image or file on the record, or test photo == none. Files cannot be exported or sent.");
            return None;
        }
        Some((e, ty))
    }
    pub(super) fn with_file(&mut self, expr: &'a Expr) -> Typed {
        let span = expr.span;
        Some(match &expr.kind {
            ExprKind::Text(t) => (ir::Expr::Text(t.clone()), public(Base::Text)),
            ExprKind::Int(n) => (ir::Expr::Int(*n), public(Base::Int)),
            ExprKind::Decimal(v, s) => (ir::Expr::Decimal(*v, *s), public(Base::Decimal(*s))),
            ExprKind::Bool(b) => (ir::Expr::Bool(*b), public(Base::Bool)),
            ExprKind::Date(d) => (ir::Expr::Text(d.clone()), public(Base::Date)),
            ExprKind::Time(t) => (ir::Expr::Text(t.clone()), public(Base::Time)),
            ExprKind::Join(parts) => return self.join(parts, span),
            ExprKind::Fold {
                kind,
                data,
                value,
                filter,
                other,
            } => {
                return self.fold(
                    *kind,
                    data,
                    value.as_deref(),
                    filter.as_deref(),
                    other.as_deref(),
                    span,
                );
            }
            ExprKind::Share(op, left, right, other) => {
                let (a, ta) = self.expr(left)?;
                let (b, tb) = self.expr(right)?;
                let (c, tc) = self.expr(other)?;
                let personal = ta.personal || tb.personal || tc.personal;
                if *op == Op::Div && matches!(ta.base, Base::Decimal(_)) {
                    if !self.same(&Base::Int, &tb.base, right.span)
                        || !self.same(&ta.base, &tc.base, other.span)
                    {
                        return None;
                    }
                    return Some((
                        ir::Expr::Rt("shareRound", vec![a, b, c]),
                        Ty {
                            base: ta.base,
                            personal,
                        },
                    ));
                }
                if !self.same(&Base::Int, &ta.base, left.span)
                    || !self.same(&Base::Int, &tb.base, right.span)
                    || !self.same(&Base::Int, &tc.base, other.span)
                {
                    return None;
                }
                let name = if *op == Op::Rem { "restShare" } else { "share" };
                (
                    ir::Expr::Rt(name, vec![a, b, c]),
                    Ty {
                        base: Base::Int,
                        personal,
                    },
                )
            }
            ExprKind::Name(name) => return self.name(name, span),
            ExprKind::Field(record, field) => {
                let (lowered, ty) = self.expr(record)?;
                let Base::Record(data) = &ty.base else {
                    self.error(
                        "E052",
                        field.span,
                        format!("{} has no fields.", show(&ty.base)),
                        "Remove the dot and the field name.",
                    );
                    return None;
                };
                let data = self.tree.data.iter().find(|d| d.name.text == *data)?;
                let Some(found) = data.fields.iter().find(|f| f.name.text == field.text) else {
                    self.error(
                        "E053",
                        field.span,
                        format!("{} has no field called {}.", data.name.text, field.text),
                        fields_hint(data),
                    );
                    return None;
                };
                let result = self.read(data, found, field.span);
                let from = self.term(record);
                self.see(&data.name.text, &field.text, from, field.span);
                (
                    follow(
                        ir::Expr::Field(Box::new(lowered), field.text.clone()),
                        &result,
                    ),
                    Ty {
                        personal: ty.personal || result.personal,
                        ..result
                    },
                )
            }
            ExprKind::Not(inner) => {
                let (lowered, ty) = self.expr(inner)?;
                if !self.same(&Base::Bool, &ty.base, inner.span) {
                    return None;
                }
                (ir::Expr::Not(Box::new(lowered)), ty)
            }
            ExprKind::Neg(inner) => {
                let (lowered, ty) = self.expr(inner)?;
                if !matches!(ty.base, Base::Int | Base::Decimal(_)) {
                    self.same(&Base::Int, &ty.base, inner.span);
                    return None;
                }
                self.may_stop(ty.personal);
                (ir::Expr::Neg(Box::new(lowered)), ty)
            }
            ExprKind::Bin(op, left, right) => {
                let before = self.mine;
                self.mine |= self.own.iter().any(|own| std::ptr::eq(*own, expr));
                let asked = self.ask(expr);
                let typed = self.binary(*op, left, right);
                self.asked(asked);
                self.mine = before;
                return typed;
            }
            ExprKind::Call(name, args) => return self.call(name, args, span),
        })
    }

    pub(super) fn join(&mut self, parts: &'a [Expr], span: Span) -> Typed {
        let mut lowered = vec![];
        let mut personal = false;
        let mut text = false;
        for part in parts {
            let (value, ty) = self.expr(part)?;
            if !self.scalar(&ty.base, part.span) {
                return None;
            }
            personal |= ty.personal;
            text = ty.base == Base::Text;
            lowered.push(worded(value, &ty));
        }
        if text && parts.len() == 1 {
            self.error(
                "S034",
                span,
                "The text only holds another text.",
                "Write the value without quotes and braces.",
            );
        }
        Some((
            ir::Expr::Rt("join", lowered),
            Ty {
                base: Base::Text,
                personal,
            },
        ))
    }

    pub(super) fn fold(
        &mut self,
        kind: FoldKind,
        name: &'a Name,
        value: Option<&'a Expr>,
        filter: Option<&'a Expr>,
        other: Option<&'a Expr>,
        span: Span,
    ) -> Typed {
        if let Place::Func(_) = self.place {
            self.error(
                "E059",
                span,
                "A function cannot read stored records.",
                "Count in the screen and pass the number to the function.",
            );
            return None;
        }
        let data = self.find_data(name)?;
        self.clash(data, span);
        self.listed.insert(name.text.clone());
        if self.place == Place::Rule {
            self.rule_watch.insert(name.text.clone());
        } else {
            self.watched.insert((self.screen, name.text.clone()));
        }
        let outer = self.enter(data);
        let known = self.learn(filter);
        let heard = self.owners.heard.len();
        self.see(&name.text, "", self.here(), span);
        let conditions = self.condition_reads.len();
        let chosen = self.chosen_by.len();
        // The rest runs once for each record that is left, and that can tell which ones they are.
        let raised = self.raised;
        self.raise(
            self.place != Place::Rule && self.thinned.contains_key(&name.text),
            span,
        );
        let cond = filter.map(|f| self.condition(f));
        self.raise(
            matches!(&cond, Some(Some((_, true)))),
            filter.map_or(span, |f| f.span),
        );
        let around = self.row.replace(&name.text);
        let found = value.map(|value| {
            let (lowered, ty) = self.expr(value)?;
            let allowed = match kind {
                FoldKind::Sum | FoldKind::Average => {
                    matches!(ty.base, Base::Int | Base::Decimal(_))
                }
                FoldKind::Least | FoldKind::Most => {
                    matches!(
                        ty.base,
                        Base::Int | Base::Decimal(_) | Base::Date | Base::Time
                    )
                }
                FoldKind::Count => false,
            };
            if !allowed {
                let what = match kind {
                    FoldKind::Least | FoldKind::Most => "Int, Decimal, Date or Time",
                    _ => "Int or Decimal",
                };
                self.error(
                    "E050",
                    value.span,
                    format!("Expected {what} but the value is {}.", show(&ty.base)),
                    "Choose a field of one of those types.",
                );
                return None;
            }
            Some((lowered, ty))
        });
        self.row = around;
        self.raised = raised;
        self.forget_to(known);
        self.leave(outer);
        if self.place == Place::Render && !self.in_condition {
            self.owners.heard.truncate(heard);
        }
        // Inside a condition, what is counted decides the condition too.
        if !self.in_condition {
            self.condition_reads.truncate(conditions);
            self.chosen_by.truncate(chosen);
        }
        let mut personal = self.place != Place::Rule && self.thinned_reads(&name.text);
        let mut base = Base::Int;
        let mut lowered = None;
        if let Some(cond) = cond {
            let (cond, protected) = cond?;
            personal |= protected;
            lowered = Some(Box::new(cond));
        }
        let mut lowered_value = None;
        if let Some(found) = found {
            let (found, ty) = found?;
            personal |= ty.personal;
            base = ty.base;
            lowered_value = Some(Box::new(found));
        }
        let mut fallback = None;
        if let Some(other) = other {
            if none(other) && matches!(base, Base::Date | Base::Time) {
                fallback = empty(&base).map(Box::new);
            } else {
                // It is only computed when nothing is left, so that it is computed tells what is left.
                let before = self.raised;
                self.raise(personal, other.span);
                let typed = self.expr(other);
                self.raised = before;
                let (other_ir, other_ty) = typed?;
                if !self.same(&base, &other_ty.base, other.span) {
                    return None;
                }
                personal |= other_ty.personal;
                fallback = Some(Box::new(other_ir));
            }
        }
        // Only a sum can become too large. What each record computes has answered for itself.
        self.may_stop(personal && kind == FoldKind::Sum);
        let date = matches!(base, Base::Date | Base::Time);
        Some((
            ir::Expr::Fold {
                kind,
                data: name.text.clone(),
                value: lowered_value,
                filter: lowered,
                other: fallback,
                date,
            },
            Ty { base, personal },
        ))
    }

    pub(super) fn clash(&mut self, data: &Data, span: Span) {
        let mut fields = data.fields.iter();
        let clash = fields.find(|f| self.vars.iter().any(|v| v.name == f.name.text));
        if let Some(field) = clash {
            self.error(
                "E021",
                span,
                format!("{} is both a variable and a field here.", field.name.text),
                "Rename the variable, so it is always clear which one is meant.",
            );
        }
        let mut fields = data.fields.iter();
        let clash = fields.find(|f| self.aliases.iter().any(|a| a.name == f.name.text));
        if let Some(field) = clash {
            for alias in &mut self.aliases {
                alias.used = true;
            }
            self.error(
                "E021",
                span,
                format!(
                    "{} is both the name of a record and a field in {}.",
                    field.name.text, data.name.text
                ),
                "Change the name after as, so it is always clear which one is meant.",
            );
        }
    }

    /// Dates and times have their own rules: a missing one is neither before nor after another.
    pub(super) fn dates(
        &mut self,
        op: Op,
        left: &Base,
        a: ir::Expr,
        b: ir::Expr,
        right: &Base,
        span: Span,
    ) -> Typed {
        let date = *left == Base::Date;
        let (move_, between) = if date {
            ("later", "days")
        } else {
            ("clock", "minutes")
        };
        let (name, args, base) = match (op, right) {
            (Op::Add, Base::Int) => (move_, vec![a, b], left.clone()),
            (Op::Sub, Base::Int) => (move_, vec![a, ir::Expr::Neg(Box::new(b))], left.clone()),
            (Op::Sub, _) if left == right => (between, vec![a, b], Base::Int),
            (Op::Lt, _) if left == right => ("before", vec![a, b], Base::Bool),
            (Op::Gt, _) if left == right => ("before", vec![b, a], Base::Bool),
            (Op::Le, _) if left == right => ("until", vec![a, b], Base::Bool),
            (Op::Ge, _) if left == right => ("until", vec![b, a], Base::Bool),
            _ => {
                self.error(
                    "E050",
                    span,
                    format!(
                        "A {} cannot be combined with {} this way.",
                        show(left),
                        show(right)
                    ),
                    if date {
                        "Add or subtract whole days, or compare with another Date."
                    } else {
                        "Add or subtract whole minutes, or compare with another Time."
                    },
                );
                return None;
            }
        };
        Some((ir::Expr::Rt(name, args), public(base)))
    }

    pub(super) fn read(&mut self, data: &Data, field: &Field, span: Span) -> Ty {
        if field.made {
            return self.read_line(data, field, span);
        }
        let id = (data.name.text.clone(), field.name.text.clone());
        self.read.insert(id.clone());
        match self.place {
            Place::Rule => {
                self.rule_reads.insert(id);
            }
            Place::Func(index) => {
                self.func_reads[index].insert(id);
            }
            _ => {}
        }
        if field.ty.personal {
            self.note([(data.name.text.clone(), field.name.text.clone())]);
            self.touch(&data.name.text, &field.name.text, span);
        }
        field.ty.clone()
    }

    pub(super) fn name(&mut self, name: &str, span: Span) -> Typed {
        if self.row == Some(name)
            && let Some(data) = self.item.filter(|d| d.name.text == name)
        {
            return Some((ir::Expr::Item, public(Base::Record(data.name.text.clone()))));
        }
        if let Some(var) = self.vars.iter_mut().find(|v| v.name == name) {
            var.used = true;
            // A broken value is already reported, so do not repeat the error here.
            let value =
                (var.ty.base != Base::Nothing).then(|| (ir::Expr::Local(var.slot), var.ty.clone()));
            let (reads, heard) = (var.reads.clone(), var.heard.clone());
            // A let on the screen is computed again when the button is pressed, and what was only shown as too
            // large there stops it now.
            let shown = self.lets.iter().any(|(slot, _, _)| *slot == var.slot);
            let pressed = self.place == Place::Action && var.ty.personal;
            let personal = var.shaky || pressed;
            // Protected without a field behind it: it comes from `me`.
            if reads.is_empty() && var.ty.personal {
                self.note_me();
            }
            self.note(reads);
            // Any other name has its value already.
            if shown {
                self.may_stop(personal);
            }
            if self.in_condition || self.place == Place::Action {
                self.owners.heard.extend(heard);
            }
            return value;
        }
        if name == "none" {
            self.error(
                "E070",
                span,
                "none has no meaning here.",
                "Compare a Date, a Time or a link with it using == or !=, or store it in an optional field.",
            );
            return None;
        }
        if name == "today" {
            return Some((ir::Expr::Rt("today", vec![]), public(Base::Date)));
        }
        if name == "now" {
            return Some((ir::Expr::Rt("now", vec![]), public(Base::Time)));
        }
        if name == "me" {
            if self.tree.roles.is_empty() {
                self.error(
                    "E058",
                    span,
                    "Nobody is logged in, so there is no me.",
                    "Add roles at the top of the file to require login.",
                );
                return None;
            }
            if self.tree.space.is_some() {
                self.error(
                    "E058",
                    span,
                    "People come by a link here, so there is no me.",
                    "Use a field that the person fills in.",
                );
                return None;
            }
            self.per_person = true;
            self.note_me();
            return Some((
                ir::Expr::Rt("me", vec![]),
                Ty {
                    base: Base::Text,
                    personal: true,
                },
            ));
        }
        if let Some(data) = self.item {
            if name == "it" {
                return Some((ir::Expr::Item, public(Base::Record(data.name.text.clone()))));
            }
            if let Some(field) = data.fields.iter().find(|f| f.name.text == name) {
                let ty = self.read(data, field, span);
                self.see(&data.name.text, name, self.here(), span);
                let value = ir::Expr::Field(Box::new(ir::Expr::Item), name.into());
                return Some((follow(value, &ty), ty));
            }
        }
        if let Some(alias) = self.aliases.iter_mut().find(|a| a.name == name) {
            alias.used = true;
            return Some((
                ir::Expr::Alias(alias.id),
                public(Base::Record(alias.data.name.text.clone())),
            ));
        }
        let hint = self.item.map_or("Check the spelling.".into(), fields_hint);
        self.error("E054", span, format!("{name} does not exist here."), hint);
        None
    }

    /// Whether a date or a link is given.
    pub(super) fn is_none(&mut self, op: Op, value: &'a Expr) -> Typed {
        let (lowered, ty) = self.with_file(value)?;
        if matches!(ty.base, Base::File | Base::Image)
            && (op != Op::Eq || matches!(self.place, Place::Rule | Place::Func(_)))
        {
            self.error(
                "E222",
                value.span,
                "Files cannot be compared or used in rules.",
                "Only test photo == none on a screen or in a button.",
            );
            return None;
        }
        let Some(empty) = empty(&ty.base) else {
            self.error(
                "E070",
                value.span,
                format!("A value of type {} is never none.", show(&ty.base)),
                "Only a Date, a Time or a link can be. Write \"\" for an empty text.",
            );
            return None;
        };
        let lowered = match &ty.base {
            Base::Record(_) => identity(lowered),
            _ => lowered,
        };
        Some((
            ir::Expr::Bin(op, false, Box::new(lowered), Box::new(empty)),
            Ty {
                base: Base::Bool,
                personal: ty.personal,
            },
        ))
    }

    pub(super) fn binary(&mut self, op: Op, left: &'a Expr, right: &'a Expr) -> Typed {
        if matches!(op, Op::Eq | Op::Ne) && none(left) != none(right) {
            return self.is_none(op, if none(left) { right } else { left });
        }
        let mut a = self.expr(left);
        let before = self.raised;
        // and/or only sometimes run the right side, so the left side acts as a condition.
        if matches!(op, Op::And | Op::Or) {
            self.raise(a.as_ref().is_some_and(|(_, t)| t.personal), left.span);
        }
        let mut b = self.expr(right);
        self.raised = before;
        if a.as_ref().is_some_and(|(_, t)| t.base == Base::Person) {
            b = as_person(&Base::Person, right, b);
        } else if b.as_ref().is_some_and(|(_, t)| t.base == Base::Person) {
            a = as_person(&Base::Person, left, a);
        }
        let ((mut a, ta), (mut b, tb)) = (a?, b?);
        if matches!(op, Op::Add | Op::Sub | Op::Mul) && ta.base != Base::Text {
            self.may_stop(ta.personal || tb.personal);
        }
        if op == Op::Has {
            return match &ta.base {
                Base::Text => self.same(&Base::Text, &tb.base, right.span).then(|| {
                    (
                        ir::Expr::Rt("hasText", vec![a, b]),
                        Ty {
                            base: Base::Bool,
                            personal: ta.personal || tb.personal,
                        },
                    )
                }),
                Base::Choices => {
                    if !self.same(&Base::Text, &tb.base, right.span) {
                        return None;
                    }
                    if let Some(field) = self.named(left).filter(|f| !f.choices.is_empty()) {
                        self.among(&field.choices, &field.name.text, right);
                    }
                    Some((
                        ir::Expr::Rt("hasChoice", vec![a, b]),
                        Ty {
                            base: Base::Bool,
                            personal: ta.personal || tb.personal,
                        },
                    ))
                }
                _ => {
                    self.error(
                        "E050",
                        left.span,
                        format!("{} cannot be tested with has.", show(&ta.base)),
                        "Use has on a Text or a Choices field, for example days has \"Mon\".",
                    );
                    None
                }
            };
        }
        if matches!(op, Op::Eq | Op::Ne) {
            for (field, value) in [(left, right), (right, left)] {
                if let Some(field) = self
                    .named(field)
                    .filter(|f| !f.choices.is_empty() && f.ty.base == Base::Text)
                {
                    self.among(&field.choices, &field.name.text, value);
                }
            }
        }
        if matches!(ta.base, Base::Date | Base::Time)
            && !matches!(op, Op::Eq | Op::Ne | Op::And | Op::Or)
        {
            let (lowered, ty) = self.dates(op, &ta.base, a, b, &tb.base, right.span)?;
            return Some((
                lowered,
                Ty {
                    personal: ta.personal || tb.personal,
                    ..ty
                },
            ));
        }
        if matches!(op, Op::Div | Op::Rem) && !never_zero(right) {
            self.error(
                "E065",
                right.span,
                "The number to divide by can be 0.",
                format!(
                    "Write what the answer is then, for example total {} parts else 0.",
                    if op == Op::Rem { "%" } else { "/" }
                ),
            );
            return None;
        }
        let text = ta.base == Base::Text;
        // The most common mistake deserves its own answer.
        if op == Op::Add && ta.base != tb.base && (text || tb.base == Base::Text) {
            self.error(
                "E050",
                right.span,
                format!("{} and {} cannot be added.", show(&ta.base), show(&tb.base)),
                "Put the value inside the text, for example \"Left: {seats}\".",
            );
            return None;
        }
        if matches!(op, Op::Lt | Op::Le | Op::Gt | Op::Ge) && text {
            self.error(
                "E050",
                left.span,
                "Only Int, Decimal, Date and Time have an order.",
                "To sort a list by a text, write by and the field name after the list.",
            );
            return None;
        }
        let decimal = matches!(ta.base, Base::Decimal(_)) || matches!(tb.base, Base::Decimal(_));
        if decimal
            && matches!(
                op,
                Op::Add | Op::Sub | Op::Mul | Op::Div | Op::Lt | Op::Le | Op::Gt | Op::Ge
            )
        {
            let personal = ta.personal || tb.personal;
            return match op {
                Op::Add | Op::Sub => self.same(&ta.base, &tb.base, right.span).then(|| {
                    (
                        ir::Expr::Bin(op, false, Box::new(a), Box::new(b)),
                        Ty {
                            base: ta.base,
                            personal,
                        },
                    )
                }),
                Op::Lt | Op::Le | Op::Gt | Op::Ge => {
                    self.same(&ta.base, &tb.base, right.span).then(|| {
                        (
                            ir::Expr::Bin(op, false, Box::new(a), Box::new(b)),
                            Ty {
                                base: Base::Bool,
                                personal,
                            },
                        )
                    })
                }
                Op::Mul => match (&ta.base, &tb.base) {
                    (Base::Decimal(n), Base::Int) | (Base::Int, Base::Decimal(n)) => Some((
                        ir::Expr::Bin(Op::Mul, false, Box::new(a), Box::new(b)),
                        Ty {
                            base: Base::Decimal(*n),
                            personal,
                        },
                    )),
                    _ => {
                        self.error(
                            "E050",
                            right.span,
                            format!(
                                "{} and {} cannot be multiplied.",
                                show(&ta.base),
                                show(&tb.base)
                            ),
                            "Multiply a Decimal by an Int.",
                        );
                        None
                    }
                },
                Op::Div => match (&ta.base, &tb.base) {
                    (Base::Decimal(n), Base::Int) => Some((
                        ir::Expr::Rt("divRound", vec![a, b]),
                        Ty {
                            base: Base::Decimal(*n),
                            personal,
                        },
                    )),
                    _ => {
                        self.error(
                            "E050",
                            right.span,
                            format!(
                                "{} cannot be divided by {}.",
                                show(&ta.base),
                                show(&tb.base)
                            ),
                            "Divide a Decimal by an Int.",
                        );
                        None
                    }
                },
                _ => unreachable!(),
            };
        }
        let ok = match op {
            Op::And | Op::Or => {
                self.same(&Base::Bool, &ta.base, left.span)
                    && self.same(&Base::Bool, &tb.base, right.span)
            }
            Op::Add if text => self.same(&Base::Text, &tb.base, right.span),
            Op::Eq | Op::Ne if matches!(ta.base, Base::Record(_)) => {
                let same = self.same(&ta.base, &tb.base, right.span);
                (a, b) = (identity(a), identity(b));
                same
            }
            Op::Eq | Op::Ne => {
                self.scalar(&ta.base, left.span) && self.same(&ta.base, &tb.base, right.span)
            }
            _ => {
                self.same(&Base::Int, &ta.base, left.span)
                    && self.same(&Base::Int, &tb.base, right.span)
            }
        };
        if !ok {
            return None;
        }
        let base = match op {
            Op::Add | Op::Sub | Op::Mul | Op::Div | Op::Rem => ta.base,
            _ => Base::Bool,
        };
        let lowered = match op {
            Op::Div => ir::Expr::Rt("divide", vec![a, b]),
            Op::Rem => ir::Expr::Rt("rest", vec![a, b]),
            _ => ir::Expr::Bin(op, text, Box::new(a), Box::new(b)),
        };
        Some((
            lowered,
            Ty {
                base,
                personal: ta.personal || tb.personal,
            },
        ))
    }

    /// A function with the same name in the app goes first, so that older apps mean what they did.
    fn date_part(
        &mut self,
        part: &'static str,
        args: &'a [Expr],
        typed: Vec<Typed>,
        span: Span,
    ) -> Typed {
        let [arg] = args else {
            self.error(
                "E100",
                span,
                format!("{part} takes exactly one date."),
                format!("Write for example {part}(today)."),
            );
            return None;
        };
        let (value, ty) = typed.into_iter().next()??;
        if !self.same(&Base::Date, &ty.base, arg.span) {
            return None;
        }
        let base = if part == "week" {
            Base::Date
        } else {
            Base::Int
        };
        Some((ir::Expr::Rt(part, vec![value]), Ty { base, ..ty }))
    }

    fn builtin(
        &mut self,
        name: &str,
        args: &'a [Expr],
        typed: Vec<Typed>,
        span: Span,
    ) -> Option<Typed> {
        if let Some(part) = DATE_PARTS.iter().find(|p| **p == name) {
            return Some(self.date_part(part, args, typed, span));
        }
        match name {
            "length" => {
                let [arg] = args else {
                    self.error(
                        "E205",
                        span,
                        "length takes exactly one value.",
                        "Write for example length(name).",
                    );
                    return Some(None);
                };
                let Some((value, ty)) = typed.into_iter().next().flatten() else {
                    return Some(None);
                };
                let rt = match ty.base {
                    Base::Text => "length",
                    Base::Choices => "choiceCount",
                    _ => {
                        self.error(
                            "E050",
                            arg.span,
                            format!(
                                "Expected Text or Choices but the value is {}.",
                                show(&ty.base)
                            ),
                            "Use length on a Text or a Choices field.",
                        );
                        return Some(None);
                    }
                };
                Some(Some((
                    ir::Expr::Rt(rt, vec![value]),
                    Ty {
                        base: Base::Int,
                        personal: ty.personal,
                    },
                )))
            }
            "lower" => {
                let [arg] = args else {
                    self.error(
                        "E205",
                        span,
                        "lower takes exactly one text.",
                        "Write for example lower(name).",
                    );
                    return Some(None);
                };
                let Some((value, ty)) = typed.into_iter().next().flatten() else {
                    return Some(None);
                };
                if !self.same(&Base::Text, &ty.base, arg.span) {
                    return Some(None);
                }
                Some(Some((ir::Expr::Rt("lower", vec![value]), ty)))
            }
            "round" => {
                let [arg, digits] = args else {
                    self.error(
                        "E202",
                        span,
                        "round takes a Decimal and the number of decimals, from 0 to 6.",
                        "Write for example round(price, 0).",
                    );
                    return Some(None);
                };
                let to = match digits.kind {
                    ExprKind::Int(n)
                        if (0..=i64::from(crate::lexer::MAX_DECIMALS)).contains(&n) =>
                    {
                        n as u8
                    }
                    _ => {
                        self.error(
                            "E202",
                            digits.span,
                            "The number of decimals in round must be written out, from 0 to 6.",
                            "Write for example round(price, 0) or round(price, 2).",
                        );
                        return Some(None);
                    }
                };
                let Some((value, ty)) = typed.into_iter().next().flatten() else {
                    return Some(None);
                };
                let Base::Decimal(from) = ty.base else {
                    self.error(
                        "E050",
                        arg.span,
                        format!("Expected Decimal but the value is {}.", show(&ty.base)),
                        "Use round on a Decimal value.",
                    );
                    return Some(None);
                };
                self.may_stop(ty.personal);
                let base = if to == 0 {
                    Base::Int
                } else {
                    Base::Decimal(to)
                };
                Some(Some((
                    ir::Expr::Rt(
                        "round",
                        vec![
                            value,
                            ir::Expr::Int(i64::from(from)),
                            ir::Expr::Int(i64::from(to)),
                        ],
                    ),
                    Ty {
                        base,
                        personal: ty.personal,
                    },
                )))
            }
            _ => None,
        }
    }

    pub(super) fn call(&mut self, name: &'a Name, args: &'a [Expr], span: Span) -> Typed {
        if name.text == "log" {
            self.error(
                "E042",
                span,
                "log does not return a value.",
                "Write log(...) on its own line in a button or function.",
            );
            return None;
        }
        if name.text == "mask" {
            let [arg] = args else {
                self.error(
                    "E040",
                    span,
                    "mask takes exactly one value.",
                    "Write for example mask(name).",
                );
                return None;
            };
            let (lowered, ty) = self.with_file(arg)?;
            if matches!(ty.base, Base::File | Base::Image) && self.place == Place::Rule {
                self.error(
                    "E222",
                    arg.span,
                    "A file cannot be used in a rule.",
                    "Choose another field.",
                );
                return None;
            }
            if !matches!(ty.base, Base::File | Base::Image) && !self.scalar(&ty.base, arg.span) {
                return None;
            }
            if !ty.personal {
                self.error(
                    "S014",
                    span,
                    "The value is not protected, so mask is not needed.",
                    "Remove mask.",
                );
            }
            self.contract.masks.push(span.line);
            return Some((ir::Expr::Mask(Box::new(lowered)), public(Base::Text)));
        }
        let typed: Vec<_> = args.iter().map(|a| self.expr(a)).collect();
        let Some(index) = self
            .tree
            .funcs
            .iter()
            .position(|f| f.name.text == name.text)
        else {
            if let Some(answer) = self.builtin(&name.text, args, typed, span) {
                return answer;
            }
            self.error(
                "E055",
                name.span,
                format!("There is no function called {}.", name.text),
                "Check the spelling or write the function.",
            );
            return None;
        };
        let func = &self.tree.funcs[index];
        self.calls(index, args, span);
        let given = typed.iter().flatten().any(|(_, ty)| ty.personal);
        let reached = self.reach(index);
        let reads = |i: &usize| !self.touched[*i].is_empty() || self.func_stops.contains(i);
        let reads = reached.iter().any(reads);
        self.may_stop(given || reads || func.result.personal);
        match self.place {
            Place::Func(caller) => self.inner_calls.push((caller, index)),
            Place::Rule => {
                self.rule_calls.push(index);
                for index in self.reach(index) {
                    self.rule_reads
                        .extend(self.func_reads[index].iter().cloned());
                }
            }
            _ => {
                self.screen_calls.push((self.screen, index, span));
                let fields: Vec<_> = self
                    .reach(index)
                    .into_iter()
                    .flat_map(|i| self.touched[i].iter().cloned())
                    .collect();
                // The function can read `me`, which its fields do not show.
                if fields.is_empty() && func.result.personal {
                    self.note_me();
                }
                self.note(fields);
            }
        }
        if func.logs {
            match self.place {
                Place::Render | Place::Rule => self.error(
                    "E043",
                    span,
                    format!(
                        "{} logs and cannot be used while the screen is drawn.",
                        name.text
                    ),
                    "Call it in a button instead.",
                ),
                Place::Func(i) if !self.tree.funcs[i].logs => self.error(
                    "E041",
                    span,
                    format!(
                        "{} logs through {} but does not say so.",
                        self.tree.funcs[i].name.text, name.text
                    ),
                    "Add uses log before the opening brace of the function.",
                ),
                _ if (self.raised || self.gone.is_some()) && self.may_log() => self.logged(span),
                _ if self.raised || self.gone.is_some() => {
                    self.indirect(span, &format!("calls {}, which logs", name.text));
                }
                Place::Action => {
                    let what = format!("calls {}, which logs", name.text);
                    self.told.push((span, Told::Log(what)));
                }
                _ => {}
            }
        }
        if args.len() != func.params.len() {
            self.error(
                "E056",
                span,
                format!(
                    "{} takes {} values but got {}.",
                    name.text,
                    func.params.len(),
                    args.len()
                ),
                "Pass one value for each parameter.",
            );
            return None;
        }
        let mut lowered = vec![];
        for ((value, arg), param) in typed.into_iter().zip(args).zip(&func.params) {
            let (value, ty) = as_person(&param.ty.base, arg, value)?;
            if self.same(&param.ty.base, &ty.base, arg.span) && ty.personal && !param.ty.personal {
                self.error(
                    "P005",
                    arg.span,
                    format!(
                        "{} receives a protected value but the parameter {} is not marked personal.",
                        name.text, param.name.text
                    ),
                    format!(
                        "Write {}: personal {} in the function.",
                        param.name.text,
                        show(&param.ty.base)
                    ),
                );
            }
            lowered.push(value);
        }
        Some((ir::Expr::Call(index, lowered), func.result.clone()))
    }
}

/// A written-out number, with or without a minus.
fn never_zero(expr: &Expr) -> bool {
    match &expr.kind {
        ExprKind::Int(number) => *number != 0,
        ExprKind::Neg(inner) => never_zero(inner),
        _ => false,
    }
}
