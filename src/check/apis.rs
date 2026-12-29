//! What an api gives, and what it is called there. Everything else about it is checked like a screen.
use super::*;
use crate::api::Type;
use crate::parser;

impl<'a> Checker<'a> {
    /// One line is noted for the name and what it names, since they are one thing for those that read the lines.
    pub(super) fn entry(&mut self, name: &'a Name, inner: &'a Element) -> Option<ir::Node> {
        self.path.push(name.text.clone());
        let node = match inner {
            Element::Text(value) => {
                self.lines.push(value.span.line);
                self.value(value)
            }
            other => self.element(other),
        };
        self.path.pop();
        Some(ir::Node::Named(name.text.clone(), Box::new(node?)))
    }

    fn value(&mut self, value: &'a Expr) -> Option<ir::Node> {
        if let ExprKind::Name(text) = &value.kind
            && parser::shows(text)
            && !self.has(text)
        {
            let name = Name {
                text: text.clone(),
                span: value.span,
            };
            self.diags.push(parser::not_in_api(&name));
            return None;
        }
        let (field, linked) = self.behind(value);
        let (lowered, ty) = self.expr(value)?;
        if !self.scalar(&ty.base, value.span) {
            return None;
        }
        let (value_expr, kind) = match ty.base {
            Base::Int => (lowered, Type::Int),
            Base::Decimal(n) => (
                ir::Expr::Rt("apiDecimal", vec![lowered, ir::Expr::Int(i64::from(n))]),
                Type::Decimal(n),
            ),
            Base::Bool => (lowered, Type::Bool),
            Base::Date => (lowered, Type::Date),
            Base::Time => (lowered, Type::Time),
            Base::Choices => (
                ir::Expr::Rt("apiChoices", vec![lowered]),
                Type::Choices(field.map_or(vec![], |f| f.choices.clone())),
            ),
            _ => match field {
                Some(field) if !field.choices.is_empty() => {
                    (worded(lowered, &ty), Type::Choice(field.choices.clone()))
                }
                _ => (worded(lowered, &ty), Type::Text),
            },
        };
        // A date, a time or a person that is worked out can be missing, and only a field tells.
        let empties = matches!(ty.base, Base::Date | Base::Time | Base::Person);
        let empty = field.map_or(empties && !moment(value), may_be_empty);
        Some(ir::Node::Value(value_expr, kind, empty, linked))
    }

    fn has(&self, name: &str) -> bool {
        self.vars.iter().any(|v| v.name == name)
            || self.aliases.iter().any(|a| a.name == name)
            || self
                .item
                .is_some_and(|d| d.fields.iter().any(|f| f.name.text == name))
    }

    /// The field that a path ends in, and whether there is a link on the way, which can be empty.
    pub(super) fn behind(&self, value: &Expr) -> (Option<&'a Field>, bool) {
        let Some(path) = value.path() else {
            return (None, matches!(value.kind, ExprKind::Field(..)));
        };
        let first = path[0].text.as_str();
        let record = self.aliases.iter().find(|a| a.name == first);
        let named = self.vars.iter().find(|v| v.name == first);
        let (mut data, rest) = match (record, named, self.item) {
            (Some(alias), ..) => (alias.data, &path[1..]),
            // The name can hold what a link leads to, and then it can be nothing.
            (_, Some(var), _) => match &var.ty.base {
                Base::Record(name) => match self.tree.data.iter().find(|d| d.name.text == *name) {
                    Some(data) => (data, &path[1..]),
                    None => return (None, true),
                },
                // `let p = phone` is as empty as the phone is.
                _ => return var.from,
            },
            (.., Some(item)) if first == "it" => (item, &path[1..]),
            (.., Some(item)) => (item, &path[..]),
            _ => return (None, false),
        };
        let mut linked = named.is_some();
        for (index, name) in rest.iter().enumerate() {
            let Some(field) = data.fields.iter().find(|f| f.name.text == name.text) else {
                break;
            };
            if index + 1 == rest.len() {
                return (Some(field), linked);
            }
            // A record that others lead to cannot be removed, so only these can be empty.
            linked |= may_be_empty(field);
            let Base::Record(to) = &field.ty.base else {
                break;
            };
            let Some(next) = self.tree.data.iter().find(|d| d.name.text == *to) else {
                break;
            };
            data = next;
        }
        (None, linked)
    }

    /// Each name once at each level, or the page would get only one of them.
    pub(super) fn names_in(&mut self, body: &'a [Element]) {
        let mut names = vec![];
        at_one_level(body, &mut names);
        let mut seen: HashMap<&str, usize> = HashMap::new();
        for (name, inner) in names {
            if ["id", "more"].contains(&name.text.as_str()) {
                self.error(
                    "E161",
                    name.span,
                    format!("Skimra gives {} itself.", name.text),
                    "Choose another name: number: id.",
                );
            } else if let Some(line) = seen.insert(&name.text, name.span.line) {
                self.error(
                    "E161",
                    name.span,
                    format!("{} is already given on line {line}.", name.text),
                    "Choose another name. The two sides of an if cannot share one either.",
                );
            }
            if let Element::List(list) = inner {
                self.names_in(&list.body);
            }
        }
    }
}

fn may_be_empty(field: &Field) -> bool {
    field.optional || field.default.as_ref().is_some_and(none)
}

fn at_one_level<'a>(body: &'a [Element], names: &mut Vec<(&'a Name, &'a Element)>) {
    for element in body {
        match element {
            Element::Named(name, inner) => names.push((name, inner)),
            Element::If(branch) => {
                at_one_level(&branch.then, names);
                at_one_level(branch.other.as_deref().unwrap_or_default(), names);
            }
            _ => {}
        }
    }
}

/// `today`, `now` and a date that is written out are always there.
fn moment(value: &Expr) -> bool {
    match &value.kind {
        ExprKind::Date(_) | ExprKind::Time(_) => true,
        ExprKind::Name(name) => ["today", "now"].contains(&name.as_str()),
        _ => false,
    }
}
