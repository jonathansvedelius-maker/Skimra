use skimra::{compile, contract, format, report, rights};

const APP: &str = include_str!("../apps/payroll.skim");
const SEND: &str = "send Payroll { person: person hours: amount }";

fn rejects(source: &str, code: &str) {
    let errors = compile(source).unwrap_err();
    assert!(
        errors.iter().any(|e| e.code == code),
        "{code} missing: {errors:?}"
    );
}

#[test]
fn sending_requires_the_destination_for_values_and_decisions() {
    let plain = APP.replace(" to Payroll", "");
    rejects(&plain, "P040");
    rejects(&APP.replace(" to Payroll", " to log"), "P040");
    rejects(&APP.replace("Hours.person, ", ""), "P006");
    let constant = r#"send Payroll { person: "ready" hours: 1.0 }"#;
    let under = APP.replace(SEND, &format!("if amount > 0.0 {{ {constant} }}"));
    compile(&under).unwrap();
    rejects(&under.replace(" to Payroll", ""), "P040");
    rejects(
        &plain
            .replace(SEND, constant)
            .replace("where not sent", "where amount > 0.0 and not sent"),
        "P040",
    );
    rejects(&APP.replace(SEND, constant), "S016");
    let separate = APP
        .replace(
            "receiver Payroll",
            r#"receiver Other "Other system" { person: Text hours: Decimal(1) }
receiver Payroll"#,
        )
        .replace(
            SEND,
            &format!("{SEND} {}", SEND.replace("Payroll", "Other")),
        );
    rejects(&separate, "P040");
    compile(&separate.replace("to Payroll", "to Payroll to Other")).unwrap();
}

#[test]
fn checked_receiver_fields_and_buttons() {
    for (from, to, code) in [
        ("to Payroll", "to Payroll to Payroll", "E021"),
        ("hours: amount", "hours: person", "E050"),
        ("hours: amount", "hours: amount hours: 3.0", "E021"),
        ("hours: amount", "other: amount", "E185"),
        ("hours: amount", "", "E186"),
        ("hours: Decimal(1)", "hours: Hours", "E182"),
        ("Payroll Services", "", "E181"),
        ("send Payroll", "send Missing", "E184"),
        (
            "screen Month",
            "fn f() { send Payroll { person: \"A\" hours: 1.0 } } screen Month",
            "E183",
        ),
        (
            "data Hours",
            "roles Leader space Hours who anyone as Leader keep 30 days data Hours",
            "E180",
        ),
    ] {
        rejects(&APP.replace(from, to), code);
    }
    let open = r#"app Notice receiver Notice "Service" { ok: Bool }
        screen Home { button "Notify" { send Notice { ok: true } } }"#;
    compile(open).unwrap();
    rejects(
        &open.replace("send Notice { ok: true }", "log(true)"),
        "S010",
    );
    let formatted = format::format(APP).unwrap();
    compile(&formatted).unwrap();
    assert_eq!(format::format(&formatted).unwrap(), formatted);
}

#[test]
fn sending_reads_the_record_of_the_person_pressing_the_button() {
    let own = APP
        .replace("app PayrollRun", "app PayrollRun roles Worker")
        .replace("sent: Bool = false", "owner: Person = me seen by owner")
        .replace(
            "uses Hours.person",
            "who Worker uses Hours.owner, Hours.person",
        )
        .replace("sent = true", "")
        .replace("where not sent", "where owner == me")
        .replace("text person", "text \"Report\"");
    compile(&own).unwrap();
    rejects(&own.replace("where owner == me", ""), "P016");
}

