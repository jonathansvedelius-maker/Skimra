//! Receipts for people without an account: what the app may say about them, and what is stopped.
use skimra::rights::{HOLDER, compare, facts};
use skimra::{codegen, compile, format, report};

/// `line` is the receipt, `data` more in the same data, `button` in the list that the board sees.
fn app(line: &str, data: &str, button: &str) -> String {
    // A name for the record that nothing uses is stopped.
    let name = if data.contains("mine.") {
        " as mine"
    } else {
        ""
    };
    format!(
        r#"app A roles Board
data Signup{name} {{
  day: public Date name: Text phone: optional Text
  state: Choice("New", "Done") = "New" secret: personal Int = 0
  {line} {data} keep 90 days
}}
data Note {{ text: Text open: public Text keep 90 days }}
purpose P {{ reason "Needed for testing" uses Signup.name, Signup.phone, Signup.secret, Note.text who Board }}
screen Out for P who anyone {{ form Signup }}
screen In for P {{
  form Note list Note {{ text text text open }}
  list Signup {{ text name phone phone text secret text day text state
    button "State" {{ state = "Done" }} button "Secret" {{ secret = 1 }} {button} }}
}}"#
    )
}

/// The same, where the data says who sees each record.
fn owned(source: &str) -> String {
    source
        .replace("  receipt", "  seen by Board changed by Board receipt")
        .replace(
            "open: public Text keep 90 days }",
            "open: public Text seen by Board changed by Board keep 90 days }",
        )
}

fn codes(source: &str) -> Vec<&'static str> {
    let found = compile(source).err().unwrap_or_default();
    found.iter().map(|d| d.code).collect()
}

const ALL: &str = "receipt may change day, name, phone and cancel";

#[test]
fn a_receipt_says_what_may_be_done() {
    for (line, js) in [
        ("receipt may see", "{changes: [], cancel: false}"),
        ("receipt may cancel", "{changes: [], cancel: true}"),
        (
            "receipt may change phone",
            "{changes: [\"phone\"], cancel: false}",
        ),
        (
            ALL,
            "{changes: [\"day\", \"name\", \"phone\"], cancel: true}",
        ),
    ] {
        for source in [app(line, "", ""), owned(&app(line, "", ""))] {
            let program = compile(&source).unwrap_or_else(|d| panic!("{line}: {}", d[0].message));
            let code = codegen::program(&program);
            assert!(code.contains(&format!("receipt: {js}")), "{line}: {code}");
        }
    }
    // Nothing by default.
    let without = codegen::program(&compile(&app("", "", "")).unwrap());
    assert!(!without.contains("receipt: {"));
    // It is still a name that a field can have.
    let field = "app A data D { receipt: public Text may: public Text } screen S { form D list D { text receipt text may } }";
    assert_eq!(codes(field), Vec::<&str>::new());
}

#[test]
fn a_receipt_that_makes_no_sense_is_stopped() {
    for (line, code) in [
        ("receipt may", "E010"),
        ("receipt may remove", "E010"),
        ("receipt may change phone and name", "E010"),
        ("receipt may change state", "E151"),
        ("receipt may change secret", "E151"),
        ("places 1 receipt may change placed", "E144"),
        ("receipt may change nothing", "E053"),
        ("receipt may change phone, phone", "E021"),
        ("receipt may see receipt may cancel", "E010"),
    ] {
        let found = codes(&app(line, "", ""));
        assert!(found.contains(&code), "{line}: {found:?}");
    }
    let closed = app(ALL, "", "").replace(
        "screen Out for P who anyone { form Signup }",
        "screen Out for P { form Signup }",
    );
    assert!(codes(&closed).contains(&"E150"));
    let nobody =
        "app A data D { t: public Text receipt may cancel } screen S { form D list D { text t } }";
    assert!(codes(nobody).contains(&"E150"));
    let linked = app(ALL, "", "").replace(
        "open: public Text keep 90 days }",
        "open: public Text s: Signup keep 90 days }",
    );
    assert!(codes(&linked).contains(&"E152"));
    let page = app(ALL, "", "").replace("screen In", "screen receipt");
    assert!(codes(&page).contains(&"E021"));
}

