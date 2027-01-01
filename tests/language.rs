use skimra::{codegen, compile, diff};

const EXAMPLE: &str = include_str!("../examples/tickets.skim");

/// Without S019, because most programs here have fields that nothing changes. It has its own test.
fn codes(source: &str) -> Vec<(&'static str, usize)> {
    compile(source)
        .err()
        .unwrap_or_default()
        .iter()
        .filter(|d| d.code != "S019")
        .map(|d| (d.code, d.span.line))
        .collect()
}

/// An app where `action` is in the button on line 4 and `extra` is on line 1.
fn app(extra: &str, action: &str) -> String {
    format!(
        "app A purpose W {{ reason \"Needed for testing\" uses P.name }} {extra}\ndata P {{ title: public Text name: personal Text count: Int = 0 done: Bool = false keep 90 days }}\nscreen S for W {{ form P list P where not done {{ text title text name text count\nbutton \"B\" {{ {action} }} }} }}"
    )
}

fn accepted(extra: &str, action: &str) {
    assert_eq!(codes(&app(extra, action)), vec![], "{extra} / {action}");
}

fn rejected(extra: &str, action: &str, code: &str) {
    let found = codes(&app(extra, action));
    assert!(
        found.iter().any(|(c, _)| *c == code),
        "expected {code}, got {found:?}: {extra} / {action}"
    );
}

#[test]
fn example_compiles() {
    assert_eq!(codes(EXAMPLE), vec![]);
}

#[test]
fn direct_leak_points_at_the_line() {
    let source = EXAMPLE.replace("log(\"Done: \" + title)", "log(name)");
    assert_eq!(codes(&source), vec![("P001", 23)]);
}

#[test]
fn leaks_are_stopped() {
    for (extra, action, code) in [
        ("", "log(\"a\" + name)", "P001"),
        ("", "log(it.name)", "P001"),
        ("", "let x = name log(x)", "P001"),
        ("", "log(name == \"Anna\")", "P001"),
        ("", "title = name", "P002"),
        ("", "if name == \"Anna\" { log(\"yes\") }", "P003"),
        (
            "",
            "if name == \"Anna\" { count = 1 } else { count = 2 }",
            "P003",
        ),
        ("", "if name == \"Anna\" { remove }", "P003"),
        ("", "if name == \"A\" { if done { log(\"yes\") } }", "P003"),
        (
            "fn f(x: personal Text) -> Text { return x }",
            "log(f(name))",
            "P004",
        ),
        (
            "fn f(x: personal Text) -> Bool { if x == \"A\" { return done() } return not done() } fn done() -> Bool { return 1 < 2 }",
            "log(f(name))",
            "P004",
        ),
        (
            "fn f(x: Text) -> Text { return x + \"!\" }",
            "log(f(name))",
            "P005",
        ),
        (
            "fn f(x: Text) uses log { log(x) }",
            "if name == \"A\" { f(title) }",
            "P003",
        ),
        (
            "fn f() -> Bool uses log { log(\"yes\") return 1 < 2 }",
            "if name == \"A\" and f() { done = true }",
            "P003",
        ),
        (
            "fn f(x: personal Text) uses log { if x == \"A\" { return } log(\"not A\") }",
            "f(name)",
            "P003",
        ),
        ("fn f(p: P) uses log { log(p.name) }", "f(it)", "P001"),
    ] {
        rejected(extra, action, code);
    }
}

#[test]
fn personal_filter_taints_the_whole_list() {
    let source = "app A data P { name: Text keep 90 days } purpose W { reason \"Needed for testing\" uses P.name } screen S for W { form P list P where name == \"A\" { text name button \"B\" { log(\"hit\") } } }";
    assert_eq!(codes(source), vec![("P003", 1)]);
}

#[test]
fn safe_flows_are_allowed() {
    accepted("", "log(title)");
    accepted("", "log(mask(name))");
    accepted("", "name = name + title");
    accepted("", "if name == \"A\" { name = \"B\" } log(\"finished\")");
    accepted(
        "fn f(x: personal Text) -> personal Text { return x + \"!\" }",
        "name = f(name)",
    );
}

#[test]
fn functions_must_declare_logging() {
    rejected("fn f() { log(\"a\") }", "f()", "E041");
    rejected(
        "fn f() uses log { log(\"a\") } fn g() { f() }",
        "g()",
        "E041",
    );
}

/// One protected field `x`, a purpose with `body` and a button with `action`.
fn purpose(body: &str, action: &str) -> String {
    format!(
        "app A data P {{ x: Text keep 90 days }}\npurpose W {{ {body} }}\nscreen S for W {{ form P list P {{ text x button \"B\" {{ {action} }} }} }}"
    )
}

const REASON: &str = "reason \"Needed for testing\"";

#[test]
fn protected_fields_need_a_purpose_that_lists_them() {
    let without = "app A data P { x: Text keep 90 days } screen S { form P list P { text x } }";
    assert_eq!(codes(without), vec![("P006", 1)]);
    let public = "app A data P { x: public Text } screen S { form P list P { text x } }";
    assert_eq!(codes(public), vec![]);
    assert_eq!(codes(&purpose(REASON, "remove")), vec![("P006", 3)]);
    assert_eq!(
        codes(&purpose(&format!("{REASON} uses P.x"), "remove")),
        vec![]
    );
}

#[test]
fn a_form_or_a_function_cannot_go_around_the_purpose() {
    let form = "app A data P { a: public Text b: Text keep 90 days } purpose W { reason \"Needed for testing\" uses P.b }\nscreen S { form P }\nscreen T for W { list P { text a text b } }";
    assert_eq!(codes(form), vec![("P006", 2)]);
    let function = "app A data P { a: public Text b: Text keep 90 days } purpose W { reason \"Needed for testing\" uses P.b }\nfn g(p: P) -> personal Text { return p.b } fn f(p: P) -> personal Text { return g(p) + \"!\" }\nscreen S { list P { text a text f(it) } }\nscreen T for W { form P list P { text b } }";
    assert_eq!(codes(function), vec![("P006", 3)]);
    let write = "app A data P { a: public Text b: personal Text = \"\" keep 90 days }\nscreen S { form P list P { text a button \"B\" { b = a } } }";
    assert_eq!(codes(write), vec![("P006", 2)]);
}

#[test]
fn the_purpose_decides_whether_protected_values_may_be_logged() {
    let closed = format!("{REASON} uses P.x");
    let open = format!("{closed} to log");
    assert_eq!(codes(&purpose(&closed, "log(x)")), vec![("P001", 3)]);
    assert_eq!(codes(&purpose(&closed, "log(mask(x))")), vec![]);
    assert_eq!(codes(&purpose(&open, "log(x)")), vec![]);
    assert_eq!(
        codes(&purpose(&open, "if x == \"A\" { log(\"yes\") }")),
        vec![]
    );
    // One screen's permission must not open the log for another screen.
    let other = format!(
        "{}\npurpose V {{ {closed} }}\nscreen T for V {{ list P {{ button \"C\" {{ log(x) }} }} }}",
        purpose(&open, "log(x)")
    );
    assert_eq!(codes(&other), vec![("P001", 5)]);
}

#[test]
fn a_purpose_may_not_allow_more_than_the_app_needs() {
    let wide = format!("{REASON} uses P.x to log");
    assert_eq!(codes(&purpose(&wide, "remove")), vec![("S016", 2)]);
    let unused = "app A data P { a: public Text b: Text keep 90 days } purpose W { reason \"Needed for testing\" uses P.b } purpose V { reason \"Needed for testing\" uses P.b } screen S for W { form P list P { text a text b } }";
    assert_eq!(codes(unused), vec![("S016", 1)]);
}

#[test]
fn purposes_are_checked_themselves() {
    for (body, code) in [
        ("uses P.x", "E024"),
        ("reason \"ok\" uses P.x", "E024"),
        ("reason \"Needed for testing\" uses P.y", "E053"),
        ("reason \"Needed for testing\" uses P.x to ai", "E022"),
    ] {
        let found = codes(&purpose(body, "remove"));
        assert!(found.iter().any(|(c, _)| *c == code), "{body}: {found:?}");
    }
    let missing = "app A data P { x: public Text } screen S for Nope { form P list P { text x } }";
    assert_eq!(codes(missing), vec![("E025", 1)]);
    let open = "app A data P { x: public Text } purpose W { reason \"Needed for testing\" uses P.x } screen S for W { form P list P { text x } }";
    assert!(codes(open).contains(&("S017", 1)));
}

#[test]
fn open_fields_are_listed_in_the_contract() {
    let source = "app A data P { name: public Text } screen S { form P list P { text name } }";
    assert_eq!(compile(source).unwrap().contract.public, vec!["P.name"]);
    let needless = "app A data P { title: public Text count: public Int = 0 } screen S { form P list P { text title text count } }";
    assert_eq!(codes(needless), vec![("S015", 1)]);
    let both = "app A data P { name: public personal Text } screen S { form P }";
    assert_eq!(codes(both), vec![("E015", 1)]);
}

#[test]
fn types_are_checked() {
    rejected("", "count = \"one\"", "E050");
    rejected("", "title = title + 1", "E050");
    rejected("", "if count { remove }", "E050");
    rejected("", "unknown = 1", "E036");
    rejected("", "log(it)", "E051");
    rejected(
        "fn f() -> Int { if 1 < 2 { return 1 } }",
        "count = f()",
        "E033",
    );
    accepted("", "count = count * 2 - -1");
}

#[test]
fn slop_is_stopped() {
    for (extra, action, code) in [
        ("", "let x = 1 remove", "S010"),
        ("fn f() -> Int { return 1 }", "remove", "S010"),
        (
            "fn f() -> Int { return g() + 1 } fn g() -> Int { return f() + 1 }",
            "remove",
            "E057",
        ),
        (
            "fn f() -> Int { return 1 let x = 2 }",
            "count = f()",
            "S012",
        ),
        ("fn f() -> Int { return 1 }", "f()", "S013"),
        ("", "log(mask(title))", "S014"),
        (
            "fn f(a: Int) -> Int { return a + 1 } fn g(b: Int) -> Int { return b + 1 }",
            "count = f(1) + g(1) done = true",
            "S020",
        ),
        (
            "fn f(a: Int) -> Int { return a + 1 } fn g(b: Int) -> Int { return f(b) }",
            "count = g(1)",
            "S021",
        ),
        ("", "", "S030"),
        ("", "if done { }", "S030"),
        ("", "if true { remove }", "S031"),
        (
            "fn f(a: Int) -> Bool { if a > 1 { return true } else { return false } }",
            "done = f(1)",
            "S032",
        ),
        ("", "if done == true { remove }", "S033"),
        ("", "done = not not done", "S033"),
        ("", "title = \"Done ✅\"", "S040"),
    ] {
        rejected(extra, action, code);
    }
}

#[test]
fn unused_personal_field_is_stopped() {
    let source = "app A data P { title: public Text ssn: Text = \"\" } screen S { form P list P { text title } }";
    assert_eq!(codes(source), vec![("S011", 1)]);
}

#[test]
fn comments_must_give_one_line_of_reason() {
    let with = |comment: &str| codes(&EXAMPLE.replace("  form ", &format!("{comment}\n  form ")));
    assert_eq!(with("// Shows the form"), vec![("S001", 17)]);
    assert_eq!(with("// done = true"), vec![("S001", 17)]);
    assert_eq!(with("// why:"), vec![("S001", 17)]);
    assert_eq!(with("// why: New tickets are most common"), vec![]);
    assert_eq!(with("// why: one\n// why: two"), vec![("S002", 18)]);
}

#[test]
fn personal_fields_are_found_by_name() {
    use skimra::detect::{Kind, kind};
    for name in [
        "namn",
        "Förnamn",
        "personnummer",
        "patient_namn",
        "kundEpost",
        "telefon",
        "hemadress",
    ] {
        assert_eq!(kind(name), Some(Kind::Ordinary), "{name}");
    }
    assert_eq!(kind("diagnos"), Some(Kind::Sensitive));
    for name in [
        "titel",
        "klar",
        "antal",
        "produktnamn",
        "filnamn",
        "status",
        "mobilitet",
    ] {
        assert_eq!(kind(name), None, "{name}");
    }
}