#[test]
fn comparison_names_the_receiver_and_fields_in_both_languages() {
    for (lang, words) in [
        (
            "en",
            [
                "MORE Everyone",
                r#"Can send "Amount" to Payroll Services (Payroll.hours). Applies only to Hours where "Sent" is not ticked."#,
            ],
        ),
        (
            "sv",
            [
                "MER Alla",
                r#"Kan skicka "Amount" till Payroll Services (Payroll.hours). Gäller bara Hours där "Sent" inte är ikryssat."#,
            ],
        ),
    ] {
        let app = APP.replace(
            "app PayrollRun",
            &format!("app PayrollRun language \"{lang}\""),
        );
        let previous = app
            .replace(SEND, "")
            .replace(" to Payroll", "")
            .replace(
                "receiver Payroll \"Payroll Services\" {\n  person: Text\n  hours: Decimal(1)\n}",
                "",
            )
            .replace("text person", "text person text amount");
        let old = compile(&previous).unwrap();
        let before = rights::facts(&old).unwrap();
        let program = compile(&app).unwrap();
        let after = rights::facts(&program).unwrap();
        let changes = rights::compare(&before, &after);
        let text = report::compared(&old, &program, &changes, &[]);
        assert!(words.iter().all(|w| text.contains(w)), "{text}");
        assert!(contract::json(&program).contains(r#""sends":["Payroll"]"#));
        let other = compile(&app.replace("Payroll Services", "Other company")).unwrap();
        let other = rights::facts(&other).unwrap();
        assert!(
            rights::compare(&after, &other)
                .iter()
                .any(|c| c.kind == "MORE" && c.fact.action.contains("Other company"))
        );
    }
}

/// A button that fails sends nothing, so whatever can make it fail tells the receiver something.
#[test]
fn what_can_stop_a_button_decides_whether_it_sends() {
    let app = |uses: &str, step: &str| {
        let receiver = if step.contains("send") {
            r#"receiver Out "Other Co" { n: Int }"#
        } else {
            ""
        };
        format!(
            r#"app A {receiver}
data Thing {{ title: public Text secret: Int note: personal Text = "" keep until removed "It is used until it breaks" }}
data Mark {{ value: Int check value > 10 "Too small." keep 90 days }}
data Tie {{ thing: Thing keep 90 days }}
purpose Keep {{ reason "Keep the things we have" uses Thing.secret, Thing.note, Mark.value, Tie.thing{uses} }}
screen S for Keep {{
  form Thing form Mark form Tie
  list Mark {{ text value }}
  list Tie {{ text thing.title }}
  list Thing {{ text title text secret text note
    button "Go" {{ {step} }}
    button "Note" {{ note = "x" }} button "Drop" {{ remove }} }}
}}"#
        )
    };
    let send = "send Out { n: 1 }";
    for step in [
        "add Mark { value = secret }",
        "secret = secret * 2",
        "let x = secret + 1 note = \"{x}\"",
        "note = note + note",
        "change Mark { value = -value }",
        "remove",
    ] {
        // Also when the line that sends comes first.
        for both in [format!("{send} {step}"), format!("{step} {send}")] {
            rejects(&app("", &both), "P040");
            compile(&app(" to Out", &both)).unwrap();
        }
        let log = format!("log(\"done\") {step}");
        rejects(&app("", &log), "P003");
        compile(&app(" to log", &log)).unwrap();
    }
    for step in [
        "if secret > 5 { note = title }",
        "note = \"seen\"",
        "if secret > 5 { note = \"high\" }",
    ] {
        compile(&app("", &format!("{send} {step} log(mask(note))"))).unwrap();
    }
}

/// What is only computed when nothing is left, or once for each record that is, tells which ones they are.
#[test]
fn a_log_inside_a_count_follows_what_is_counted() {
    let app = |uses: &str, value: &str| {
        format!(
            r#"app A
data Thing {{ title: public Text secret: Int note: Int keep 90 days }}
fn noisy() -> Int uses log {{ log("called") return 0 }}
purpose Keep {{ reason "Keep the things we have" uses Thing.secret, Thing.note{uses} }}
screen S for Keep {{ form Thing list Thing {{ text title text secret text note button "Go" {{ note = {value} }} }} }}"#
        )
    };
    for value in [
        "most(Thing.secret where secret > 5) else noisy()",
        "average(Thing.note where secret > 5) else noisy()",
        "sum(Thing.note * noisy() where secret > 5)",
    ] {
        rejects(&app("", value), "P003");
        compile(&app(" to log", value)).unwrap();
    }
}

/// The same when what can fail stands outside the button: it is worked out again when the button is pressed.
#[test]
fn what_can_stop_a_button_is_also_looked_for_outside_it() {
    let app = |uses: &str, around: &str| {
        let receiver = if around.contains("send") {
            r#"receiver Out "Other Co" { n: Int }"#
        } else {
            ""
        };
        format!(
            r#"app A {receiver}
data Item {{ title: public Text secret: Int keep 90 days }}
purpose P {{ reason "Keep the things we have" uses Item.secret{uses} }}
screen S for P {{ form Item list Item {{ text title text secret {around} }} }}"#
        )
    };
    let doubled = "let m = mask(secret + secret) text m";
    for around in [
        format!("{doubled} button \"Go\" {{ STEP }}").replace("STEP", "log(m)"),
        format!("{doubled} let n = \"{{m}}!\" text n button \"Go\" {{ log(n) }}"),
        format!("{doubled} if m == \"x\" {{ button \"Go\" {{ log(\"yes\") }} }}"),
        "if mask(secret + secret) == \"x\" { button \"Go\" { log(\"yes\") } }".into(),
    ] {
        rejects(&app("", &around), "P003");
        compile(&app(" to log", &around)).unwrap();
    }
    let send = format!("{doubled} button \"Go\" {{ if m == \"x\" {{ send Out {{ n: 1 }} }} }}");
    rejects(&app("", &send), "P040");
    compile(&app(" to Out", &send)).unwrap();
    // What cannot fail, or is not used in the button, stops nothing.
    for around in [
        "let m = mask(secret) text m button \"Go\" { log(m) }",
        "let x = secret let m = mask(x) text m button \"Go\" { log(m) }",
        "let m = mask(secret + secret) text m button \"Go\" { log(title) }",
    ] {
        compile(&app("", around)).unwrap();
    }
}

/// A name that the button only writes as a text is not worked out there, or it could stop the button.
#[test]
fn a_text_that_looks_like_a_name_in_the_code_brings_nothing_in() {
    let code = |text: &str| {
        let source = format!(
            r#"app A data Item {{ secret: Int keep 90 days }}
purpose P {{ reason "Keep the things we have" uses Item.secret }}
screen S for P {{ form Item list Item {{ let x = secret + secret text x button "Go" {{ log("{text}") }} }} }}"#
        );
        let code = skimra::codegen::program(&compile(&source).unwrap());
        // Only what the button does. The screen works out x, as it should.
        let (_, run) = code.split_once("run: ").unwrap();
        run.replace(text, "said")
    };
    for text in ["v0", "a v0 \\\" v0", "v0\\\\"] {
        assert_eq!(code(text), code("hello"), "{text}");
    }
}

#[test]
fn a_choice_that_is_gone_and_a_rule_about_me_stop_a_button_too() {
    let pick = |drop: &str, uses: &str| {
        format!(
            r#"app A
data Target {{ title: public Text flag: Bool keep until removed "It is used until it breaks" }}
data Item {{ label: public Text ref: optional Target = none keep 90 days }}
purpose P {{ reason "Keep the things we have" uses Target.flag, Item.ref{uses} }}
screen S for P {{ form Target form Item
  list Target {{ text title text flag {drop} }}
  list Item {{ text label if ref != none {{ text ref.title }} button "Pick" asks ref {{ log("picked") }} }} }}"#
        )
    };
    let chosen = "if flag { button \"Drop\" { remove } }";
    rejects(&pick(chosen, ""), "P003");
    compile(&pick(chosen, " to log")).unwrap();
    compile(&pick("button \"Drop\" { remove }", "")).unwrap();

    let rule = |test: &str, to: &str| {
        format!(
            r#"app A roles Staff
data Item {{ title: public Text check title != {test} "Not that." }}
purpose P {{ reason "Keep the things we have" uses Item.title{to} who Staff }}
screen S who Staff {{ form Item list Item {{ text title button "Go" {{ title = "alice" log("ok") }} }} }}"#
        )
        .replace(
            if to.is_empty() { "purpose P { reason \"Keep the things we have\" uses Item.title who Staff }\n" } else { "\0" },
            "",
        )
    };
    rejects(&rule("me", ""), "P003");
    compile(&rule("\"x\"", "")).unwrap();
    rejects(
        &rule("mask(me == \"anna\" and 4000000000 * 4000000000 > 0)", ""),
        "P003",
    );
}

/// From the review: what is left tells what decided it, also through a link that is open.
#[test]
fn what_is_left_is_not_told_by_what_cannot_be_removed() {
    let app = |keep: &str, hand: &str| {
        format!(
            r#"app A
roles Boss, Hand
data Room {{ title: public Text }}
data Visit {{ room: public Room ended: Date {keep} }}
purpose P {{ reason "Know when a visit is over" uses Visit.ended who Boss }}
screen Work for P {{ form Room form Visit list Visit {{ text room.title text ended }} }}
screen Rooms who {hand} {{ list Room {{ text title button "Remove" {{ remove }} }} }}"#
        )
    };
    rejects(&app("keep 1 days after ended", "Hand"), "P006");
    compile(&app("keep 1 days", "Hand")).unwrap();
}

/// From the review: `me` inside a function, and a message that becomes too large.
#[test]
fn a_function_or_a_message_that_fails_stops_a_button_too() {
    let app = |body: &str, step: &str| {
        format!(
            r#"app A
roles Staff
data Thing {{ title: public Text }}
fn inner(n: Int) -> Text {{ return mask({body}) }}
fn trap(n: Int) -> Text {{ return "{{inner(n)}}!" }}
screen S who Staff {{ form Thing list Thing {{ text title button "Go" {{ {step} }} }} }}"#
        )
    };
    let fails = r#"me == "anna" and n * n > 0"#;
    let log = r#"log("pressed") title = trap(4000000000)"#;
    rejects(&app(fails, log), "P003");
    rejects(&app(fails, "title = trap(4) log(title)"), "P003");
    let send = r#"send Out { n: 1 } title = trap(4000000000)"#;
    let out = app(fails, send).replace("app A\n", "app A\nreceiver Out \"Other Co\" { n: Int }\n");
    rejects(&out, "P040");
    // Nothing there can fail.
    compile(&app(r#"me == "anna" and n > 0"#, log)).unwrap();

    let send = |uses: &str, text: &str| {
        format!(
            r#"app A receiver Out "Other Co" {{ t: Text }}
data Item {{ title: public Text secret: Text kind: personal Choice("a", "b") keep 90 days }}
purpose P {{ reason "Send it to the other company" uses Item.secret, Item.kind to Out{uses} }}
screen S for P {{ form Item list Item {{ text title text secret text kind
  button "Go" {{ log("pressed") send Out {{ t: {text} }} }} }} }}"#
        )
    };
    let long = r#""{secret}{secret}{secret}""#;
    rejects(&send("", long), "P003");
    compile(&send(" to log", long)).unwrap();
    // What stands around a short value can be long.
    rejects(&send("", "kind"), "P003");
    // Beside a long text it can be what makes the message too large.
    let beside = |uses: &str| {
        let two = send(uses, "title k: kind");
        two.replace("{ t: Text }", "{ t: Text k: Text }")
    };
    rejects(&beside(""), "P003");
    compile(&beside(" to log")).unwrap();
    // Too many can be waiting, so that it is sent at all can stop the button.
    let inside = |uses: &str| {
        let sent = send(uses, "\"fixed\"");
        sent.replace(
            "send Out { t: \"fixed\" }",
            "if kind == \"a\" { send Out { t: \"fixed\" } }",
        )
    };
    rejects(&inside(""), "P003");
    compile(&inside(" to log")).unwrap();
    for text in ["\"fixed\"", "title"] {
        compile(&send("", text).replace(" to Out", "")).unwrap();
    }
}

/// From the review: what else tells that a button with a message stopped.
#[test]
fn a_message_that_stops_a_button_shows_in_what_else_it_sends() {
    let app = |to: &str, step: &str| {
        format!(
            r#"app A receiver Out "Other Co" {{ t: Text k: Bool }} receiver Two "Third Co" {{ t: Text }}
roles Staff
data Item {{ title: public Text secret: Text flag: personal Bool n: personal Int done: Bool = false keep 90 days }}
purpose P {{ reason "Send it to the other company" uses Item.secret, Item.flag, Item.n who Staff {to} }}
screen Open who anyone {{ list Item {{ text title if done {{ text "Done" }} }} }}
screen S for P {{ form Item list Item {{ text title text secret text flag text n
  button "Go" {{ {step} }} button "Done" {{ done = true send Two {{ t: "x" }} }} }} }}"#
        )
    };
    // A long text that is written in the code, beside a value: false is longer than true.
    let long = format!(
        "log(\"ok\") send Out {{ t: \"{}\" k: flag }}",
        "x".repeat(65_520)
    );
    rejects(&app("to Out", &long), "P003");
    compile(&app("to Out to log", &long)).unwrap();
    // The first company may not know anything protected, and gets nothing when the second message fails.
    let two = r#"send Two { t: "x" } if flag { send Out { t: "x" k: true } }"#;
    rejects(&app("to Out", two), "P040");
    compile(&app("to Out to Two", two)).unwrap();

    // The same for what only some people may see, though nobody typed it in.
    let owned = |to: &str| {
        format!(
            r#"app A receiver Out "Other Co" {{ t: Text }} receiver Two "Third Co" {{ t: Text }}
roles Staff, Board
data Item {{ title: public Text secret: Text status: Text = "new" seen by Board changed by Board keep 90 days }}
purpose P {{ reason "Send it to the other company" uses Item.secret who Board to Out{to} }}
screen S for P {{ form Item list Item {{ text title text secret text status
  button "Go" {{ log("ok") send Two {{ t: "x" }} if status == "new" {{ send Out {{ t: "x" }} }} }}
  button "Next" {{ status = "old" }} }} }}
screen T who Staff {{ text "Hello" }}"#
        )
    };
    rejects(&owned(""), "P040");
    compile(&owned(" to Two")).unwrap();
}
