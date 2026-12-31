//! A send reveals both its fields and the decision to send.
use super::*;

impl<'a> Checker<'a> {
    pub(super) fn receivers(&mut self) {
        let tree = self.tree;
        self.unique(tree.receivers.iter().map(|r| &r.name));
        for r in &tree.receivers {
            if tree.space.is_some() {
                self.error(
                    "E180",
                    r.name.span,
                    "An app with spaces cannot send to another system yet.",
                    "Use an app without spaces so the queue belongs to one database.",
                );
            }
            if r.label.trim().is_empty() || r.fields.is_empty() {
                self.error(
                    "E181",
                    r.name.span,
                    "A receiver needs a label and fields.",
                    "Name the organisation and give at least one field.",
                );
            }
            self.unique(r.fields.iter().map(|(n, _)| n));
            for (name, base) in &r.fields {
                if !matches!(
                    base,
                    Base::Text
                        | Base::Int
                        | Base::Decimal(_)
                        | Base::Bool
                        | Base::Date
                        | Base::Time
                ) {
                    self.error(
                        "E182",
                        name.span,
                        "A receiver needs a simple value.",
                        "Use Text, Int, Decimal, Bool, Date or Time.",
                    );
                }
            }
        }
        self.contract.receivers = tree.receivers.clone();
    }

    pub(super) fn send(&mut self, name: &Name, values: &'a [(Name, Expr)]) -> Option<ir::Stmt> {
        if self.place != Place::Action {
            self.error(
                "E183",
                name.span,
                "Only a button can send.",
                "Move send to a button.",
            );
            return None;
        }
        let Some(r) = self
            .tree
            .receivers
            .iter()
            .find(|r| r.name.text == name.text)
        else {
            self.error(
                "E184",
                name.span,
                format!("Unknown receiver {}.", name.text),
                "Declare the receiver first.",
            );
            return None;
        };
        self.contract.sent.insert(name.text.clone());
        self.unique(values.iter().map(|(n, _)| n));
        let mut protected = self.raised || self.gone.is_some() || !self.owners.heard.is_empty();
        // Too many can be waiting, so whether something is sent at all can stop the button too.
        self.may_stop(false);
        let mut personal = false;
        let mut fields = vec![];
        for (n, e) in values {
            let Some((value, ty)) = self.expr(e) else {
                continue;
            };
            protected |= ty.personal || !self.owners.heard.is_empty();
            personal |= ty.personal;
            if let Some((_, base)) = r.fields.iter().find(|(f, _)| f.text == n.text) {
                self.same(base, &ty.base, e.span);
                let value = match base {
                    Base::Decimal(n) => {
                        ir::Expr::Rt("apiDecimal", vec![value, ir::Expr::Int(i64::from(*n))])
                    }
                    _ => value,
                };
                fields.push((n.text.clone(), value));
            } else {
                self.error(
                    "E185",
                    n.span,
                    format!("{} has no field {}.", name.text, n.text),
                    "Use a field of the receiver.",
                );
            }
        }
        // A message that is too large is not sent, and stops the button. Every value counts, since false is longer
        // than true, and what stands around it in the message can be long.
        self.may_stop(personal);
        for (n, _) in &r.fields {
            if !values.iter().any(|(f, _)| f.text == n.text) {
                self.error(
                    "E186",
                    name.span,
                    format!("Missing {} for {}.", n.text, name.text),
                    "Give every field once.",
                );
            }
        }
        if protected {
            self.sends(&name.text, name.span);
        } else {
            self.told.push((name.span, Told::Send(name.text.clone())));
        }
        Some(ir::Stmt::Send(name.text.clone(), fields))
    }

    /// Something protected is in the message or decides that it is sent, so the purpose must name the receiver.
    pub(super) fn sends(&mut self, name: &str, span: Span) {
        let named = |i: &usize| self.tree.purposes[*i].to.iter().any(|t| t.text == name);
        if let Some(i) = self.purpose().filter(named) {
            self.contract.purposes[i].sends.insert(name.to_string());
            return;
        }
        self.error(
            "P040",
            span,
            format!("The values or the decision to send to {name} reveal protected data."),
            "Remove the send unless a person approves this receiver in the purpose.",
        );
    }
}