#[test]
fn hostile_input_gives_errors_not_crashes() {
    let deep = format!(
        "app A screen S {{ text {}1{} }}",
        "(".repeat(5000),
        ")".repeat(5000)
    );
    assert_eq!(codes(&deep)[0].0, "E013");
    let long = format!("app A screen S {{ text 1{} }}", " + 1".repeat(5000));
    assert_eq!(codes(&long)[0].0, "E013");
    for source in [
        "",
        "app",
        "app A screen",
        "app A screen S { text \"",
        "app A screen S { text 99999999999999999999 }",
        "app A §",
        "app A screen S { button",
    ] {
        assert!(!codes(source).is_empty(), "{source}");
    }
    let crlf = EXAMPLE.replace("\r\n", "\n").replace('\n', "\r\n");
    assert_eq!(codes(&format!("\u{feff}{crlf}")), vec![]);
}

#[test]
fn names_can_use_any_alphabet() {
    for name in ["Ärende", "名前", "заявка"] {
        let source = EXAMPLE
            .replace("Ticket ", &format!("{name} "))
            .replace("Ticket.", &format!("{name}."));
        assert_eq!(codes(&source), vec![], "{name}");
    }
}

#[test]
fn text_cannot_break_out_of_generated_code() {
    let source = app(
        "",
        r#"title = "\"; process.exit() //\n\\" count = 1 done = true"#,
    );
    let code = codegen::program(&compile(&source).expect("valid"));
    assert!(
        code.contains(r#"it["title"] = "\"; process.exit() //\n\\";"#),
        "{code}"
    );
}

#[test]
fn diff_separates_small_changes_from_rewrites() {
    let spaced = EXAMPLE.replace("  text title", "      text   title");
    assert_eq!(diff::diff(EXAMPLE, &spaced).unwrap(), vec![]);

    let small = diff::diff(EXAMPLE, &EXAMPLE.replace("\"Delete\"", "\"Erase\"")).unwrap();
    assert_eq!(small.len(), 1);
    assert_eq!(
        (
            small[0].name.as_str(),
            small[0].added,
            small[0].removed,
            small[0].rewritten
        ),
        ("screen Done", 1, 1, false)
    );

    let start = EXAMPLE.find("screen Open").unwrap();
    let end = EXAMPLE.find("screen Done").unwrap();
    let rewritten = format!(
        "{}screen Open {{ heading \"New\" }}\n{}",
        &EXAMPLE[..start],
        &EXAMPLE[end..]
    );
    let big = diff::diff(EXAMPLE, &rewritten).unwrap();
    assert!(big.len() == 1 && big[0].rewritten, "{big:?}");
}

/// Two purposes. The button on line 4 belongs to a screen for W, which uses both fields.
fn roles(note_reader: &str, action: &str) -> String {
    format!(
        "app A roles X, Y data P {{ a: Text b: Text keep 90 days }}\npurpose W {{ {REASON} uses P.a, P.b who X }}\npurpose V {{ {REASON} uses {note_reader} who Y }}\nscreen S for W {{ form P list P {{ text a text b button \"B\" {{ {action} }} }} }}\nscreen T for V {{ list P {{ {} }} }}",
        note_reader.replace("P.", "text ").replace(',', "")
    )
}

#[test]
fn everything_must_say_who_when_the_app_has_roles() {
    const HELPDESK: &str = include_str!("../examples/helpdesk.skim");
    assert_eq!(codes(HELPDESK), vec![]);
    assert_eq!(
        codes(&HELPDESK.replace(" who Admin", "")),
        vec![("E026", 28)]
    );
    assert_eq!(
        codes(&HELPDESK.replace("  who Staff\n", "\n")),
        vec![("E026", 12)]
    );
    assert_eq!(
        codes(&HELPDESK.replace("who Admin", "who Boss")),
        vec![("E027", 28)]
    );
    assert_eq!(
        codes(&HELPDESK.replace("for Contact {", "for Contact who Admin {")),
        vec![("E028", 18)]
    );
    assert_eq!(
        codes(&HELPDESK.replace("who Admin", "who Staff")),
        vec![("S010", 3)]
    );
}

#[test]
fn a_value_cannot_reach_another_role_through_another_field() {
    assert_eq!(codes(&roles("P.b", "remove")), vec![]);
    for action in [
        "b = a",
        "let x = a b = x",
        "b = b + a",
        "if a == \"A\" { b = \"yes\" }",
    ] {
        assert_eq!(codes(&roles("P.b", action)), vec![("P007", 4)], "{action}");
        // The other purpose may already see the source, so nothing new is revealed.
        assert_eq!(codes(&roles("P.a, P.b", action)), vec![], "{action}");
    }
    assert_eq!(codes(&roles("P.b", "b = b + \"!\"")), vec![]);
    assert_eq!(codes(&roles("P.b", "b = mask(a)")), vec![]);
    let through_function = roles("P.b", "b = f(it)").replace(
        "roles X, Y",
        "roles X, Y fn f(p: P) -> personal Text { return p.a + \"!\" }",
    );
    assert_eq!(codes(&through_function), vec![("P007", 4)]);
    let through_filter =
        roles("P.b", "b = \"yes\"").replace("form P list P {", "form P list P where a == \"A\" {");
    assert_eq!(codes(&through_filter), vec![("P007", 4)]);
}

#[test]
fn a_condition_without_variables_is_stopped() {
    for cond in [
        "1 < 2",
        "not (1 == 2)",
        "\"a\" == \"b\"",
        "1 + 1 > 3 or 2 > 1",
    ] {
        assert_eq!(
            codes(&format!(
                "app A screen S {{ if {cond} {{ text \"yes\" }} }}"
            )),
            vec![("S031", 1)],
            "{cond}"
        );
    }
    assert_eq!(
        codes("app A data P { n: public Int } screen S { form P list P where 1 < 2 { text n } }"),
        vec![("S031", 1)]
    );
}

#[test]
fn a_function_cannot_call_itself() {
    let app = |funcs: &str| format!("app A {funcs}\nscreen S {{ text f(3) }}");
    assert_eq!(
        codes(&app(
            "fn f(n: Int) -> Int { if n < 1 { return 1 } return f(n - 1) + f(n - 1) }"
        )),
        vec![("E057", 1)]
    );
    assert_eq!(
        codes(&app(
            "fn f(n: Int) -> Int { return g(n) + 1 } fn g(n: Int) -> Int { return f(n) + 2 }"
        )),
        vec![("E057", 1), ("E057", 1)]
    );
    assert_eq!(
        codes(&app(
            "fn f(n: Int) -> Int { return g(n) + g(1) } fn g(n: Int) -> Int { return n + 2 }"
        )),
        vec![]
    );
}

/// Attempts to get `a` out, each with a purpose for `a` but no right to log it.
#[test]
fn known_ways_around_the_protection_are_stopped() {
    let app = |funcs: &str, list: &str| {
        format!(
            "app A data P {{ a: Text o: public Text n: Int = 0 keep 90 days }} purpose W {{ {REASON} uses P.a }}\n{funcs}\nscreen S for W {{ form P list P {list} }}"
        )
    };
    let button = |body: &str| format!("{{ text a text o text n button \"B\" {{ {body} }} }}");
    for (funcs, list, code) in [
        ("", button("o = a"), "P002"),
        ("", button("let x = a + \"!\" o = x"), "P002"),
        ("", button("if a == \"x\" { o = \"yes\" }"), "P003"),
        ("", button("if a == \"x\" { remove }"), "P003"),
        ("", button("if a == \"x\" { n = 1 } else { n = 2 }"), "P003"),
        ("", button("if n == 0 { if a == \"x\" { log(\"yes\") } }"), "P003"),
        ("", button("let hit = a == \"x\" if not hit { log(\"no\") }"), "P003"),
        ("", format!("where a == \"x\" {}", button("n = 1")), "P003"),
        ("", format!("where n == 0 and a == \"x\" {}", button("log(\"yes\")")), "P003"),
        ("", "{ text o text n if a == \"x\" { button \"B\" { n = 1 } } else { button \"C\" { n = 2 } } }".into(), "P003"),
        ("fn f(p: P) -> Text { return p.a }", button("o = f(it)"), "P004"),
        ("fn f(p: P) -> Bool { if p.a == \"x\" { return true } return p.n == 9 }", button("if f(it) { log(\"yes\") }"), "P004"),
        ("fn f(p: P) -> P { return p }", button("o = f(it).a"), "P002"),
        ("fn f(t: Text) -> Text { return t + \"!\" }", button("o = f(a)"), "P005"),
        ("fn f(p: P) uses log { log(p.a) }", button("f(it)"), "P001"),
        ("fn f(p: P) uses log { if p.a == \"x\" { log(\"yes\") } }", button("f(it)"), "P003"),
        ("fn f(p: P) uses log { if p.a == \"x\" { return } log(\"no\") }", button("f(it)"), "P003"),
        ("fn g() -> Bool uses log { log(\"yes\") return true }", button("if a == \"x\" and g() { n = 1 }"), "P003"),
    ] {
        let source = app(funcs, &list);
        let found = codes(&source);
        assert!(found.iter().any(|(c, _)| *c == code), "{code}: {found:?}\n{source}");
    }
}

#[test]
fn sql_pushdown_and_projection_keep_js_fallback_safe() {
    let pushed =
        codegen::program(&compile(include_str!("../examples/helpdesk.skim")).expect("valid"));
    assert!(pushed.contains(r#"indexes: ["done"]"#), "{pushed}");
    assert!(
        pushed.contains(r#"{where: "\"done\" = 0", params: [], test: null, columns: ["name", "title"], order: []}"#),
        "{pushed}"
    );
    assert!(
        pushed.contains(
            r#"{where: "\"done\" = 1", params: [], test: null, columns: ["title"], order: []}"#
        ),
        "{pushed}"
    );

    let fallback = r#"
app Filter
data Item {
  title: public Text
  count: Int = 1
}
fn label(item: Item) -> Text { return item.title }
screen Main {
  form Item
  list Item where title == "a\"b" { text label(it) button "More" { count = 2 } }
  list Item where count * 2 > 1 { text title }
}
"#;
    let code = codegen::program(&compile(fallback).expect("valid"));
    assert!(
        code.contains(r#"{where: "(\"title\" = ?)", params: [rt.stored("a\"b")], test: null, columns: null, order: []}"#),
        "{code}"
    );
    assert!(
        code.contains(
            r#"test: (it) => (rt.int(it["count"] * 2) > 1), columns: ["count", "title"]"#
        ),
        "{code}"
    );
}

#[test]
fn values_in_texts_keep_their_place_and_protection() {
    accepted("", "log(\"{title} has {count + 1}, done: {done}\")");
    accepted("", "title = \"\\{title}\"");
    accepted("", "title = \"{count(P where title == \"a}b\")} left\"");
    rejected("", "log(\"Hello {name}\")", "P001");
    rejected("", "title = \"{name}\"", "P002");
    rejected("", "title = \"{title}\"", "S034");
    rejected("", "title = \"{title\"", "E005");
    rejected("", "title = \"{}\"", "E005");
    rejected("", "title = \"{title count}\"", "E010");
    let source = app("", "title = \"a {nothing} b\"");
    let diags = compile(&source).expect_err("nothing does not exist");
    let line = source
        .lines()
        .nth(diags[0].span.line - 1)
        .expect("the line exists");
    let marked: String = line.chars().skip(diags[0].span.col - 1).take(7).collect();
    assert_eq!(marked, "nothing");
}

#[test]
fn dates_choices_and_labels_are_checked() {
    let app = |fields: &str, body: &str| {
        format!(
            "app A data P {{ t: public Text {fields} }}\nscreen S {{ form P list P {{ text t {body} }} }}"
        )
    };
    let due = "due: public Date";
    for (fields, body, want) in [
        (due, "text due if due < today { text \"late\" }", None),
        (due, "text due + 7 text due - today text \"{due}\"", None),
        (due, "if due == 2026-02-29 { text \"x\" }", Some("E006")),
        (due, "if due > 3 { text \"x\" }", Some("E050")),
        (due, "text due * 2", Some("E050")),
        (due, "text due == \"2026-01-01\"", Some("E050")),
        (
            "s: public Choice(\"Low\", \"High\")",
            "if s == \"High\" { text s }",
            None,
        ),
        (
            "s: public Choice(\"Low\", \"High\")",
            "if s == \"Hihg\" { text s }",
            Some("E063"),
        ),
        (
            "s: Choice(\"Low\", \"High\") = \"Low\"",
            "text s button \"Up\" { s = \"High\" }",
            None,
        ),
        (
            "s: Choice(\"Low\", \"High\") = \"Low\"",
            "text s button \"Up\" { s = \"Top\" }",
            Some("E063"),
        ),
        (
            "s: Choice(\"Low\", \"High\") = \"Low\"",
            "text s button \"Up\" { s = t }",
            Some("E063"),
        ),
        ("s: public Choice(\"Low\")", "text s", Some("E063")),
        (
            "s: Choice(\"Low\", \"High\") = \"Mid\"",
            "text s",
            Some("E063"),
        ),
        ("n \"Seats\": public Int", "text n", None),
        (
            "seat_count \"Seat count\": public Int",
            "text seat_count",
            Some("S018"),
        ),
        ("note: public optional Text", "text note", None),
        ("note: public optional Int", "text note", Some("E064")),
        ("note: optional Text = \"\"", "text note", Some("E064")),
        ("n: Int = 1", "text n / 100", None),
        ("n: Int = 1", "text n / 0", Some("E065")),
        ("n: Int = 1", "text n / n", Some("E065")),
        (
            "n: Int = 1",
            "text n text count(P where n > 1) text sum(P.n)",
            None,
        ),
        ("n: Int = 1", "text n text sum(P.t)", Some("E050")),
        (
            "n: Int = 1",
            "text n button \"B\" { count(P) }",
            Some("S013"),
        ),
        ("n: public Int = 1", "text n button \"B\" asks n", None),
        (
            "n: public Int = 1",
            "text n button \"B\" asks n, n",
            Some("E021"),
        ),
        ("n: Int = 1", "text n button \"B\" asks m", Some("E053")),
        ("n: Int = 1", "text n text me", Some("E058")),
    ] {
        let found = codes(&app(fields, body));
        assert_eq!(
            found.first().map(|f| f.0),
            want,
            "{fields} / {body}: {found:?}"
        );
    }
}

#[test]
fn counting_asking_sorting_and_me_follow_the_same_protection() {
    let app = |list: &str| {
        format!(
            "app A roles X data P {{ a: Text o: public Text owner: Text = me n: Int = 0 keep 90 days }}\npurpose W {{ {REASON} uses P.a, P.owner who X }}\nscreen S for W {{ form P {list} }}\nscreen T who X {{ list P {{ text o text n }} }}"
        )
    };
    let button = |body: &str| format!("list P {{ text a text owner button \"B\" {{ {body} }} }}");
    for (list, code) in [
        (button("n = count(P where a == \"x\")"), "P002"),
        (button("if count(P where a == \"x\") > 0 { n = 1 }"), "P003"),
        (button("o = \"{a}\""), "P002"),
        (button("o = me"), "P002"),
        (button("log(me)"), "P001"),
        (button("if owner == me { remove }"), "P003"),
    ] {
        let found = codes(&app(&list));
        assert!(
            found.iter().any(|f| f.0 == code),
            "{code}: {found:?}\n{list}"
        );
    }
    for list in [
        "list P where owner == me { text a button \"Remove\" { remove } }".to_string(),
        "list P by a { text a text owner button \"Change\" asks a }".to_string(),
        button("n = count(P where n > 0)"),
    ] {
        assert_eq!(codes(&app(&list)), vec![], "{list}");
    }
    let outside =
        |body: &str| app("list P { text a text owner }").replace("list P { text o text n }", body);
    for body in [
        "list P by a { text o text n }",
        "list P { text o text n button \"B\" asks a }",
        "list P { text o text n } text count(P where owner == \"x\")",
        "list P { text \"{o} {a}\" text n }",
    ] {
        assert!(
            codes(&outside(body)).iter().any(|f| f.0 == "P006"),
            "{body}"
        );
    }
}

#[test]
fn rules_and_links_are_checked() {
    let app = |data: &str, extra: &str| {
        format!(
            "app A data B {{ t: public Text }} data P {data}\nscreen S {{ form B list B {{ text t }} form P list P {{ text n {extra} }} }}"
        )
    };
    for (data, extra, want) in [
        ("{ n: public Int check n > 0 \"Above 0\" }", "", None),
        ("{ n: public Int unique n \"Taken\" }", "", None),
        ("{ n: public Int unique n }", "", Some("E010")),
        ("{ n: public Int check 1 > 0 \"x\" }", "", Some("E067")),
        (
            "{ n: public Int check count(B) > 0 \"x\" }",
            "",
            Some("E067"),
        ),
        ("{ n: public Int check n \"x\" }", "", Some("E050")),
        ("{ n: public Int check n > 0 \" \" }", "", Some("E067")),
        ("{ n: public Int unique m \"x\" }", "", Some("E053")),
        ("as p { n: public Int check n > 0 \"x\" }", "", Some("S010")),
        ("as n { n: public Int check n > 0 \"x\" }", "", Some("E021")),
        ("{ n: public Int check: public Bool }", "text check", None),
        ("{ n: public Int b: public B }", "text b.t", None),
        (
            "{ n: public Int b: public optional B where t == \"x\" }",
            "text b.t",
            None,
        ),
        ("{ n: public Int b: public B }", "text b", Some("E051")),
        ("{ n: public Int b: public C }", "text b.t", Some("E030")),
        ("{ n: public Int b: public B }", "text b.x", Some("E053")),
        ("{ n: public Int where n > 1 }", "", Some("E066")),
        ("{ n: public Int d: Date = today }", "text d", None),
        ("{ n: public Int }", "text n + \"x\"", Some("E050")),
    ] {
        let found = codes(&app(data, extra));
        assert_eq!(
            found.first().map(|f| f.0),
            want,
            "{data} / {extra}: {found:?}"
        );
    }
}

#[test]
fn a_field_that_never_changes_is_stopped() {
    let app = |fields: &str, button: &str| {
        let source = format!(
            "app A roles X data P {{ t: public Text {fields} keep 90 days }} purpose W {{ {REASON} uses P.by who X }}\nscreen S for W {{ form P list P {{ text t text n text by {button} }} }}"
        );
        let diags = compile(&source).err().unwrap_or_default();
        diags.iter().map(|d| d.code).collect::<Vec<_>>()
    };
    let by = "by: Text = me";
    assert_eq!(app(&format!("n: Int = 0 {by}"), ""), vec!["S019"]);
    assert_eq!(
        app(&format!("n: Int = 0 {by}"), "button \"B\" { n = 1 }"),
        Vec::<&str>::new()
    );
    assert_eq!(
        app(&format!("n: public Int = 0 {by}"), "button \"B\" asks n"),
        Vec::<&str>::new()
    );
    assert_eq!(
        app(&format!("n: Date = today {by}"), ""),
        Vec::<&str>::new()
    );
}

#[test]
fn rules_and_links_do_not_open_new_ways_out() {
    // T has no purpose, so nothing protected may be reached from it.
    let app = |b: &str, p: &str, body: &str| {
        format!(
            "app A data B {{ {b} }} data P {{ o: public Text {p} }}\npurpose W {{ {REASON} uses B.a }}\nscreen S for W {{ form B list B {{ text a }} }}\nscreen T {{ {body} }}"
        )
    };
    let secret = "a: Text";
    let plain = "form P list P { text o }";
    for (b, p, body, code) in [
        // The choices show the first field.
        (secret, "b: public B", plain, "P006"),
        // Following a link reads the other record.
        (
            "t: public Text a: Text",
            "b: public B",
            "form P list P { text o text b.a }",
            "P006",
        ),
        // Which records can be chosen reveals the filter.
        (
            "t: public Text a: Text",
            "b: public B where a == \"x\"",
            plain,
            "P006",
        ),
        // The answer from a rule reveals what it reads.
        (
            "t: public Text a: Text",
            "b: public B check b.a == \"x\" \"No\"",
            plain,
            "P006",
        ),
        (
            secret,
            "n: public Int check n > count(B where a == \"x\") \"No\"",
            "form P list P { text o text n }",
            "P006",
        ),
        // The same for a button that changes a field in the rule.
        (
            secret,
            "n: Int = 0 check n > count(B where a == \"x\") \"No\"",
            "list P { text o text n button \"B\" { n = 1 } }",
            "P006",
        ),
        (
            secret,
            "n: Int = 0 check n > count(B where a == \"x\") \"No\"",
            "list P { text o text n button \"B\" asks n }",
            "P006",
        ),
        // A named record is the same record.
        (
            secret,
            "n: public Int",
            "form P list P as p { text o text p.n text count(B where a == p.o) }",
            "P006",
        ),
    ] {
        let found = codes(&app(b, p, body));
        assert!(found.iter().any(|f| f.0 == code), "{p} / {body}: {found:?}");
    }
    assert_eq!(
        codes(&app(
            "t: public Text a: Text keep 90 days",
            "b: public B keep 90 days",
            "form P list P { text o text b.t }"
        )),
        vec![]
    );
}

/// The body of a button in `list P as p`, where P.a and L.a are protected and W covers them.
fn pressed(body: &str) -> Vec<(&'static str, usize)> {
    codes(&format!(
        "app A data P {{ t: public Text a: Text n: Int = 0 h: personal Int = 0 keep until removed \"Somebody decides when\" }} data L {{ p: public P a: Text n: Int = 0 keep 90 days }}\npurpose W {{ {REASON} uses P.a, P.h, L.a }}\nscreen S for W {{ form P form L list L {{ text p.t text a text n }} list P as row {{ text t text a text n text h text row.n button \"Drop\" {{ remove }}\nbutton \"B\" {{ {body} }} }} }}"
    ))
}

#[test]
fn buttons_can_reach_other_records() {
    for body in [
        "change L where p == row { n = n + row.n }",
        "n = 1 remove L where n > 3",
        "remove L",
        "remove L where a == \"x\"",
        "add L { p = it a = a }",
        "change L { let x = n + 1 n = x }",
        "change L { add P { t = \"x\" a = a } }",
        "remove n = 1",
        "h = 1 if a == \"x\" { h = 2 }",
    ] {
        assert_eq!(pressed(body), vec![], "{body}");
    }
    assert_eq!(pressed("change L { change P { n = 1 } }"), vec![]);
    for (body, code) in [
        ("change L { change P { change L { n = 1 } } }", "E068"),
        ("change L { change P { remove } }", "E035"),
        // The outer choice decides what happens in the inner change too.
        ("change L where a == \"x\" { change P { n = 1 } }", "P003"),
        ("change L { change P { if a == \"x\" { n = 1 } } }", "P003"),
        ("change L { remove }", "E035"),
        ("change L { }", "S030"),
        ("change L where 1 > 0 { n = 1 }", "S031"),
        ("change L { t = \"x\" }", "E036"),
        ("change X { n = 1 }", "E030"),
        ("let n2 = 1 change L { n = n2 let n = 1 }", "E021"),
        ("add L { p = it }", "E069"),
        ("add L { p = it a = a a = a }", "E021"),
        ("add L { p = it a = 1 }", "E050"),
        ("add L { p = it a = a x = 1 }", "E053"),
        // What decides must not show in open fields.
        ("change L where a == \"x\" { n = 1 }", "P003"),
        ("if a == \"x\" { change L { n = 1 } }", "P003"),
        ("if a == \"x\" { remove L }", "P003"),
        ("if a == \"x\" { add L { p = it a = a } }", "P003"),
        ("add P { t = a a = a }", "P002"),
        ("change L { n = p.h }", "P002"),
        ("change L { n = row.h }", "P002"),
        ("change L { n = p }", "E050"),
        ("change L { log(a) }", "P001"),
        ("change L where a == \"x\" { log(\"hit\") }", "P003"),
    ] {
        let found = pressed(body);
        assert!(found.iter().any(|f| f.0 == code), "{body}: {found:?}");
    }
    assert_eq!(
        codes("app A fn f() { add X { a = 1 } } screen S { text \"x\" }")[0].0,
        "E068"
    );
}

#[test]
fn other_records_cannot_be_changed_around_the_purpose() {
    // T has no purpose, so nothing protected may be reached from it.
    let app = |body: &str| {
        format!(
            "app A data B {{ t: public Text a: Text keep 90 days }} data L {{ b: B n: Int = 0 keep 90 days }}\npurpose W {{ {REASON} uses B.a, L.b }}\nscreen S for W {{ form B form L list L {{ text b.t text n }} list B {{ text a }} }}\nscreen T {{ list B as row {{ text t {body} }} }}"
        )
    };
    for body in [
        "button \"B\" { change B { a = \"x\" } }",
        "button \"B\" { add B { t = t a = \"x\" } }",
        "button \"B\" { change L where b == row { n = 1 } }",
        "button \"B\" { remove B where a == \"x\" }",
        // The refusal tells that a protected link exists.
        "button \"B\" { remove }",
        "let x = a == \"x\" if x { text \"yes\" }",
        "list L where b == row { text n }",
    ] {
        let found = codes(&app(body));
        assert!(found.iter().any(|f| f.0 == "P006"), "{body}: {found:?}");
    }
}

#[test]
fn names_on_a_screen_carry_their_protection() {
    let app = |body: &str| {
        format!(
            "app A data P {{ t: public Text a: Text o: Int = 0 h: personal Int = 0 keep 90 days }}\npurpose W {{ {REASON} uses P.a, P.h }} purpose V {{ {REASON} uses P.h }}\nscreen S for W {{ form P list P {{ text t text a text o {body} }} list P {{ text h }} }} screen U for V {{ list P {{ text h }} }}"
        )
    };
    let press = "button \"B\" { h = 1 }";
    for (body, code) in [
        ("let x = o + 1 text x".to_string(), None),
        ("let x = o + 1".to_string(), Some("S010")),
        ("let o = 1 text o".to_string(), Some("E021")),
        ("let x = o + 1 button \"B\" { o = x }".to_string(), None),
        (
            "let x = a button \"B\" { log(x) }".to_string(),
            Some("P001"),
        ),
        ("let x = h button \"B\" { o = x }".to_string(), Some("P002")),
        (
            format!("let x = a == \"x\" if x {{ {press} }}"),
            Some("P007"),
        ),
        (
            "let x = a == \"x\" button \"B\" { if x { h = 1 } }".to_string(),
            Some("P007"),
        ),
        (
            "if o > 1 { let x = o text x } text x".to_string(),
            Some("E054"),
        ),
    ] {
        let found = codes(&app(&body));
        assert_eq!(found.first().map(|f| f.0), code, "{body}: {found:?}");
    }
    let clash =
        "app A data P { t: public Text } screen S { let t = 1 heading t form P list P { text t } }";
    assert_eq!(codes(clash)[0].0, "E021");
}

#[test]
fn a_button_can_be_for_some_roles() {
    let app = |who: &str| {
        format!(
            "app A roles X, Y, Z data P {{ t: public Text }} screen S who X, Y {{ form P list P {{ text t button \"B\" {who} {{ remove }} }} }} screen T who Z {{ text \"z\" }}"
        )
    };
    for (who, code) in [
        ("who X", None),
        ("who Z", Some("E027")),
        ("who Q", Some("E027")),
        ("who X, Y", Some("S035")),
    ] {
        let found = codes(&app(who));
        assert_eq!(found.first().map(|f| f.0), code, "{who}: {found:?}");
    }
}

#[test]
fn a_list_can_hold_a_list() {
    // Without the error, order == order would mean the field in both places.
    let trap = "app A data O { t: public Text } data L { order: public O } screen S { form O form L list O as order { text t text count(L where it.order == order) } }";
    assert_eq!(codes(trap)[0].0, "E021");
    let app = |inner: &str| {
        format!(
            "app A data B {{ t: public Text }} data L {{ b: public B n: public Int }}\nscreen S {{ form B form L list B as shelf {{ text t {inner} }} }}"
        )
    };
    for (inner, code) in [
        ("list L where b == shelf { text n }", None),
        (
            "list L where b == shelf { text n button \"X\" { remove } }",
            None,
        ),
        ("list L where b == shelf { text t }", Some("E054")),
        (
            "list L where b == shelf { list B { text t } }",
            Some("E062"),
        ),
        ("list L as shelf { text shelf.n }", Some("E021")),
        ("list L as b { text t }", Some("E021")),
    ] {
        let found = codes(&app(inner));
        assert_eq!(found.is_empty(), code.is_none(), "{inner}: {found:?}");
        assert!(
            code.is_none_or(|c| found.iter().any(|f| f.0 == c)),
            "{inner}: {found:?}"
        );
    }
}

#[test]
fn a_date_or_a_link_can_be_none() {
    let app = |fields: &str, body: &str| {
        format!(
            "app A data P {{ t: public Text {fields} }}\nscreen S {{ form P list P {{ text t {body} }} }}"
        )
    };
    let date = "d: optional Date = none";
    for (fields, body, code) in [
        (date, "text d button \"B\" { d = today }", None),
        (
            date,
            "if d == none { text \"-\" } button \"B\" { d = none }",
            None,
        ),
        (
            "d: public optional P",
            "if none != d { text d.t } button \"B\" { d = none }",
            None,
        ),
        ("d: Date = none", "text d", Some("E070")),
        ("d: optional Text = none", "text d", Some("E070")),
        ("n: public Int", "if n == none { text n }", Some("E070")),
        ("n: public Int", "if none == none { text n }", Some("E070")),
        (
            "d: public Date",
            "text d button \"B\" { d = none }",
            Some("E070"),
        ),
        (date, "text d let x = none text x", Some("E070")),
        // Whether a protected date is given is protected too.
        ("d: optional personal Date = none", "text t", Some("E010")),
        (
            "d: personal optional Date = none o: Int = 0",
            "text o button \"B\" { if d == none { o = 1 } }",
            Some("P003"),
        ),
    ] {
        let found = codes(&app(fields, body));
        assert_eq!(
            found.is_empty(),
            code.is_none(),
            "{fields} {body}: {found:?}"
        );
        assert!(
            code.is_none_or(|c| found.iter().any(|f| f.0 == c)),
            "{fields} {body}: {found:?}"
        );
    }
}

#[test]
fn sums_shares_and_names_of_records_are_checked() {
    let app = |data: &str, body: &str| {
        format!(
            "app A data B {{ t: public Text a: public Int {data} }} data L {{ b: public B n: public Int o: public Bool c: Int = 0 }}\nscreen S {{ form B form L list B {{ text t text a }} list L {{ text b.t text n text o text c {body} }} }}"
        )
    };
    for (data, body, code) in [
        ("", "text sum(L.n * L.b.a where o)", None),
        ("", "text sum(-L.n)", None),
        ("", "text sum(L.o)", Some("E050")),
        ("", "text sum(L.x)", Some("E053")),
        ("", "text sum(2)", Some("E010")),
        ("", "text sum(n * L.n)", Some("E030")),
        ("", "text sum(L.n * count(B where a == L.n))", Some("E054")),
        ("", "text n / a", Some("E054")),
        ("", "text n / c", Some("E065")),
        ("", "text n / c else 0", None),
        ("", "text n / 2 else 0", Some("S036")),
        ("", "text n / c else \"-\"", Some("E050")),
        ("", "if n > n / c else 0 { text \"x\" }", None),
        ("shown \"{t} {a}\"", "", None),
        ("shown \"{x}\"", "", Some("E054")),
        ("shown: public Text", "text b.shown", None),
        ("unique t where a > 0 \"x\"", "", None),
        ("unique t where 1 > 0 \"x\"", "", Some("S031")),
        ("unique t where a \"x\"", "", Some("E050")),
    ] {
        let found = codes(&app(data, body));
        assert_eq!(found.is_empty(), code.is_none(), "{data} {body}: {found:?}");
        assert!(
            code.is_none_or(|c| found.iter().any(|f| f.0 == c)),
            "{data} {body}: {found:?}"
        );
    }
    let alone =
        "app A data B { t: public Text shown \"{t}!\" } screen S { form B list B { text t } }";
    assert_eq!(codes(alone)[0].0, "S010");
    // What people see in a choice, and what a unique rule is about, can be protected.
    for data in ["shown \"{t} {a}\"", "unique t where a == \"x\" \"No\""] {
        let source = format!(
            "app A data B {{ t: public Text a: Text {data} keep 90 days }} data L {{ b: public B }}\npurpose W {{ {REASON} uses B.a }}\nscreen S for W {{ form B list B {{ text t text a }} }}\nscreen T {{ form L list L {{ text b.t }} list B {{ text t button \"B\" asks t }} }}"
        );
        let found = codes(&source);
        assert!(found.iter().any(|f| f.0 == "P006"), "{data}: {found:?}");
    }
}

#[test]
fn what_a_button_asks_for_is_typed_in() {
    let app = |field: &str| {
        format!(
            "app A data P {{ title: public Text note: {field} keep 90 days }}\nscreen S {{ form P list P {{ text title text note button \"B\" asks note }} }}"
        )
    };
    for (field, code) in [
        ("Text = \"\"", Some("P006")),
        ("optional Date = none", Some("P006")),
        ("Choice(\"A\", \"B\") = \"A\"", Some("P006")),
        ("public Text = \"\"", None),
        ("public optional Date = none", None),
    ] {
        let found = codes(&app(field));
        assert_eq!(found.is_empty(), code.is_none(), "{field}: {found:?}");
        assert!(
            code.is_none_or(|c| found.iter().any(|f| f.0 == c)),
            "{field}: {found:?}"
        );
    }
    // The inner list decides which record the button belongs to.
    let nested = "app A data P { title: public Text } data L { p: public P note: Text = \"\" }\nscreen S { form P form L list P as x { text title list L where p == x { text p.title text note button \"B\" asks note } } }";
    assert!(codes(nested).iter().any(|f| f.0 == "P006"));
}

#[test]
fn hidden_characters_are_stopped() {
    let app = |text: &str| {
        format!(
            "app A\ndata P {{ t: public Text }}\nscreen S {{ form P list P {{ text \"{text}{{t}}\" }} }}"
        )
    };
    for text in [
        "\u{202e}",
        "\u{2066}",
        "\u{200b}",
        "\u{1b}[2K",
        "\u{feff}",
        "\u{200f}",
        "\u{61c}",
        "\u{ad}",
        "\u{2060}",
        "\u{e0041}",
        "\r",
        "\0",
    ] {
        let source = app(text);
        assert_eq!(codes(&source), vec![("E007", 3)], "{text:?}");
        let shown = compile(&source).err().unwrap_or_default()[0].render("a.skim", &source);
        assert!(!shown.contains(text), "{shown:?}");
    }
    assert_eq!(
        codes(&app("å é \u{200d} 日本").replace('\n', "\r\n")),
        vec![]
    );
}

#[test]
fn a_protected_filter_does_not_show_in_open_data() {
    let app = |rest: &str, action: &str| {
        format!(
            "app A data P {{ title: public Text name: Text state: public Text keep 90 days }} data E {{ day: Date = today t: Text = \"x\" }}\npurpose W {{ {REASON} uses P.name }}\nscreen S for W {{ form P list P {{ text name text title text state }} list E {{ text day text t }}\n{action} }}\n{rest}"
        )
    };
    for (rest, action, code) in [
        (
            "",
            "button \"B\" { change P where name == \"Anna\" { add E {} } }",
            Some("P003"),
        ),
        (
            "",
            "list P where name == \"Anna\" { button \"B\" asks state }",
            Some("P003"),
        ),
        // Everyone who sees the records also sees what decided.
        ("", "button \"B\" { remove P where name == \"Anna\" }", None),
        (
            "screen T { list P { text title } }",
            "button \"B\" { remove P where name == \"Anna\" }",
            Some("P007"),
        ),
        (
            "screen T { text count(P) }",
            "button \"B\" { remove P where name == \"Anna\" }",
            Some("P007"),
        ),
        (
            "screen T { list P { text title } }",
            "button \"B\" { remove P where title == \"Anna\" }",
            None,
        ),
    ] {
        let found = codes(&app(rest, action));
        assert_eq!(
            found.is_empty(),
            code.is_none(),
            "{rest} {action}: {found:?}"
        );
        assert!(
            code.is_none_or(|c| found.iter().any(|f| f.0 == c)),
            "{rest} {action}: {found:?}"
        );
    }
}

/// Found by tests/leaks.mjs: that a button is there can depend on something protected.
#[test]
fn a_button_that_is_only_there_for_some_does_not_tell_whom() {
    let app = |uses: &str, element: &str| {
        codes(&format!(
            "app A roles X, Y data P {{ title: public Text name: Text owner: Text = me keep 90 days }} data E {{ n: Int = 0 }}\npurpose W {{ {REASON} uses P.name, P.owner who X }}\npurpose V {{ {REASON} uses {uses} who Y }}\nscreen S for W {{ form P list P {{ text name text title text owner }}\n{element} }}\nscreen T for V {{ list P {{ text title text owner }} list E {{ text n button \"M\" {{ n = n + 1 }} }} }}"
        ))
    };
    let anna = "name == \"Anna\"";
    for (element, stopped) in [
        (
            format!("list P where {anna} {{ button \"B\" {{ remove }} }}"),
            true,
        ),
        (
            format!("list P {{ if {anna} {{ button \"B\" {{ remove }} }} }}"),
            true,
        ),
        (
            format!("list P {{ if {anna} {{ text title }} else {{ button \"B\" {{ remove }} }} }}"),
            true,
        ),
        (
            format!("list P {{ let hit = {anna} if hit {{ button \"B\" {{ remove }} }} }}"),
            true,
        ),
        (
            format!("if count(P where {anna}) > 0 {{ button \"B\" {{ remove E }} }}"),
            true,
        ),
        (
            format!("if count(P where {anna}) > 0 {{ button \"B\" {{ add E {{}} }} }}"),
            true,
        ),
        (
            "list P where title == \"x\" { button \"B\" { remove } }".into(),
            false,
        ),
        (
            format!("list P {{ if {anna} {{ text title }} button \"B\" {{ remove }} }}"),
            false,
        ),
        // Anyone may remove what is their own, so it does not tell whose it was.
        (
            "list P where owner == me { button \"B\" { remove } }".into(),
            false,
        ),
        (
            "list P where title != \"x\" and me == owner { button \"B\" { remove } }".into(),
            false,
        ),
        (
            format!("list P where owner == me and {anna} {{ button \"B\" {{ remove }} }}"),
            true,
        ),
        (
            format!("list P where owner == me or {anna} {{ button \"B\" {{ remove }} }}"),
            true,
        ),
    ] {
        let found = app("P.owner", &element);
        assert_eq!(
            found.iter().any(|f| f.0 == "P007"),
            stopped,
            "{element}: {found:?}"
        );
        assert!(stopped || found.is_empty(), "{element}: {found:?}");
        // Nothing is told to people who may see what decided it.
        let allowed = app("P.owner, P.name", &element);
        assert!(
            !allowed.iter().any(|f| f.0.starts_with('P')),
            "{element}: {allowed:?}"
        );
    }
    // Without a right to the field, it is still fine to remove your own.
    let own = "app A roles X, Y data P { title: public Text owner: Text = me keep 90 days } purpose W { reason \"See what you have sent in\" uses P.owner who X } screen S for W { form P list P where owner == me { text title button \"B\" { remove } } } screen T who Y { list P { text title } }";
    assert_eq!(codes(own), vec![]);
}

#[test]
fn what_is_left_does_not_tell_what_was_removed() {
    let app = |rest: &str, action: &str| {
        format!(
            "app A roles X, Y data P {{ title: public Text name: Text {rest}\npurpose W {{ {REASON} uses P.name who X }}\nscreen S for W {{ form P list P {{ text name text title }} button \"B\" {{ {action} }} }}"
        )
    };
    let list = "keep 90 days } screen T who Y { list P { text title } }";
    let stat = "keep 90 days } data E { n: Int = 0 } screen T who Y { list E { text n } }";
    let gone = "remove P where name == \"Anna\"";
    for (rest, action, code) in [
        (list, "remove P where name == \"Anna\"", Some("P007")),
        (stat, &format!("{gone} add E {{ n = 1 }}") as &str, None),
        (
            stat,
            &format!("{gone} add E {{ n = count(P) }}"),
            Some("P002"),
        ),
        // Also when the count comes first, because the button can be pressed twice.
        (
            stat,
            &format!("add E {{ n = count(P) }} {gone}"),
            Some("P002"),
        ),
        (
            stat,
            &format!("{gone} change P {{ add E {{ n = 1 }} }}"),
            Some("P003"),
        ),
        (stat, "add E { n = count(P) }", None),
    ] {
        let found = codes(&app(rest, action));
        assert_eq!(found.is_empty(), code.is_none(), "{action}: {found:?}");
        assert!(
            code.is_none_or(|c| found.iter().any(|f| f.0 == c)),
            "{action}: {found:?}"
        );
    }
    let inner = |action: &str| {
        codes(&format!(
            "app A roles X, Y data P {{ title: public Text name: Text keep 90 days }}\npurpose W {{ {REASON} uses P.name who X }}\nscreen S for W {{ form P list P {{ text name text title button \"B\" {{ {action} }} }} }} screen T who Y {{ list P {{ text title }} }}"
        ))
    };
    for action in [
        "let bad = name == \"Anna\" remove P where bad",
        "let word = name remove P where title == word",
    ] {
        assert_eq!(inner(action)[0].0, "P007", "{action}");
    }
    // Someone who only has the form can still try which titles are taken.
    let probe = format!(
        "app A roles X, Y data P {{ title: public Text flag: personal Bool = false unique title \"No\" keep 90 days }}\npurpose W {{ {REASON} uses P.flag who X }}\nscreen S for W {{ list P {{ text title text flag button \"F\" {{ flag = true }} }} button \"B\" {{ remove P where flag }} }} screen T who Y {{ form P }}"
    );
    assert_eq!(codes(&probe), vec![("P007", 3)]);
    // A field that the form does not show lets nobody choose.
    let unseen = |fields: &str, action: &str| {
        codes(&format!(
            "app A data P {{ title: public Text name: Text keep 90 days }} data L {{ t: public Text {fields} keep 90 days }}\npurpose W {{ {REASON} uses P.name, L.p }}\nscreen T {{ form L list L {{ text t button \"D\" {{ remove }} }} }}\nscreen S for W {{ form P list P {{ text title text name button \"C\" {{ remove P where name == \"a\" }} {action}"
        ))
    };
    let asked = "} list L { if p == none { text t } button \"L\" asks p } }";
    let found = unseen("p: personal optional P = none", asked);
    assert_eq!(found, vec![]);
    // An open choice between those that are left tells which ones are not.
    let found = unseen("p: public optional P = none", asked);
    assert!(found.iter().any(|f| f.0 == "P007"), "{found:?}");
    // So does something that is added from a list of them.
    let found = unseen(
        "p: personal optional P = none",
        "button \"L\" { add L { t = title p = it } } } }",
    );
    assert!(found.iter().any(|f| f.0 == "P007"), "{found:?}");
}

/// The first step only touches records that nobody else sees. The second step must not go further.
#[test]
fn a_protected_value_does_not_get_out_in_two_steps() {
    let app = |inside: &str| {
        codes(&format!(
            "app A data P {{ secret: Text keep 90 days }} data Mid {{ n: Int = 0 }} data Out {{ n: Int = 0 }}\npurpose W {{ {REASON} uses P.secret }}\nscreen S for W {{ form P list P {{ text secret }} if count(P where secret == \"Anna\") > 0 {{ button \"One\" {{ add Mid {{}} }} }}\nlist Mid {{ text n button \"More\" {{ n = n + 1 }} {inside} }} }}\nscreen T {{ list Out {{ text n button \"More\" {{ n = n + 1 }} }} }}"
        ))
    };
    assert_eq!(app(""), vec![]);
    for (inside, code) in [
        ("button \"B\" { add Out {} }", "P007"),
        ("button \"B\" { remove Out }", "P007"),
        ("button \"B\" { change Out { n = 1 } }", "P003"),
        ("button \"B\" { log(\"x\") }", "P003"),
        ("list Out { button \"B\" { n = 1 } }", "P003"),
        ("list Out { button \"B\" { remove } }", "P007"),
    ] {
        let found = app(inside);
        assert!(found.contains(&(code, 4)), "{inside}: {found:?}");
    }
}

/// Only removing the person's own record tells nothing about whose it was.
#[test]
fn what_is_your_own_opens_nothing_else() {
    let app = |fields: &str, element: &str, more: &str| {
        codes(&format!(
            "app A roles X, Y data P {{ title: public Text secret: Text owner: Text = me {fields} keep 90 days }} data Q {{ n: public Int }}\npurpose W {{ {REASON} uses P.owner, P.secret who X }}\nscreen S for W {{ form P list P {{ text title text secret text owner }} form Q\n{element} }}\nscreen T who Y {{ list P {{ text title }} list Q {{ text n }} }} {more}"
        ))
    };
    let remove = "button \"B\" { remove }";
    let own = format!("list P where owner == me {{ {remove} }}");
    assert_eq!(app("", &own, ""), vec![]);
    let same = "fn same(a: personal Text, b: personal Text) -> personal Text { if a == b { return a } return \"\" }";
    for (element, more) in [
        (format!("list P where secret == me {{ {remove} }}"), ""),
        (
            format!("list P {{ if owner == me {{ text title }} else {{ {remove} }} }}"),
            "",
        ),
        (
            format!("list P where owner == me {{ list Q {{ {remove} }} }}"),
            "",
        ),
        (
            "list P where owner == me { button \"B\" { add Q { n = 1 } } }".into(),
            "",
        ),
        (
            "list P where owner == me { button \"B\" { remove Q } }".into(),
            "",
        ),
        (
            format!("list P where same(secret, owner) == me {{ {remove} }}"),
            same,
        ),
        // Someone else can have been put there.
        (format!("{own} list P {{ button \"C\" asks owner }}"), ""),
        (
            format!("{own} list P {{ button \"C\" {{ owner = secret }} }}"),
            "",
        ),
    ] {
        let found = app("", &element, more);
        assert!(found.iter().any(|f| f.0 == "P007"), "{element}: {found:?}");
    }
}

#[test]
fn a_question_that_only_some_records_get_tells_which() {
    let app = |uses: &str, element: &str| {
        codes(&format!(
            "app A roles X, Y data P {{ secret: Text note: Text owner: Text = me keep 90 days }}\npurpose W {{ {REASON} uses P.secret, P.note, P.owner who X }}\npurpose V {{ {REASON} uses {uses} who Y }}\nscreen S for W {{ form P list P {{ text secret text note }}\n{element} }}\nscreen T for V {{ list P {{ text note{} }} }}",
            if uses.contains("secret") {
                " text secret"
            } else {
                ""
            }
        ))
    };
    let some = "list P where secret == \"Anna\" { button \"Mark\" asks note }";
    assert_eq!(app("P.note", some), vec![("P007", 5)]);
    let some = "list P { if secret == \"Anna\" { button \"Mark\" asks note } }";
    assert_eq!(app("P.note", some), vec![("P007", 5)]);
    let own = "list P where owner == me { button \"Mark\" asks note }";
    assert_eq!(app("P.note", own), vec![]);
    let own = "list P { if owner == me { text note } else { button \"Mark\" asks note } }";
    assert_eq!(app("P.note", own), vec![("P007", 5)]);
    // Whoever may see the reason learns nothing new.
    let some = "list P where secret == \"Anna\" { text owner button \"Mark\" asks note }";
    assert_eq!(app("P.note, P.secret", some), vec![]);
}

#[test]
fn a_choice_tells_what_decided_it() {
    let app = |link: &str, uses: &str, see: &str| {
        codes(&format!(
            "app A roles X, Y data P {{ title: public Text secret: Text keep 90 days }}\ndata Q {{ target: {link} keep 90 days }}\npurpose W {{ {REASON} uses P.secret{uses} who X }}\nscreen S for W {{ form P list P {{ text title text secret }} form Q list Q {{ text target.title }} }}\n{see}"
        ))
    };
    let open = "screen T who Y { list Q { text target.title } }";
    let anna = "where secret == \"Anna\"";
    assert_eq!(
        app(&format!("public P {anna}"), "", open),
        vec![("P007", 2)]
    );
    assert_eq!(app("public P where title != \"\"", "", open), vec![]);
    let counted = "public P where count(P where secret == \"Anna\") > 0";
    assert_eq!(app(counted, "", open), vec![("P007", 2)]);
    let other = format!(
        "purpose V {{ {REASON} uses Q.target who Y }} screen T for V {{ list Q {{ text target.title }} }}"
    );
    assert_eq!(
        app(&format!("P {anna}"), ", Q.target", &other),
        vec![("P007", 2)]
    );
    assert_eq!(
        app(&format!("P {anna}"), ", Q.target", ""),
        vec![("S010", 1)]
    );
}

/// They are what the page itself shows after # in the address.
#[test]
fn a_screen_cannot_take_the_place_of_the_page() {
    for name in ["codes", "enter", "login", "new"] {
        let source = format!(
            "app A data P {{ t: public Text }} screen {name} {{ form P list P {{ text t }} }}"
        );
        assert_eq!(codes(&source), vec![("E021", 1)], "{name}");
    }
}

#[test]
fn time_of_day() {
    let app = |field: &str, body: &str| {
        format!(
            "app A data D {{ t: public Text at: public Time {field} }} screen S {{ form D list D by at {{ text t text at {body} }} }}"
        )
    };
    for body in [
        "text \"{at + 45}\"",
        "text \"{at - 09:30} minutes\"",
        "if at < 12:00 { text \"Morning\" }",
        "button \"Later\" { at = at + 5 }",
    ] {
        assert_eq!(codes(&app("", body)), vec![], "{body}");
    }
    assert_eq!(
        codes(&app(
            "end: public optional Time",
            "if end == none { text end }"
        )),
        vec![]
    );
    for (body, code) in [
        ("text \"{at + at}\"", "E050"),
        ("text \"{at - 2026-01-01}\"", "E050"),
        ("if at < 5 { text \"x\" }", "E050"),
        ("if at < 24:00 { text \"x\" }", "E008"),
        ("if at < 12:60 { text \"x\" }", "E008"),
    ] {
        assert_eq!(codes(&app("", body))[0].0, code, "{body}");
    }
    // Typed in, so protected like everything else.
    let hidden = "app A data D { t: public Text at: Time keep 90 days } screen S { form D list D { text t text at } }";
    assert_eq!(codes(hidden)[0].0, "P006");
}

#[test]
fn a_screen_for_anyone_can_only_be_read() {
    let app = |screen: &str| {
        format!(
            "app A \"Min app\" language \"sv\" roles Boss \"Chef\" data D {{ t: public Text secret: Text keep 90 days }} \
             purpose P {{ reason \"Something that is needed\" uses D.secret who Boss }} \
             screen In for P {{ form D list D {{ text t text secret }} }} {screen}"
        )
    };
    assert_eq!(
        codes(&app(
            "screen Out \"Ute\" who anyone { list D { text t warning \"Look\" } }"
        )),
        vec![]
    );
    for (screen, code) in [
        ("screen Out who anyone { list D { text secret } }", "P006"),
        (
            "screen Out who anyone { list D where secret == \"x\" { text t } }",
            "P006",
        ),
        ("screen Out who anyone { form D }", "P006"),
        (
            "screen Out who anyone { list D { text t button \"X\" { remove } } }",
            "E029",
        ),
        (
            "screen Out for P who anyone { list D { text secret } }",
            "E029",
        ),
        ("screen Out who anyone, Boss { text \"x\" }", "E010"),
        ("screen Out \"Out\" who anyone { text \"x\" }", "S018"),
    ] {
        let found = codes(&app(screen));
        assert!(found.iter().any(|f| f.0 == code), "{screen}: {found:?}");
    }
    assert_eq!(
        codes("app A screen S who anyone { text \"x\" }")[0].0,
        "E029"
    );
    assert_eq!(
        codes("app A roles anyone screen S { text \"x\" }")[0].0,
        "E012"
    );
    assert_eq!(
        codes("app A language \"xx\" screen S { text \"x\" }")[0].0,
        "E014"
    );
    assert_eq!(
        codes("app A theme { design other } screen S { text \"x\" }")[0].0,
        "E010"
    );
}

#[test]
fn a_way_to_a_screen_is_only_shown_to_those_who_may_open_it() {
    let app = |space: &str, body: &str| {
        format!(
            "app A roles Boss \"Chef\", Crew {space} data D {{ t: public Text }} \
             screen Out who anyone {{ list D {{ text t }} {body} }} \
             screen All who Boss, Crew {{ form D {body} }} \
             screen Own who Boss {{ heading \"x\" {body} }}"
        )
    };
    let count = |space: &str, body: &str| {
        let found = codes(&app(space, body));
        assert!(found.iter().all(|f| f.0 == "E075"), "{body}: {found:?}");
        found.len()
    };
    assert_eq!(count("", ""), 0);
    // It leads to itself once. The others may open it.
    assert_eq!(count("", "open Out \"Go {count(D)}\""), 1);
    // Someone without a login cannot, and the screen leads to itself.
    assert_eq!(count("", "open All \"Go\""), 2);
    // Neither can Crew.
    assert_eq!(count("", "open Own \"Go\""), 3);
    assert_eq!(count("", "open Nowhere \"Go\""), 3);
    // The codes are for whoever started the space.
    assert_eq!(count("", "open codes \"Go\""), 3);
    let space = "space D who anyone as Boss keep 30 days";
    let source = app(space, "").replace("form D", "text \"x\"");
    assert_eq!(codes(&source), vec![]);
    let own = source.replace("heading \"x\"", "heading \"x\" open codes \"Go\"");
    assert_eq!(codes(&own), vec![]);
    let all = source.replace("text \"x\"", "text \"x\" open codes \"Go\"");
    assert_eq!(codes(&all)[0].0, "E075");
}

#[test]
fn a_way_to_a_screen_does_not_show_protected_data() {
    let source = "app A roles Boss, Crew data D { t: public Text secret: Text keep 90 days } \
         purpose P { reason \"Something that is needed\" uses D.secret who Boss } \
         screen In for P { form D list D { text t text secret } } \
         screen Open who Crew { list D { text t open Out secret } } \
         screen Out who anyone { list D { text t } }";
    assert_eq!(codes(source)[0].0, "P006");
}

#[test]
fn the_front_page_belongs_to_a_space_and_has_literal_text() {
    let source = |front: &str| {
        format!(
            "app A roles Boss space Cup who anyone as Boss keep 30 days {front} data Cup {{ name: public Text }} screen S who Boss {{ list Cup {{ text name }} }}"
        )
    };
    let front =
        r#"front "Meet" { text "Welcome" create "Start" question "Who?" "Say \"hello\"." }"#;
    let code = codegen::program(&compile(&source(front)).unwrap());
    assert!(code.contains(r#"front: {title: "Meet", intro: "Welcome", create: "Start", questions: [["Who?", "Say \"hello\"."]]}"#));
    assert!(compile(&source(r#"front "Meet" { text "Welcome" create "Start" }"#)).is_ok());
    assert!(!codegen::program(&compile(&source("")).unwrap()).contains("front:"));
    assert_eq!(
        codes(&source(&front.replace("Who?", " "))),
        vec![("E016", 1)]
    );
    assert!(compile(&source(&front.replace(r#""Who?""#, ""))).is_err());
    assert_eq!(
        codes(&source(&front.replace("Start", "Start ⚽")))[0].0,
        "S040"
    );
    assert!(compile(&source(&format!("{front} {front}"))).is_err());
    assert!(compile(&format!("app A {front}")).is_err());
}

#[test]
fn a_space_says_who_gets_the_link_and_how_long_it_is_kept() {
    let app = |top: &str, extra: &str| {
        format!(
            "app A roles Boss {top} data Cup {{ name: public Text }} data Note {{ cup: public Cup t: public Text }} \
             screen Out who anyone {{ list Cup {{ text name }} list Note {{ text t text cup.name }} }} \
             screen In who Boss {{ {extra} list Cup as one {{ button \"Add\" {{ add Note {{ cup = one t = \"x\" }} }} }} \
             list Cup {{ button \"Close\" {{ remove }} }} }}"
        )
    };
    let space = "space Cup who anyone as Boss keep 30 days";
    assert_eq!(codes(&app(space, "")), vec![]);
    assert!(
        codegen::program(&compile(&app(space, "")).unwrap())
            .contains("space: {data: \"Cup\", role: \"Boss\", days: 30}")
    );
    for (top, extra, code) in [
        ("space Cup who anyone as Boss keep 0 days", "", "E071"),
        ("space Cup who anyone as Boss keep 4000 days", "", "E071"),
        ("space Cup who anyone as Nobody keep 30 days", "", "E027"),
        ("space Nothing who anyone as Boss keep 30 days", "", "E030"),
        (space, "form Cup", "E072"),
        (
            space,
            "button \"More\" { add Cup { name = \"x\" } }",
            "E072",
        ),
        (space, "text me", "E058"),
    ] {
        let found = codes(&app(top, extra));
        assert!(
            found.iter().any(|(c, _)| *c == code),
            "expected {code}, got {found:?}: {top} {extra}"
        );
    }
    for unfinished in [
        "space Cup",
        "space Cup who Boss as Boss keep 30 days",
        "space Cup who anyone as Boss",
        "space Cup who anyone as Boss keep many days",
        "space Cup who anyone as Boss keep 30 days space Cup who anyone as Boss keep 30 days",
    ] {
        let found = codes(&app(unfinished, ""));
        assert!(!found.is_empty(), "{unfinished} was accepted");
    }

    let open = "app A space Cup who anyone as Boss keep 30 days data Cup { name: public Text } screen S { list Cup { text name } }";
    assert!(codes(open).iter().any(|(c, _)| *c == "E071"), "no roles");
    let empty = "app A roles Boss space Cup who anyone as Boss keep 30 days data Cup { n: Int = 0 } \
                 screen S who Boss { list Cup { text n button \"Up\" { n = n + 1 } } }";
    assert_eq!(codes(empty), vec![("E061", 1)]);
    let linked = "app A roles Boss space Cup who anyone as Boss keep 30 days data Kind { t: public Text } \
                  data Cup { kind: public Kind } screen S who Boss { form Kind list Kind { text t } list Cup { text kind.t } }";
    assert!(
        codes(linked).iter().any(|(c, _)| *c == "E073"),
        "{:?}",
        codes(linked)
    );
}

#[test]
fn anyone_may_send_a_record_in_but_never_read_one_back() {
    let app = |data: &str, screen: &str| {
        format!(
            "app A roles Boss data D {{ t: public Text secret: Text {data} keep 90 days }} data K {{ n: public Text }} \
             purpose P {{ reason \"Call them back\" uses D.secret who Boss }} \
             screen In for P {{ form K list K {{ text n }} list D {{ text t text secret button \"X\" {{ remove }} }} }} {screen}"
        )
    };
    let public = "screen Out for P who anyone { form D }";
    let accepted = compile(&app("", public)).unwrap();
    assert!(codegen::program(&accepted).contains("ui.form(\"D\", null, \"Call them back\")"));
    assert_eq!(codes(&app("unique t \"Taken.\"", public)), vec![]);
    assert_eq!(
        codes(&app("check secret != \"\" \"Write it.\"", public)),
        vec![]
    );
    for (data, screen, code) in [
        ("", "screen Out who anyone { form D }", "P006"),
        (
            "",
            "screen Out for P who anyone { form D list D { text secret } }",
            "P006",
        ),
        (
            "",
            "screen Out for P who anyone { form D list D where secret == \"x\" { text t } }",
            "P006",
        ),
        (
            "",
            "screen Out for P who anyone { form D if count(D where secret == \"1\") > 0 { text \"y\" } }",
            "P006",
        ),
        (
            "",
            "screen Out for P who anyone { list D { text t } }",
            "E029",
        ),
        (
            "",
            "screen Out for P who anyone { form D list D { button \"Y\" { remove } } }",
            "E029",
        ),
        ("unique secret \"Taken.\"", public, "E074"),
        ("k: K", public, "E074"),
    ] {
        let found = codes(&app(data, screen));
        assert!(
            found.iter().any(|f| f.0 == code),
            "{data} {screen}: {found:?}"
        );
    }
    // Which records are gone would tell what was in them, also on a screen that collects them.
    let thinned = "app A roles Boss data D { t: public Text secret: Text keep 90 days } \
                   purpose P { reason \"Call them back\" uses D.secret who Boss } \
                   screen In for P { list D { text t text secret } button \"Tidy\" { remove D where secret == \"x\" } } \
                   screen Out for P who anyone { form D list D { text t } }";
    assert!(
        codes(thinned).iter().any(|f| f.0 == "P007"),
        "{:?}",
        codes(thinned)
    );
}

#[test]
fn a_number_an_address_and_a_place_can_be_pressed_and_a_screen_printed() {
    let app = |body: &str| {
        format!(
            "app A data D {{ t: public Text n: public Int }} screen S {{ form D list D {{ {body} text n }} }}"
        )
    };
    let all = "print \"Print this\" phone t email t map \"{t}, {n}\"";
    let code = codegen::program(&compile(&app(all)).unwrap());
    assert!(code.contains("ui.print(\"Print this\")"), "{code}");
    for kind in ["phone", "email", "map"] {
        assert!(code.contains(&format!("ui.link(\"{kind}\", ")), "{code}");
    }
    assert_eq!(codes(&app("print text t")), vec![]);
    assert_eq!(codes(&app("phone n text t"))[0].0, "E050");
    // A link shows the value, so it is a use of it like any text.
    let open = "app A roles Boss data D { t: public Text secret: Text keep 90 days } \
                purpose P { reason \"Call them back\" uses D.secret who Boss } \
                screen In for P { form D list D { text secret } } screen Out who anyone { list D { text t phone secret } }";
    assert!(
        codes(open).iter().any(|c| c.0 == "P006"),
        "{:?}",
        codes(open)
    );
}

#[test]
fn terms_are_declared_once_and_say_something() {
    let with = |terms: &str| {
        format!(
            "app A {terms}\ndata P {{ x: public Text }} screen S {{ form P list P {{ text x }} }}"
        )
    };
    let said = with("terms \"Terms\" { \"Be \\\"kind\\\".\" }");
    assert_eq!(codes(&said), vec![]);
    let code = codegen::program(&compile(&said).unwrap());
    assert!(
        code.contains(r#"terms: {title: "Terms", body: ["Be \"kind\"."]},"#),
        "{code}"
    );
    assert!(codegen::program(&compile(&with("")).unwrap()).contains("terms: null,"));
    for empty in [
        "terms \"Terms\" { }",
        "terms \"\" { \"a\" }",
        "terms \"Terms\" { \"a\" \" \" }",
    ] {
        assert_eq!(codes(&with(empty)), vec![("E016", 1)], "{empty}");
    }
    let twice = with("terms \"A\" { \"a\" } terms \"B\" { \"b\" }");
    assert_eq!(codes(&twice), vec![("E011", 1)]);

    let changed = diff::diff(&said, &with("terms \"Terms\" { \"Be good.\" }")).unwrap();
    assert_eq!(changed.len(), 1);
    assert_eq!(changed[0].name, "terms");
}

#[test]
fn the_contract_says_where_a_protected_text_goes_to_a_map() {
    let source = |mark: &str| {
        format!(
            "app A purpose W {{ reason \"Needed for testing\" uses P.home }}\ndata P {{ home: {mark} Text place: public Text keep 90 days }}\nscreen S for W {{ form P list P {{\nmap home\nmap place }} }}"
        )
    };
    let found = compile(&source("personal")).unwrap().contract.maps;
    assert_eq!(found, vec![4]);
}

/// An app where the text on line 3 shows `value`, and `extra` is on line 1.
fn dated(extra: &str, value: &str) -> Vec<(&'static str, usize)> {
    codes(&format!(
        "app A {extra}\ndata P {{ day: public Date n: public Int by: public Int }}\nscreen S {{ form P list P {{ text day text n text by text {value} }} }}"
    ))
}

#[test]
fn parts_of_a_date_and_remainders() {
    for value in [
        "year(day)",
        "month(today)",
        "weekday(day) + 1",
        "week(day)",
        "week(day) + 7",
        "week(day) - week(today)",
        "n % 2",
        "n % by else 0",
        "n * 10 % 3",
    ] {
        assert_eq!(dated("", value), vec![], "{value}");
    }
    for (value, code) in [
        ("year()", "E100"),
        ("week(day, day)", "E100"),
        ("month(n)", "E050"),
        ("week(day) + week(day)", "E050"),
        ("week(day) == 32", "E050"),
        ("n % by", "E065"),
        ("n % 0", "E065"),
        ("n % 2 else 0", "S036"),
        ("day % 2", "E050"),
    ] {
        assert_eq!(dated("", value), vec![(code, 3)], "{value}");
    }
}

#[test]
fn a_function_of_your_own_goes_before_a_part_of_a_date() {
    let own = "fn week(day: Date) -> Int { return (day - 2024-01-01) / 7 }";
    assert_eq!(dated(own, "week(day) + 1"), vec![]);
    let code = codegen::program(
        &compile(&format!("app A {own} data P {{ day: public Date }} screen S {{ form P list P {{ text week(day) }} }}")).unwrap(),
    );
    assert!(!code.contains("rt.week"), "{code}");
    assert_eq!(
        dated(
            "fn week(day: Date) -> Date { return week(day) }",
            "week(day)"
        )[0]
        .0,
        "E057"
    );
}

#[test]
fn a_part_of_a_protected_date_is_protected() {
    let app = |action: &str| {
        codes(&format!(
            "app A data P {{ born: Date n: Int = 0 keep 90 days }} purpose W {{ reason \"Needed for testing\" uses P.born }}\nscreen S for W {{ form P list P {{ text born text n button \"B\" {{ {action} }} }} }}"
        ))
    };
    for part in ["year", "month", "weekday"] {
        assert_eq!(app(&format!("n = {part}(born)")), vec![("P002", 2)]);
        assert_eq!(
            app(&format!("log(\"{{{part}(born)}}\")")),
            vec![("P001", 2)]
        );
    }
    assert_eq!(app("log(\"{week(born)}\")"), vec![("P001", 2)]);
    assert_eq!(app("n = n % year(born) else 0"), vec![("P002", 2)]);
}

#[test]
fn a_list_can_be_sorted_by_several_fields() {
    let list = |order: &str| {
        codes(&format!(
            "app A data D {{ name: public Text }} data P {{ day: public Date slot: public Int down: public Int link: public D }}\nscreen S {{ form D form P list P by {order} {{ text day text slot text down text link.name }} }}"
        ))
    };
    let born = |order: &str| {
        codes(&format!(
            "app A data P {{ day: public Date born: Date keep 90 days }} purpose W {{ reason \"Needed for testing\" uses P.born }}\nscreen S for W {{ form P list P by {order} {{ text day }} }}"
        ))
    };
    for order in [
        "day, slot",
        "day down, slot",
        "slot, day down",
        "down down, day",
    ] {
        assert_eq!(list(order), vec![], "{order}");
    }
    assert_eq!(list("day, link"), vec![("E051", 2)]);
    assert_eq!(list("day, missing"), vec![("E053", 2)]);
    assert_eq!(list("day, day down"), vec![("E021", 2)]);
    assert_eq!(list("day,"), vec![("E010", 2)]);
    assert_eq!(born("day, born"), vec![]);
    let open = "app A data P { day: public Date born: Date = 2026-01-01 } screen S { form P\nlist P by day, born { text day button \"B\" { day = today } } }";
    assert_eq!(codes(open), vec![]);
    assert_eq!(
        codes(&open.replace("born: Date", "born: personal Date")),
        vec![("P006", 2)]
    );
}

/// A list of entries on line 3 with `clauses`, for a screen that is for `who`.
fn entries(who: &str, clauses: &str) -> Vec<(&'static str, usize)> {
    codes(&format!(
        "app A roles Staff, Board data Course {{ title: public Text }} data Entry {{ course: public Course name: Text phone: Text day: public Date n: public Int done: Bool = false keep 90 days }}\npurpose W {{ reason \"Needed for testing\" uses Entry.name who Staff, Board }} purpose All {{ reason \"Needed for testing\" uses Entry.name, Entry.phone who Staff }} screen Other for All {{ form Course form Entry list Entry {{ text name text phone text day text n text course.title if done {{ text \"Yes\" }} button \"Done\" {{ done = true }} }} }}\nscreen S {who} {{ {clauses} }}"
    ))
}

#[test]
fn a_list_can_be_searched_in_what_the_purpose_uses() {
    let list = |clauses: &str| {
        entries(
            "for W",
            &format!("list Entry {clauses} {{ text name text course.title }}"),
        )
    };
    for clauses in [
        "search name",
        "search name, course.title, day, n by day, n down empty \"None.\"",
        "as entry where count(Entry where course == entry.course) > 1 search course.title",
    ] {
        assert_eq!(list(clauses), vec![], "{clauses}");
    }
    for (clauses, code) in [
        ("search phone", "P006"),
        ("search done", "E101"),
        ("search course", "E051"),
        ("search course.missing", "E053"),
        ("search missing", "E053"),
        ("search name.length", "E052"),
        ("search name, name", "E106"),
        ("search", "E010"),
        ("by name search name", "E010"),
    ] {
        assert_eq!(list(clauses), vec![(code, 3)], "{clauses}");
    }
    let open = "list Entry search course.title { text course.title }";
    assert_eq!(entries("who anyone", open), vec![("E103", 3)]);
    let inner =
        "list Course as c { text title list Entry where course == c search name { text name } }";
    assert_eq!(entries("for W", inner), vec![("E102", 3)]);
}

#[test]
fn what_a_search_reads_is_in_the_checked_form() {
    let source = "app A data Course { title \"Course name\": public Text } data Entry { course: public Course name: Text keep 90 days } purpose W { reason \"Needed for testing\" uses Entry.name } screen S for W { form Course form Entry list Entry search name, course.title { text name } }";
    let program = compile(source).unwrap();
    let search = program.screens[0].body.iter().find_map(|node| match node {
        skimra::ir::Node::List { search, .. } => search.as_ref(),
        _ => None,
    });
    let read: Vec<_> = search
        .unwrap()
        .columns
        .iter()
        .map(|c| {
            let reads: Vec<_> = c.reads.iter().map(|(d, f)| format!("{d}.{f}")).collect();
            format!("{} = {}", c.label, reads.join(", "))
        })
        .collect();
    assert_eq!(
        read,
        [
            "Name = Entry.name",
            "Course: Course name = Entry.course, Course.title"
        ]
    );
}

#[test]
fn a_download_reads_its_fields_and_follows_the_purpose() {
    let export = |rest: &str| {
        entries(
            "for W",
            &format!("list Entry {{ text name }} export Entry {rest}"),
        )
    };
    for rest in [
        "{ name }",
        "where course.title != \"\" by day down, n \"Get it\" who Board { name, day, n, done, course.title }",
        "as entry where count(Entry where course == entry.course) > 1 { day }",
    ] {
        assert_eq!(export(rest), vec![], "{rest}");
    }
    for (rest, code) in [
        ("{ phone }", "P006"),
        ("where phone != \"\" { day }", "P006"),
        ("by phone { day }", "P006"),
        ("{ course }", "E051"),
        ("{ missing }", "E053"),
        ("{ name, day, name }", "E106"),
        ("{ }", "E010"),
        ("{ name, }", "E010"),
        ("where 1 == 1 { day }", "S031"),
        ("who Staff, Board { day }", "S035"),
        ("who Nobody { day }", "E027"),
        ("as entry { day }", "S010"),
    ] {
        assert_eq!(export(rest), vec![(code, 3)], "{rest}");
    }
    let anyone = "list Course { text title } export Course { title }";
    assert_eq!(entries("who anyone", anyone), vec![("P020", 3)]);
    let inside = "list Course { text title export Entry { day } }";
    assert_eq!(entries("who Board", inside), vec![("E104", 3)]);
    // Nothing but the purpose that no screen has left.
    assert_eq!(
        entries("who Board", "export Entry { day }"),
        vec![("S016", 2)]
    );
    assert_eq!(
        entries("who Board", "export Entry { name }"),
        vec![("P006", 3)]
    );
}

#[test]
fn a_download_shows_who_is_left() {
    let app = |other: &str| {
        codes(&format!(
            "app A data P {{ title: public Text sick: Bool = false }} purpose W {{ reason \"Needed for testing\" uses P.sick }} data Q {{ x: personal Bool = false n: public Int keep 90 days }} purpose V {{ reason \"Needed for testing\" uses Q.x }}\nscreen S for V {{ form Q list Q {{ text n if x {{ text \"Yes\" }} button \"B\" {{ x = true }} button \"C\" {{ remove Q where x }} }} }}\nscreen T {{ {other} }} screen U {{ form P list P {{ text title }} }}"
        ))
    };
    let with = |other| {
        app(other)
            .iter()
            .filter(|(code, _)| *code == "P007")
            .count()
    };
    assert_eq!(with("text \"Nothing\""), 0);
    // A download tells it just as a list does.
    assert!(with("list Q { text n }") > 0);
    assert_eq!(with("export Q { n }"), with("list Q { text n }"));
}

#[test]
fn a_download_is_in_the_checked_form() {
    let source = "app A roles Boss, Staff data P { title: public Text gone: Bool = false } screen S who Boss, Staff { form P let some = count(P) > 1 if some { export P where not gone who Boss { title } } list P { text title button \"B\" { gone = true } } }";
    let program = compile(source).unwrap();
    let [export] = program.exports.as_slice() else {
        panic!("{:?}", program.exports)
    };
    assert_eq!(
        (export.data.as_str(), export.who.join(",")),
        ("P", "Boss".into())
    );
    assert_eq!(
        export.columns[0].reads,
        [("P".to_string(), "title".to_string())]
    );
    assert_eq!((export.guard.len(), export.lets.len()), (1, 1));
    assert!(export.filter.is_some());
}

#[test]
fn who_pressed_a_button_cannot_show_in_what_is_left() {
    let app = |element: &str| {
        format!(
            "app A roles Staff purpose W {{ reason \"Needed for testing\" uses P.owner who Staff }}\ndata C {{ n: public Int }}\ndata P {{ n: public Int owner: Text = me keep 90 days }}\nfn anna(n: Int, who: personal Text) -> personal Bool {{ return n == 1 and who == \"anna\" }}\nfn mine(n: Int) -> personal Bool {{ return n == 1 and me == \"anna\" }}\nscreen S for W {{ form C form P list P {{ text owner }} button \"One\" {{ add C {{ n = 2 }} }} if anna(1, me) {{ text \"Hello\" }} if mine(1) {{ text \"You\" }} {element} }}\nscreen T who Staff {{ list C {{ text n }} list P {{ text n }} }}"
        )
    };
    let remove = "button \"B\" { remove }";
    for element in [
        "button \"B\" { remove C where me == \"anna\" }",
        "button \"B\" { remove C where n > 1 and me == \"anna\" }",
        "button \"B\" { let who = me remove C where who == \"anna\" }",
        "if me == \"anna\" { form C \"Mine\" }",
        "if me == \"anna\" { button \"B\" { remove C } }",
        "if me == \"anna\" { text n } else { form C \"Mine\" }",
        "let who = me if who == \"anna\" { form C \"Mine\" }",
        "if anna(1, me) { form C \"Mine\" }",
        "if mine(1) { form C \"Mine\" }",
        "button \"B\" { remove C where mine(n) }",
        "list C where me == \"anna\" { button \"B\" { remove } }",
        "list P where owner == me and me == \"anna\" { button \"B\" { remove } }",
        "list P where owner == me { if me == \"anna\" { button \"B\" { remove } } }",
    ] {
        let found = codes(&app(element));
        assert!(found.iter().any(|f| f.0 == "P003"), "{element}: {found:?}");
    }
    for element in [
        format!("list P where owner == me {{ {remove} }}"),
        format!("list P where owner == me and n > 1 {{ {remove} }}"),
        "if me == \"anna\" { text \"Hello Anna\" }".into(),
        "list P where me == owner { button \"B\" asks owner }".into(),
    ] {
        assert_eq!(codes(&app(&element)), vec![], "{element}");
    }
}

#[test]
fn a_protected_value_cannot_decide_that_a_space_is_removed() {
    // Everyone who has its address notices, whatever their screens show.
    let app = |list: &str| {
        format!(
            "app A roles Boss, Staff space E who anyone as Boss keep 30 days\ndata E {{ name: public Text note: Text }}\ndata C {{ n: public Int }}\npurpose W {{ reason \"Needed for testing\" uses E.note who Boss }}\nscreen S for W {{ list E {{ text name text note }} {list} }}\nscreen T who Staff {{ form C list C {{ text n }} }}"
        )
    };
    let end = "{ button \"End\" { remove } }";
    assert_eq!(codes(&app(&format!("list E {end}"))), vec![]);
    assert_eq!(
        codes(&app(&format!("list E where name == \"x\" {end}"))),
        vec![]
    );
    for element in [
        format!("list E where note == \"x\" {end}"),
        "button \"End\" { remove E where note == \"x\" }".into(),
    ] {
        assert_eq!(codes(&app(&element)), vec![("P007", 5)], "{element}");
    }
}

#[test]
fn a_written_out_number_other_than_zero_can_divide() {
    let app = |sum: &str| {
        format!(
            "app A\ndata Row {{ n: public Int }}\nscreen S {{ form Row list Row {{ text {sum} }} }}"
        )
    };
    for sum in ["n / 2", "n / -2", "n % -2"] {
        assert!(skimra::compile(&app(sum)).is_ok(), "{sum}");
    }
    for sum in ["n / 0", "n / -0", "n / n"] {
        let found = skimra::compile(&app(sum)).err().unwrap_or_default();
        assert!(found.iter().any(|d| d.code == "E065"), "{sum}: {found:?}");
    }
}

/// Whoever sees an open link knows which records could be chosen, and so who may have chosen this one.
#[test]
fn an_open_choice_does_not_tell_who_chose() {
    let app = |link: &str, screen: &str| {
        format!(
            "app A roles X, Y data T {{ title: public Text driver: public Text day: public Date }}\ndata S {{ trip: {link} by: Text = me keep 90 days }}\npurpose W {{ {REASON} uses {} who X }}\nscreen M for W {{ form T form S list S {{ text by text trip.title }} }}\nscreen O who Y {{ list T {{ text title text driver text day }} {screen} }}",
            if link.starts_with("public") {
                "S.by"
            } else {
                "S.by, S.trip"
            }
        )
    };
    let open = "list S { text trip.title }";
    for filter in [
        "driver == me",
        "driver != me",
        "day > today and driver != me",
        "count(T where driver == me) > 0",
    ] {
        let found = codes(&app(&format!("public T where {filter}"), open));
        assert_eq!(found, vec![("P007", 2)], "{filter}");
        // Those who see the link then have a purpose for it.
        let found = codes(&app(&format!("T where {filter}"), ""));
        assert_eq!(found, vec![], "{filter}");
    }
    assert_eq!(codes(&app("public T where day > today", open)), vec![]);
}

#[test]
fn files_are_fields_but_not_scalar_values() {
    let source = include_str!("../apps/files.skim");
    assert_eq!(codes(source), vec![]);
    let api = format!(
        "{source}\napi Photos for Repair {{ entries: list Fault {{ picture: image photo bill: file receipt }} add: form Fault }}"
    );
    assert_eq!(codes(&api), vec![]);
    for (from, to, expected) in [
        ("image photo", "image receipt", "E220"),
        ("image photo", "text photo", "E221"),
        ("image photo", "if photo == photo { text title }", "E221"),
        ("image photo", "if photo != none { text title }", "E222"),
        ("list Fault empty", "list Fault by photo empty", "E221"),
        ("list Fault empty", "list Fault search photo empty", "E221"),
        ("image photo", "file title", "E220"),
        ("form Fault", "export Fault { photo } form Fault", "E221"),
        (
            "receipt: optional File",
            "receipt: optional File unique photo \"Repeated\"",
            "E222",
        ),
        (
            "receipt: optional File",
            "receipt: optional File check photo == none \"No photo\"",
            "E222",
        ),
    ] {
        let found = codes(&source.replace(from, to));
        assert!(
            found.iter().any(|(code, _)| *code == expected),
            "{to}: {found:?}"
        );
    }
    assert!(
        codes(&source.replace(", Fault.photo", ""))
            .iter()
            .any(|(c, _)| c.starts_with('P'))
    );
}

#[test]
fn every_broken_declaration_is_reported() {
    let source =
        "app A\n\ndata P {\n  title public Text\n}\n\nscreen S {\n  text\n}\n\nfn f( {\n}\n";
    assert_eq!(
        codes(source),
        [("E010", 4), ("E010", 9), ("E010", 11)],
        "one error for each declaration"
    );
    // Indented words are fields, and not where to go on.
    let source =
        "app A\n\ndata P {\n  title public Text\n  data: public Text\n  screen: public\n}\n";
    assert_eq!(codes(source), [("E010", 4)]);
    // Without lines to go by, the first error is enough.
    assert_eq!(codes("app A data P { a b } data Q { a b }").len(), 1);
}

/// One mistake in an app must never look like two.
#[test]
fn one_broken_declaration_gives_one_error() {
    let mut tried = 0;
    for entry in std::fs::read_dir("apps").unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_none_or(|e| e != "skim") {
            continue;
        }
        let source = std::fs::read_to_string(&path)
            .unwrap()
            .replace("\r\n", "\n");
        let lines: Vec<&str> = source.lines().collect();
        let breaks = |at: &[usize], with: &str| {
            let changed = lines
                .iter()
                .enumerate()
                .map(|(i, line)| if at.contains(&i) { with } else { line });
            codes(&changed.collect::<Vec<_>>().join("\n"))
        };
        let ends: Vec<usize> = (1..lines.len()).filter(|i| lines[*i] == "}").collect();
        for (n, end) in ends.iter().enumerate() {
            tried += 1;
            let at = format!("{}:{}", path.display(), end + 1);
            assert_eq!(breaks(&[*end], "").len(), 1, "unclosed, {at}");
            assert_eq!(breaks(&[*end], "} }").len(), 1, "closed twice, {at}");
            if let Some(other) = ends.get(n + 1) {
                assert_eq!(breaks(&[*end, *other], "} }").len(), 2, "two, {at}");
            }
        }
    }
    assert!(tried > 300, "{tried}");
}
