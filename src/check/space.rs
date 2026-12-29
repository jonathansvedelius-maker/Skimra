//! Apps that anyone can start a copy of: `space Event who anyone as Organiser keep 180 days`.
use super::*;

/// Ten years. Longer than that is not a time that anyone has thought about.
const MAX_DAYS: i64 = 3650;

impl<'a> Checker<'a> {
    pub(super) fn space(&mut self) -> Option<ir::Space> {
        let tree = self.tree;
        let space = tree.space.as_ref()?;
        if tree.roles.is_empty() {
            self.error(
                "E071",
                space.data.span,
                "Without roles, everyone who has the address could change everything.",
                "Add roles at the top of the file.",
            );
        } else if !tree.roles.iter().any(|r| r.text == space.role.text) {
            self.error(
                "E027",
                space.role.span,
                format!("There is no role called {}.", space.role.text),
                format!("Add {} to roles at the top of the file.", space.role.text),
            );
        }
        if !(1..=MAX_DAYS).contains(&space.days) {
            self.error(
                "E071",
                space.days_span,
                format!("Keep it from 1 to {MAX_DAYS} days."),
                "Say how long it is needed after the last change.",
            );
        }
        let data = self.find_data(&space.data)?;
        let asked: Vec<_> = data.fields.iter().filter(|f| f.default.is_none()).collect();
        if asked.is_empty() {
            self.error(
                "E061",
                space.data.span,
                format!("The form for {} would be empty.", data.name.text),
                "Fields with a default value are not shown. Remove at least one default.",
            );
        }
        for field in asked {
            if matches!(field.ty.base, Base::Record(_)) {
                self.error(
                    "E073",
                    field.ty_span,
                    format!(
                        "{} cannot be chosen when nothing exists yet.",
                        field.name.text
                    ),
                    "Write = none, or remove the field.",
                );
            }
        }
        Some(ir::Space {
            line: space.data.span.line,
            front: space.front.clone(),
            data: data.name.text.clone(),
            role: space.role.text.clone(),
            days: space.days,
        })
    }

    /// There is exactly one record of the space data: the one its starter filled in.
    pub(super) fn not_the_space(&mut self, name: &Name) {
        let space = self.tree.space.as_ref();
        if space.is_some_and(|s| s.data.text == name.text) {
            self.error(
                "E072",
                name.span,
                format!("Each {} is started from the front page.", name.text),
                "Remove this. Only remove can end one.",
            );
        }
    }
}