#[test]
fn nothing_else_shows_through_a_receipt() {
    for (data, button, code) in [
        // The answer of a rule, about the same record or others.
        ("check phone != \"\" or secret == 0 \"No.\"", "", "P030"),
        (
            "check count(Signup where day == mine.day and secret > 0) < 2 \"No.\"",
            "",
            "P030",
        ),
        // What a button writes where they can read it.
        (
            "",
            "button \"X\" { if secret > 0 { name = \"x\" } }",
            "P031",
        ),
        (
            "",
            "button \"X\" { let copied = name change Signup where day == mine2.day { name = copied } }",
            "P031",
        ),
        // That the record is gone.
        ("", "if secret > 0 { button \"X\" { remove } }", "P032"),
    ] {
        let source = app(ALL, data, button).replace("list Signup {", "list Signup as mine2 {");
        // The name is only there for the one that needs it.
        let source = if button.contains("mine2") {
            source
        } else {
            source.replace(" as mine2", "")
        };
        let found = codes(&source);
        assert!(found.contains(&code), "{data} {button}: {found:?}");
    }
    for (data, button) in [
        ("check phone != \"\" or name != \"\" \"Write one.\"", ""),
        (
            "check count(Signup where day == mine.day) < 9 \"Full.\"",
            "",
        ),
        // Only the first time, when nobody can have written anything there.
        ("", "button \"X\" asks name, phone"),
        ("", "button \"X\" { remove }"),
        (
            "",
            "button \"X\" { add Signup { day = today name = name } }",
        ),
    ] {
        let found = codes(&app(ALL, data, button));
        assert!(
            !found.iter().any(|c| c.starts_with("P03")),
            "{data} {button}: {found:?}"
        );
    }
    // With seen by, a field with a default value is for those it names, and a rule must not tell about it.
    let status = app(ALL, "check state == \"New\" or phone != \"\" \"No.\"", "");
    assert!(!codes(&status).contains(&"P030"));
    assert!(codes(&owned(&status)).contains(&"P030"));
    let moved = app(
        ALL,
        "",
        "if state == \"Done\" { button \"X\" { name = \"x\" } }",
    );
    assert!(codes(&owned(&moved)).contains(&"P031"));
}

#[test]
fn a_comparison_tells_when_a_receipt_gives_more() {
    let see = app("receipt may see", "", "");
    let more = |old: &str, new: &str| {
        let programs = [compile(old).unwrap(), compile(new).unwrap()];
        let [before, after] = programs.each_ref().map(|p| facts(p).unwrap());
        let changes = compare(&before, &after);
        let kinds: Vec<_> = changes
            .iter()
            .filter(|c| c.fact.who == HOLDER)
            .map(|c| (c.kind, c.fact.action.clone()))
            .collect();
        (
            kinds,
            report::compared(&programs[0], &programs[1], &changes, &[]),
        )
    };
    let (kinds, said) = more(&app("", "", ""), &see);
    assert!(kinds.contains(&("MORE", "see".into())), "{kinds:?}");
    let first = "MORE Whoever has a receipt, without logging in, on \"See what you sent\"";
    assert!(said.contains(first), "{said}");
    assert!(
        said.contains("Can see \"Day\", \"Name\" and \"Phone\". Applies only to their own Signup."),
        "{said}"
    );
    let (kinds, said) = more(&see, &app("receipt may change phone and cancel", "", ""));
    for action in ["change", "remove"] {
        assert!(kinds.contains(&("MORE", action.into())), "{kinds:?}");
    }
    assert!(
        said.contains("Can change \"Phone\". Applies only to their own Signup."),
        "{said}"
    );
    let (kinds, _) = more(&app(ALL, "", ""), &see);
    assert!(kinds.iter().all(|(kind, _)| *kind == "LESS"), "{kinds:?}");
    // One more question in the form is one more thing that a receipt shows.
    let wider = see
        .replace("name: Text phone", "name: Text extra: Text phone")
        .replace("uses Signup.name", "uses Signup.extra, Signup.name")
        .replace("text name phone", "text extra text name phone");
    let (kinds, said) = more(&see, &wider);
    assert_eq!(kinds, vec![("MORE", "see".to_string())]);
    assert!(said.contains("Can see \"Extra\""), "{said}");
}

