//! Plain-text and JSON summaries of why an app uses data and where protected values go.
use std::collections::BTreeSet;

use crate::diag::quote;
use crate::ir;
use crate::report::{self, plain};
use crate::rights;

pub(crate) fn receivers(c: &ir::Contract) -> String {
    let list = c
        .receivers
        .iter()
        .map(|r| {
            let fields = r
                .fields
                .iter()
                .map(|(n, b)| format!("[{},\"{:?}\"]", quote(&n.text), b))
                .collect::<Vec<_>>()
                .join(",");
            format!(
                r#"{{"name":{},"label":{},"fields":[{}]}}"#,
                quote(&r.name.text),
                quote(&plain(&r.label)),
                fields
            )
        })
        .collect::<Vec<_>>();
    format!("[{}]", list.join(","))
}

pub fn render(program: &ir::Program) -> String {
    let lines = |lines: Vec<&usize>| {
        let text: Vec<_> = lines.iter().map(|l| l.to_string()).collect();
        format!("line {}", text.join(", "))
    };
    let join = |items: &BTreeSet<String>| items.iter().cloned().collect::<Vec<_>>().join(", ");
    let c = &program.contract;
    let mut out = format!("{}\n", program.app);
    if let Some(space) = &program.space {
        out += &format!("  space {}\n", space.data);
        out += "    started by anyone\n";
        out += &format!("    who gets   {}\n", space.role);
        out += &format!("    kept       {} days after the last change\n", space.days);
    }
    if let Some(terms) = &program.terms {
        out += &format!("  terms {}\n", plain(&terms.title));
        out += "    accepted by strangers before they send anything\n";
    }
    for r in &c.receivers {
        let fields = r
            .fields
            .iter()
            .map(|(n, b)| format!("{}: {b:?}", n.text))
            .collect::<Vec<_>>();
        out += &format!(
            "  receiver {} ({}) gets {}\n",
            r.name.text,
            plain(&r.label),
            fields.join(", ")
        );
    }
    for p in &c.purposes {
        out += &format!("  purpose {}\n", p.name);
        out += &format!("    reason     {}\n", plain(&p.reason));
        out += &format!(
            "    basis      {}\n",
            p.basis.as_deref().map_or("not stated".into(), plain)
        );
        if !p.who.is_empty() {
            out += &format!("    who        {}\n", p.who.join(", "));
        }
        if let Some(hours) = p.open {
            out += &format!("    opened     by whoever needs it, for {hours} hours at a time\n");
        }
        out += &format!("    uses       {}\n", join(&p.uses));
        let api = |name: &&String| program.screens.iter().any(|s| s.api && s.name == **name);
        let (given, shown): (Vec<_>, Vec<_>) = p.screens.iter().partition(api);
        let names = |all: Vec<&String>| all.into_iter().cloned().collect::<Vec<_>>().join(", ");
        // A purpose that only an api has is shown on no screen.
        if given.is_empty() || !shown.is_empty() {
            out += &format!("    shown in   {}\n", names(shown));
        }
        if !given.is_empty() {
            out += &format!("    given in   {}\n", names(given));
        }
        if !p.sends.is_empty() {
            out += &format!("    sends to   {}\n", join(&p.sends));
        }
        if !p.logs.is_empty() {
            out += &format!("    logged on  {}\n", lines(p.logs.iter().collect()));
        }
    }
    for screen in program.screens.iter().filter(|s| !s.api) {
        let covered = c.purposes.iter().any(|p| p.screens.contains(&screen.name));
        if screen.anyone {
            out += &format!("  screen {}\n    who        anyone\n", screen.name);
            for data in sent(program, screen) {
                out += &format!("    can send   {data}\n");
            }
        } else if !covered && !screen.who.is_empty() {
            out += &format!(
                "  screen {}\n    who        {}\n",
                screen.name,
                screen.who.join(", ")
            );
        }
    }
    for api in program.screens.iter().filter(|s| s.api) {
        out += &format!("  api {}\n", api.name);
        out += if report::swedish(program) {
            "    ger uppgifter till en egen sida\n"
        } else {
            "    gives data to a page of your own\n"
        };
        let who = match (api.anyone, api.who.is_empty()) {
            (true, _) => "anyone".into(),
            (_, true) => "everyone without login".into(),
            _ => api.who.join(", "),
        };
        out += &format!("    who        {who}\n");
        for data in sent(program, api) {
            out += &format!("    can send   {data}\n");
        }
    }
    for (label, items) in [("open", &c.public), ("sensitive", &c.sensitive)] {
        if !items.is_empty() {
            out += &format!("  {label:<11}  {}\n", items.join(", "));
        }
    }
    out += &records(program);
    for (label, items) in [
        ("logs", &c.logs),
        ("masks", &c.masks),
        ("sent to map", &c.maps),
    ] {
        if !items.is_empty() {
            out += &format!("  {label:<11}  {}\n", lines(items.iter().collect()));
        }
    }
    out
}

