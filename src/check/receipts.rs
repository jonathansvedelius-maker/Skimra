//! `receipt may change phone and cancel`: what somebody without an account may do later with what they sent.
//!
//! The code they get leads to one record, and there only to the fields they filled in. So nothing else may show
//! through it: not in the answer of a rule, not in a field that a button has filled, and not because the record
//! is gone. runtime/receipts.mjs keeps the same limits once more when the app runs.
use super::*;

impl<'a> Checker<'a> {
    /// Whether whoever has a receipt sees the field.
    pub(super) fn on_receipt(&self, data: &str, field: &str) -> bool {
        let data = self.tree.data.iter().find(|d| d.name.text == data);
        data.filter(|d| d.receipt.is_some())
            .and_then(|d| d.fields.iter().find(|f| f.name.text == field))
            .is_some_and(|f| f.default.is_none() && !f.made)
    }

    /// Whether the field is for some people only.
    pub(super) fn kept(&self, (data, field): &FieldId) -> bool {
        let data = self.tree.data.iter().find(|d| d.name.text == *data);
        data.is_some_and(|d| {
            let mut fields = d.fields.iter();
            fields.any(|f| {
                f.name.text == *field
                    && f.mark != Mark::Public
                    && (f.ty.personal || d.seen.is_some())
            })
        })
    }

    pub(super) fn receipts(&mut self) {
        let tree = self.tree;
        for data in &tree.data {
            let Some(receipt) = &data.receipt else {
                continue;
            };
            let name = &data.name.text;
            let anyone = |form: &ir::Form| tree.screens[form.screen].anyone.is_some();
            let mut forms = self.forms.iter();
            if tree.roles.is_empty() || !forms.any(|f| f.data == *name && anyone(f)) {
                self.error(
                    "E150",
                    receipt.span,
                    format!(
                        "Nobody can send a {name} without logging in, so nobody gets a receipt."
                    ),
                    "Put a form for it on a screen who anyone, or remove the line.",
                );
            }
            self.unique(receipt.changes.iter());
            for change in &receipt.changes {
                match data.fields.iter().find(|f| f.name.text == change.text) {
                    None => self.error(
                        "E053",
                        change.span,
                        format!("{name} has no field called {}.", change.text),
                        fields_hint(data),
                    ),
                    Some(field) if field.made => self.given_by_line(field, change.span),
                    Some(field) if field.default.is_some() => self.error(
                        "E151",
                        change.span,
                        format!(
                            "The form does not ask for {}, so a receipt cannot change it.",
                            change.text
                        ),
                        "Name a field that people fill in, or let a role change it.",
                    ),
                    Some(_) => {}
                }
            }
            let mut links = tree
                .data
                .iter()
                .flat_map(|d| d.fields.iter().map(move |f| (d, f)));
            let link = links.find(|(_, f)| f.ty.base == Base::Record(name.clone()));
            if let Some((from, field)) = link.filter(|_| receipt.cancel) {
                self.error(
                    "E152",
                    receipt.span,
                    format!(
                        "{}.{} can point to a {name}, and then it cannot be cancelled.",
                        from.name.text, field.name.text
                    ),
                    "Remove and cancel, or copy what is needed instead of pointing to it.",
                );
            }
            self.answers(data, receipt);
        }
    }

    /// When the form was sent, everything else in the record was new. Later a role can have changed it.
    fn answers(&mut self, data: &Data, receipt: &Receipt) {
        let name = &data.name.text;
        let mut stopped = vec![];
        for rule in self.rules.iter().filter(|r| r.data == *name) {
            if !receipt
                .changes
                .iter()
                .any(|c| rule.fields.contains(&c.text))
            {
                continue;
            }
            // A rule that looks at many records reads the field in all of them.
            let own = |(from, field): &FieldId| {
                rule.watched.is_empty() && from == name && self.on_receipt(from, field)
            };
            let told = rule.reads.iter().find(|id| self.kept(id) && !own(id));
            stopped.extend(told.map(|id| (id.clone(), rule.line)));
        }
        for ((from, field), line) in stopped {
            self.error(
                "P030",
                receipt.span,
                format!("The rule on line {line} would tell whoever has a receipt about {from}.{field}."),
                "Let the rule read only what they filled in and what is open, or do not let them change it.",
            );
        }
    }

    pub(super) fn told_by_receipt(&mut self, span: Span, from: &str, to: &str) {
        self.error(
            "P031",
            span,
            format!("{from} decides what ends up in {to}, which whoever has a receipt sees."),
            "Let people fill it in with asks, or write a value that nothing protected decides.",
        );
    }

    /// That a button asks for a field shows in the receipt, so what the button is there for must not be protected.
    /// Those who see the list may know it, but whoever has the receipt does not see the list.
    pub(super) fn asked_on_receipt(&mut self, target: &FieldId, span: Span) -> bool {
        if !self.on_receipt(&target.0, &target.1) {
            return false;
        }
        let sources = self.decided_by(None);
        let me = self.chosen_by.iter().any(|(field, _)| *field == flow::me());
        let from = match sources.first() {
            Some((data, field)) => format!("{data}.{field}"),
            None if me => "Who presses the button".into(),
            None => return false,
        };
        self.told_by_receipt(span, &from, &format!("{}.{}", target.0, target.1));
        true
    }

    /// A receipt that opens nothing tells that the record is gone, and so what decided it.
    pub(super) fn gone_from_receipt(&mut self, removal: &Removal) {
        let mut all = self.tree.data.iter();
        let has = all.any(|d| d.name.text == removal.data && d.receipt.is_some());
        let Some((data, field)) = removal.sources.first().filter(|_| has) else {
            return;
        };
        if removal.what == "removed" {
            self.error(
                "P032",
                removal.span,
                format!(
                    "{data}.{field} decides which {} are removed, and whoever has a receipt notices when theirs is.",
                    removal.data
                ),
                "Let something open decide.",
            );
        }
    }
}