#[test]
fn a_receipt_is_a_line_of_its_own() {
    let made = format::format(
        "app A data D { t: Text seen by B receipt may change t, u and cancel u: Text keep 90 days }",
    )
    .unwrap();
    assert!(
        made.contains("\n  receipt may change t, u and cancel\n"),
        "{made}"
    );
    let named = "app A\n\ndata D {\n  receipt may cancel\n  receipt: Text\n}\n";
    assert_eq!(format::format(named).unwrap(), named);
}

/// From an independent review: what is written can also tell who works there, or what a role has noted.
#[test]
fn a_receipt_does_not_tell_who_presses_a_button() {
    let app = |inside: &str| {
        format!(
            r#"app A roles Staff
data Signup {{ name: Text phone: Text status: Choice("New", "Flagged") = "New" seen by Staff changed by Staff receipt may see keep 90 days }}
purpose P {{ reason "Needed for testing" uses Signup.name, Signup.phone who Staff }}
screen Out for P who anyone {{ form Signup }}
screen In for P {{ list Signup {{ text name text phone text status button "Flag" {{ status = "Flagged" }} {inside} }} }}"#
        )
    };
    for inside in [
        r#"button "X" { phone = me }"#,
        r#"button "X" { let who = me phone = who }"#,
        r#"button "X" { if me == "Alice" { phone = "1" } }"#,
        r#"if me == "Alice" { button "X" { phone = "1" } }"#,
        r#"if status == "Flagged" { button "X" asks name }"#,
    ] {
        let found = codes(&app(inside));
        assert!(found.contains(&"P031"), "{inside}: {found:?}");
    }
    for inside in [
        r#"button "X" asks name, phone"#,
        r#"button "X" { phone = "1" }"#,
    ] {
        let found = codes(&app(inside));
        assert!(found.is_empty(), "{inside}: {found:?}");
    }
}

/// Found by tests/leaks.mjs. That a button is there only for some shows in the receipt when it asks for something.
#[test]
fn a_receipt_does_not_tell_who_is_asked() {
    let app = |inside: &str| {
        format!(
            r#"app A roles Staff
data Signup {{ name: Text day: public Date note: personal Int = 0 by: Text = me receipt may see keep 90 days }}
purpose P {{ reason "Needed for testing" uses Signup.name, Signup.note, Signup.by who Staff }}
screen Out for P who anyone {{ form Signup }}
screen In for P {{ list Signup {{ text name text day text note text by button "Note" asks note }} {inside} }}"#
        )
    };
    for field in ["name", "day"] {
        for around in [
            r#"list Signup { if me == "Bo" { BUTTON } }"#,
            r#"list Signup where me == "Bo" { BUTTON }"#,
            r#"if me == "Bo" { list Signup { BUTTON } }"#,
            r#"list Signup where by == me { BUTTON }"#,
            r#"list Signup where note == 1 { BUTTON }"#,
        ] {
            let button = format!(r#"button "X" asks {field}"#);
            let inside = around.replace("BUTTON", &button);
            assert_eq!(codes(&app(&inside)), ["P031"], "{inside}");
            // What the receipt does not show may be asked for there.
            let inside = around.replace("BUTTON", r#"button "X" asks note"#);
            assert!(!codes(&app(&inside)).contains(&"P031"), "{inside}");
        }
        let inside = format!(r#"list Signup where day > today {{ button "X" asks {field} }}"#);
        assert_eq!(codes(&app(&inside)), Vec::<&str>::new(), "{inside}");
    }
}
