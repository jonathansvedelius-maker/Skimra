//! What nobody uses.
use super::*;

impl<'a> Checker<'a> {
    pub(super) fn unused(&mut self) {
        // Only report unused code when the rest is valid, to avoid follow-on errors.
        if !self.diags.is_empty() {
            return;
        }
        let tree = self.tree;
        let live: HashSet<usize> = self
            .screen_calls
            .iter()
            .map(|c| c.1)
            .chain(self.rule_calls.iter().copied())
            .flat_map(|index| self.reach(index))
            .collect();
        for (index, func) in tree.funcs.iter().enumerate() {
            if !live.contains(&index) {
                self.error(
                    "S010",
                    func.name.span,
                    format!("{} is never used.", func.name.text),
                    "Remove the function.",
                );
            }
        }
        for data in &tree.data {
            // A record that others point to is shown through them.
            let base = Base::Record(data.name.text.clone());
            let linked = tree.data.iter().any(|d| {
                d.name.text != data.name.text && d.fields.iter().any(|f| f.ty.base == base)
            });
            if !linked && !self.listed.contains(&data.name.text) {
                self.error(
                    "S010",
                    data.name.span,
                    format!("{} is never shown in a list.", data.name.text),
                    "Remove it or add a list.",
                );
                continue;
            }
            let unread = |f: &Field| {
                !self
                    .read
                    .contains(&(data.name.text.clone(), f.name.text.clone()))
            };
            if let Some(places) = &data.places
                && data.fields.iter().filter(|f| f.made).all(unread)
            {
                self.error(
                    "S011",
                    places.span,
                    "Nobody sees who has a place.",
                    "Show it with placed or waiting, or remove places.",
                );
            }
            for field in data.fields.iter().filter(|f| !f.made) {
                if !self
                    .read
                    .contains(&(data.name.text.clone(), field.name.text.clone()))
                {
                    self.error(
                        "S011",
                        field.name.span,
                        format!("{} is stored but never used.", field.name.text),
                        "Remove the field. Do not collect data that is not needed.",
                    );
                }
                let filled = |d: &Expr| matches!(d.kind, ExprKind::Name(_)) && !none(d);
                let id = (data.name.text.clone(), field.name.text.clone());
                if field.default.as_ref().is_some_and(|d| !filled(d)) && !self.changed.contains(&id)
                {
                    self.error(
                        "S019",
                        field.name.span,
                        format!("{} always keeps its first value.", field.name.text),
                        "Change it in a button, ask for it in the form by removing the default, or remove it.",
                    );
                }
            }
        }
        self.unused_steps();
        for role in &tree.roles {
            let purposes = tree.purposes.iter().flat_map(|p| &p.who);
            // Whoever invites has the page People.
            let inviters = tree.invites.iter().map(|(role, _)| role);
            let screens = tree.screens.iter().flat_map(|s| &s.who);
            let mut used = purposes.chain(screens).chain(inviters);
            if !used.any(|r| r.text == role.text) {
                self.error(
                    "S010",
                    role.span,
                    format!("{} cannot see any screen.", role.text),
                    "Remove the role or add it to a who.",
                );
            }
        }
        // Follow P007 backwards from real uses. An unused cycle cannot justify itself.
        for purpose in &mut self.contract.purposes {
            loop {
                let before = purpose.uses.len();
                for ((data, field), (from, name)) in &self.dependencies {
                    if purpose.uses.contains(&format!("{data}.{field}")) {
                        purpose.uses.insert(format!("{from}.{name}"));
                    }
                }
                if purpose.uses.len() == before {
                    break;
                }
            }
        }
        for r in &tree.receivers {
            if !self.contract.sent.contains(&r.name.text) {
                self.error(
                    "S010",
                    r.name.span,
                    format!("Nothing is sent to {}.", r.name.text),
                    "Remove the unused receiver.",
                );
            }
        }
        for (index, purpose) in tree.purposes.iter().enumerate() {
            for (data, field) in &purpose.uses {
                let label = format!("{}.{}", data.text, field.text);
                if !self.contract.purposes[index].uses.contains(&label) {
                    self.error(
                        "S016",
                        field.span,
                        format!("{} never uses {label}.", purpose.name.text),
                        "Remove it. A purpose should not allow more than the app needs.",
                    );
                }
            }
            for target in &purpose.to {
                if target.text != "log" {
                    if !self.contract.purposes[index].sends.contains(&target.text) {
                        self.error(
                            "S016",
                            target.span,
                            format!(
                                "{} never sends protected data to {}.",
                                purpose.name.text, target.text
                            ),
                            "Remove this destination from the purpose.",
                        );
                    }
                } else if self.contract.purposes[index].logs.is_empty() {
                    self.error(
                        "S016",
                        target.span,
                        format!("{} never logs a protected value.", purpose.name.text),
                        "Remove to log. A purpose should not allow more than the app needs.",
                    );
                }
            }
            if purpose.uses.is_empty() {
                self.error(
                    "S010",
                    purpose.name.span,
                    format!("{} does not use any data.", purpose.name.text),
                    "Remove the purpose or add uses.",
                );
            }
        }
    }
}
