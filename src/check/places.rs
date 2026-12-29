//! A limited number of places, and a line for the rest: `places course.places for each course where ...`.
//!
//! Each record gets two values that are worked out when they are read: `placed`, and `waiting`, which is its
//! number in line. Only its turn is stored. So nobody has to move anyone up, and the numbers are never old.
use super::*;

impl<'a> Checker<'a> {
    pub(super) fn places(&mut self, data: &'a Data) -> Option<ir::Places> {
        let places = data.places.as_ref()?;
        let before = self.diags.len();
        self.unique(places.each.iter());
        for name in &places.each {
            let Some(field) = self.own_field(data, name) else {
                continue;
            };
            // Free text differs in capitals and spaces, and what is encrypted cannot be compared in the database.
            let link = matches!(field.ty.base, Base::Record(_) | Base::Person);
            let text = (field.ty.base == Base::Text && field.choices.is_empty())
                || field.ty.base == Base::Choices;
            if field.optional || text || (field.ty.personal && !link) {
                self.error(
                    "E142",
                    name.span,
                    format!("There cannot be a line for each {}.", name.text),
                    "Use a link to a record, a Person, or something public that is not free text and not optional.",
                );
            }
        }
        let limit = self.limit(data, places)?;
        let filter = places.filter.as_ref().and_then(|filter| {
            self.about_itself(data, filter);
            // The rest would only repeat what is already said.
            if self.diags.len() > before {
                return None;
            }
            self.condition(filter).map(|(filter, _)| filter)
        });
        self.rule_reads.clear();
        self.rule_watch.clear();
        let mut names = vec![];
        if let Some(filter) = &places.filter {
            filter.names(&mut names);
        }
        let known = |name: &&str| data.fields.iter().any(|f| f.name.text == **name);
        let mut fields: Vec<_> = names.into_iter().filter(known).map(String::from).collect();
        fields.sort();
        fields.dedup();
        Some(ir::Places {
            line: places.span.line,
            limit,
            each: texts(&places.each),
            fields,
            open: data.fields.iter().any(|f| f.made && f.mark == Mark::Public),
            filter,
        })
    }

    fn own_field(&mut self, data: &'a Data, name: &Name) -> Option<&'a Field> {
        let mut fields = data.fields.iter();
        let found = fields.find(|f| f.name.text == name.text && !f.made);
        if found.is_none() {
            self.error(
                "E053",
                name.span,
                format!("{} has no field called {}.", data.name.text, name.text),
                fields_hint(data),
            );
        }
        found
    }

    /// Everybody in the same line must have the same limit, so it is a number, or a field that `each` leads to.
    fn limit(&mut self, data: &'a Data, places: &'a Places) -> Option<ir::Limit> {
        if let ExprKind::Int(number) = places.limit.kind
            && number > 0
        {
            return Some(ir::Limit::Number(number));
        }
        let path = places.limit.path().unwrap_or_default();
        let shared = |name: &Name| places.each.iter().any(|e| e.text == name.text);
        let mut at = Some(data);
        for (index, name) in path.iter().enumerate() {
            if path.len() < 2 || !shared(&path[0]) {
                break;
            }
            let Some(from) = at else { break };
            let field = self.own_field(from, name)?;
            self.read
                .insert((from.name.text.clone(), name.text.clone()));
            at = match &field.ty.base {
                Base::Record(to) => self.tree.data.iter().find(|d| d.name.text == *to),
                Base::Int if index + 1 == path.len() => {
                    return Some(ir::Limit::Field(texts(&path)));
                }
                _ => None,
            };
        }
        self.error(
            "E140",
            places.limit.span,
            "The number of places must be the same for everybody in the line.",
            "Write a number above 0, or a number in the record that the line is for, like places course.seats for each course.",
        );
        None
    }

    /// A record gets its turn when it is saved. So what decides that may only change when it is saved.
    fn about_itself(&mut self, data: &Data, filter: &Expr) {
        let own = |name: &str| data.fields.iter().any(|f| f.name.text == name && !f.made);
        match &filter.kind {
            ExprKind::Text(_)
            | ExprKind::Int(_)
            | ExprKind::Decimal(..)
            | ExprKind::Bool(_)
            | ExprKind::Date(_)
            | ExprKind::Time(_) => {}
            ExprKind::Name(name) if own(name) || name == "none" => {}
            ExprKind::Not(inner) | ExprKind::Neg(inner) => self.about_itself(data, inner),
            ExprKind::Bin(_, left, right) => {
                self.about_itself(data, left);
                self.about_itself(data, right);
            }
            _ => self.error(
                "E141",
                filter.span,
                "Who is in the line can only depend on the record itself.",
                "Compare its own fields with written-out values, for example status != \"Cancelled\".",
            ),
        }
    }

    /// Reads whether a record has a place. That tells about everything that decides it.
    pub(super) fn read_line(&mut self, data: &Data, field: &Field, span: Span) -> Ty {
        if matches!(self.place, Place::Rule | Place::Func(_)) {
            self.error(
                "E143",
                span,
                format!("{} cannot be used in rules and functions.", field.name.text),
                "Use it on a screen or in a button. It changes when other records do.",
            );
            return field.ty.clone();
        }
        self.read
            .insert((data.name.text.clone(), field.name.text.clone()));
        self.watched.insert((self.screen, data.name.text.clone()));
        // How many are before in the line tells which records there are.
        let mut personal = self.thinned_reads(&data.name.text);
        for (data, field) in data.behind(&self.tree.data) {
            personal |= self.read(data, field, span).personal;
        }
        let base = field.ty.base.clone();
        Ty { base, personal }
    }

    /// Nobody can give what `places` works out.
    pub(super) fn given_by_line(&mut self, field: &Field, span: Span) {
        self.error(
            "E144",
            span,
            format!(
                "{} follows from the line and cannot be changed.",
                field.name.text
            ),
            "Change what decides it, for example the status or the number of places.",
        );
    }
}