/// Downloads, whose the records are, steps, places and receipts.
fn records(program: &ir::Program) -> String {
    let join = |items: &BTreeSet<String>| items.iter().cloned().collect::<Vec<_>>().join(", ");
    let c = &program.contract;
    let mut out = String::new();
    for data in &program.data {
        for field in &data.fields {
            if matches!(field.base, crate::ast::Base::Image | crate::ast::Base::File) {
                out += &format!(
                    "  encrypted file {}.{} ({:?})\n",
                    data.name, field.name, field.base
                );
            }
        }
    }
    for invites in &program.invites {
        out += &format!("  people page, line {}\n", invites.line);
        out += &format!("    who        {}\n", invites.role);
        out += &format!("    lets in    {}\n", invites.may.join(", "));
    }
    for export in &program.exports {
        let screen = &program.screens[export.screen];
        let who = if export.who.is_empty() {
            &screen.who
        } else {
            &export.who
        };
        let columns = export.columns.iter().flat_map(|c| &c.reads);
        let reads: BTreeSet<_> = columns.map(|(d, f)| format!("{d}.{f}")).collect();
        out += &format!("  download on {}, line {}\n", screen.name, export.line);
        if !who.is_empty() {
            out += &format!("    who        {}\n", who.join(", "));
        }
        let some = export.filter.as_ref().map_or("every", |_| "chosen");
        out += &format!("    records    {some} {}\n", export.data);
        out += &format!("    fields     {}\n", join(&reads));
    }
    for data in &program.data {
        let named = |who: &ir::Audience| {
            let people = who.people.iter().map(|path| path.join("."));
            let all: Vec<_> = people.chain(who.roles.iter().cloned()).collect();
            match all.is_empty() {
                true => "nobody".to_string(),
                false => all.join(", "),
            }
        };
        if let Some(seen) = &data.seen {
            out += &format!(
                "  records of {}\n    seen by    {}\n",
                data.name,
                named(seen)
            );
            let changed = data.changed.as_ref().map_or("nobody".into(), named);
            out += &format!("    changed by {changed}\n");
        }
        for field in data.fields.iter().filter(|f| !f.steps.is_empty()) {
            out += &format!(
                "  steps of {}.{}, each kept with who and when\n",
                data.name, field.name
            );
            for (from, to) in &field.steps {
                out += &format!("    {} to {}\n", plain(from), plain(&to.join(", ")));
            }
        }
        if let Some(room) = report::room(false, data) {
            out += &format!(
                "  places in {}: {room}, and the rest wait in line\n",
                data.name
            );
        }
    }
    for data in &program.data {
        let Some(receipt) = &data.receipt else {
            continue;
        };
        let sent: Vec<_> = data.sent().map(|f| f.name.clone()).collect();
        let changes = match receipt.changes.is_empty() {
            true => "nothing".to_string(),
            false => receipt.changes.join(", "),
        };
        let cancel = if receipt.cancel { "yes" } else { "no" };
        out += &format!("  receipt for {}\n", data.name);
        out += "    who        whoever sent it without logging in, with a code\n";
        out += &format!("    may see    {}\n", sent.join(", "));
        out += &format!("    may change {changes}\n    may cancel {cancel}\n");
    }
    if !program.data.is_empty() {
        out += "  kept\n";
    }
    for data in &program.data {
        let kept = match &data.keep {
            Some(keep) => match &keep.after {
                Some(after) => {
                    let waits = data.fields.iter().any(|f| f.name == *after && f.optional);
                    let empty = if waits {
                        ", and for as long as that is empty"
                    } else {
                        ""
                    };
                    format!("{} days after {after}{empty}", keep.days)
                }
                None => format!("{} days after it is made", keep.days),
            },
            None if data.stays.is_some() => {
                let why = data.stays.as_deref().unwrap_or_default();
                format!("until somebody removes it: {}", plain(why))
            }
            None if program.space.is_some() => "as long as the space".into(),
            None => "nothing says how long".into(),
        };
        out += &format!("    {} {kept}\n", data.name);
    }
    for (line, fields) in &c.telling {
        out += &format!("  the rule on line {line} looks at everybody's {fields}\n");
    }
    out
}

/// What can be filled in on a screen or through an api.
fn sent<'a>(program: &'a ir::Program, screen: &'a ir::Screen) -> impl Iterator<Item = &'a str> {
    let here = |f: &&ir::Form| program.screens[f.screen].name == screen.name;
    program.forms.iter().filter(here).map(|f| f.data.as_str())
}

fn json_strings<'a>(items: impl IntoIterator<Item = &'a str>) -> String {
    let parts: Vec<_> = items.into_iter().map(quote).collect();
    format!("[{}]", parts.join(","))
}

fn json_lines<'a>(items: impl IntoIterator<Item = &'a usize>) -> String {
    let parts: Vec<_> = items.into_iter().map(usize::to_string).collect();
    format!("[{}]", parts.join(","))
}

pub fn json(program: &ir::Program) -> String {
    let rights = rights::facts(program).map_or_else(
        |problem| format!("  {problem}\n"),
        |facts| rights::table(&facts),
    );
    let c = &program.contract;
    let space = match &program.space {
        Some(s) => format!(
            "{{\"data\":{},\"role\":{},\"days\":{}}}",
            quote(&s.data),
            quote(&s.role),
            s.days
        ),
        None => "null".into(),
    };
    let terms = match &program.terms {
        Some(t) => format!("{{\"title\":{}}}", quote(&plain(&t.title))),
        None => "null".into(),
    };
    let purposes: Vec<String> = c
        .purposes
        .iter()
        .map(|p| {
            let basis = p
                .basis
                .as_deref()
                .map_or("null".into(), |b| quote(&plain(b)));
            format!(
                "{{\"name\":{},\"reason\":{},\"basis\":{},\"who\":{},\"uses\":{},\"screens\":{},\"sends\":{},\"logs\":{},\"openHours\":{}}}",
                quote(&p.name),
                quote(&plain(&p.reason)),
                basis,
                json_strings(p.who.iter().map(String::as_str)),
                json_strings(p.uses.iter().map(String::as_str)),
                json_strings(p.screens.iter().map(String::as_str)),
                json_strings(p.sends.iter().map(String::as_str)),
                json_lines(p.logs.iter()),
                p.open.map_or("null".into(), |hours| hours.to_string())
            )
        })
        .collect();
    let mut screens = Vec::new();
    for screen in program.screens.iter().filter(|s| !s.api) {
        let covered = c.purposes.iter().any(|p| p.screens.contains(&screen.name));
        if screen.anyone {
            screens.push(format!(
                "{{\"name\":{},\"anyone\":true,\"who\":[],\"canSend\":{}}}",
                quote(&screen.name),
                json_strings(sent(program, screen))
            ));
        } else if !covered && !screen.who.is_empty() {
            screens.push(format!(
                "{{\"name\":{},\"anyone\":false,\"who\":{},\"canSend\":[]}}",
                quote(&screen.name),
                json_strings(screen.who.iter().map(String::as_str))
            ));
        }
    }
    let apis = program.screens.iter().filter(|s| s.api).map(|api| {
        let who: &[String] = if api.anyone { &[] } else { &api.who };
        format!(
            "{{\"name\":{},\"anyone\":{},\"who\":{},\"canSend\":{}}}",
            quote(&api.name),
            api.anyone,
            json_strings(who.iter().map(String::as_str)),
            json_strings(sent(program, api))
        )
    });
    format!(
        "{{\"app\":{},\"roles\":{},\"text\":{},\"records\":{},\"space\":{},\"terms\":{},\"receivers\":{},\"purposes\":[{}],\"screens\":[{}],\"apis\":[{}],\"open\":{},\"sensitive\":{},\"logs\":{},\"masks\":{},\"maps\":{}}}",
        quote(&program.app),
        json_strings(program.roles.iter().map(String::as_str)),
        quote(&(render(program) + &rights)),
        quote(&records(program)),
        space,
        terms,
        receivers(c),
        purposes.join(","),
        screens.join(","),
        apis.collect::<Vec<_>>().join(","),
        json_strings(c.public.iter().map(String::as_str)),
        json_strings(c.sensitive.iter().map(String::as_str)),
        json_lines(c.logs.iter()),
        json_lines(c.masks.iter()),
        json_lines(c.maps.iter())
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compile;

    #[test]
    fn renders_purposes_screens_and_open_fields() {
        let source = r#"app DayTrip
roles Organiser, Driver

data Guest {
  name: public Text
  number: Text
  keep 90 days
}

purpose Contact {
  reason "Call if the bus is late"
  uses Guest.number
  who Organiser, Driver
}

screen Contacts for Contact {
  form Guest "Add a guest"
  list Guest {
    text name
    phone number
  }
}

screen Overview who anyone {
  list Guest { text name }
}
"#;
        let program = compile(source).unwrap();
        let text = render(&program);
        assert!(text.starts_with("DayTrip\n"));
        assert!(text.contains("  purpose Contact\n"));
        assert!(text.contains("    reason     Call if the bus is late\n"));
        assert!(text.contains("    basis      not stated\n"));
        assert!(text.contains("    who        Organiser, Driver\n"));
        assert!(text.contains("    uses       Guest.number\n"));
        assert!(text.contains("    shown in   Contacts\n"));
        assert!(text.contains("  screen Overview\n    who        anyone\n"));
        assert!(text.contains("  open         Guest.name\n"));
    }

    #[test]
    fn escapes_control_characters_in_contract_texts() {
        assert_eq!(plain("line1\nline2"), "line1\\u{a}line2");
    }

    #[test]
    fn renders_json_with_plain_text_and_structured_fields() {
        let source = r#"app DayTrip
roles Organiser, Driver

data Guest {
  name: public Text
  number: Text
  keep 90 days
}

purpose Contact {
  reason "Call if the bus is late"
  uses Guest.number
  who Organiser, Driver
}

screen Contacts for Contact {
  form Guest "Add a guest"
  list Guest {
    text name
    phone number
  }
}

screen Overview who anyone {
  list Guest { text name }
}
"#;
        let program = compile(source).unwrap();
        let data = json(&program);
        assert!(data.contains("\"app\":\"DayTrip\""));
        assert!(data.contains("\"roles\":[\"Organiser\",\"Driver\"]"));
        assert!(data.contains("\"name\":\"Contact\""));
        assert!(data.contains("\"reason\":\"Call if the bus is late\""));
        assert!(data.contains("\"basis\":null"));
        assert!(data.contains("\"uses\":[\"Guest.number\"]"));
        assert!(data.contains("\"screens\":[\"Contacts\"]"));
        assert!(data.contains("\"name\":\"Overview\",\"anyone\":true"));
        assert!(data.contains("\"open\":[\"Guest.name\"]"));
        assert!(data.contains("\"text\":\"DayTrip\\n"));
    }
}
