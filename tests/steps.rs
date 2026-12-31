//! Steps between the values of a field, the history of them, and lines for a limited number of places.
use skimra::rights::facts;
use skimra::{compile, format, report};

fn codes(source: &str) -> Vec<&'static str> {
    let found = compile(source).err().unwrap_or_default();
    // Unused fields and roles do not matter in these small programs.
    let found = found
        .iter()
        .filter(|d| !["S010", "S011", "S016", "S019"].contains(&d.code));
    found.map(|d| d.code).collect()
}

const ALL: &str = r#""New" to "Open", "No" "Open" to "Done""#;

/// `inside` is in a list of all cases. The other buttons take every step, so that none is unused.
fn cases(steps: &str, inside: &str) -> String {
    format!(
        r#"app A roles Guest, Staff
data Case {{
  title: Text owner: Person = me ready: public Bool = false
  state: Choice("New", "Open", "Done", "No") = "New" steps {{ {steps} }}
  seen by owner, Staff changed by Staff
  keep 90 days
}}
purpose W {{ reason "Needed for testing" uses Case.title, Case.owner, Case.state.person who Staff }}
purpose M {{ reason "Follow your own case" uses Case.title, Case.owner who Guest }}
screen S for W {{ form Case
  list Case {{ text title text state
    if state == "New" {{ button "O" {{ state = "Open" }} button "N" {{ state = "No" }} }}
    if state == "Open" {{ button "D" {{ state = "Done" }} }}
  }}
  list Case {{ {inside} }}
}}
screen T for M {{ list Case where owner == me {{ text title history state }} }}"#
    )
}

fn accepted(inside: &str) {
    let source = cases(ALL, inside);
    assert_eq!(codes(&source), Vec::<&str>::new(), "{inside}");
}

fn stopped(source: &str, code: &str) {
    let found = codes(source);
    assert!(
        found.contains(&code),
        "expected {code}, got {found:?}: {source}"
    );
}

#[test]
fn a_step_is_accepted_when_every_value_there_leads_to_it() {
    for inside in [
        r#"if state == "New" { button "B" { state = "Open" } }"#,
        r#"if "New" == state { button "B" { state = "Open" } }"#,
        r#"if state == "New" and ready { button "B" { state = "Open" } }"#,
        r#"if not (state != "New" or ready) { button "B" { state = "Open" } }"#,
        r#"if state != "New" { text title } else { button "B" { state = "Open" } }"#,
        r#"if state != "Done" and state != "No" and state != "Open" { button "B" { state = "No" } }"#,
        // What it already is takes no step.
        r#"if state == "New" or state == "Open" { button "B" { state = "Open" } }"#,
        // One step after the other, and either of them.
        r#"if state == "New" { button "B" { state = "Open" state = "Done" } }"#,
        r#"if state == "New" { button "B" { if ready { state = "Open" } else { state = "No" } } }"#,
        r#"if state == "New" { button "B" { if ready { state = "Open" } if state == "Open" { state = "Done" } } }"#,
        r#"button "B" { if state == "Open" { state = "Done" } }"#,
        r#"button "B" { change Case where state == "Open" { state = "Done" } }"#,
        "history state",
        "history state with person",
    ] {
        accepted(inside);
    }
    // What a person chooses is protected, like all that is typed in.
    for inside in [
        r#"if state == "New" { button "B" asks state }"#,
        r#"button "B" asks state"#,
        r#"button "B" asks state { if state == "Open" { state = "Done" } }"#,
    ] {
        let source = cases(ALL, inside).replace("Case.title,", "Case.title, Case.state,");
        assert_eq!(codes(&source), Vec::<&str>::new(), "{inside}");
    }
}

#[test]
fn a_step_that_is_not_there_is_stopped() {
    for inside in [
        r#"button "B" { state = "Done" }"#,
        r#"if state == "New" { button "B" { state = "Done" } }"#,
        r#"if state == "New" or ready { button "B" { state = "Open" } }"#,
        r#"if state != "New" { button "B" { state = "Done" } }"#,
        r#"if state == "Open" { text title } else { button "B" { state = "Done" } }"#,
        r#"if state == "New" { button "B" { state = "Open" state = "No" } }"#,
        r#"if state == "New" { button "B" { if ready { state = "Open" } state = "Done" } }"#,
        r#"button "B" { change Case { state = "Done" } }"#,
        r#"if state == "Open" { button "B" { change Case { state = "Done" } } }"#,
        r#"if state == "Done" { button "B" asks state }"#,
        // Where the button is says nothing about the value once it has changed.
        r#"if state == "Open" { button "B" { state = "Done" state = "Open" } }"#,
    ] {
        stopped(&cases(ALL, inside), "E132");
    }
    stopped(&cases(ALL, r#"button "B" { state = "{title}" }"#), "E133");
    stopped(
        &cases(
            ALL,
            r#"button "B" { add Case { title = "x" state = "Done" } }"#,
        ),
        "E133",
    );
}

#[test]
fn steps_must_fit_the_field_and_be_used() {
    for (steps, code) in [
        (r#""New" to "Open", "No" "Open" to "Gone""#, "E130"),
        (r#""New" to "Open", "Open" "Open" to "Done", "No""#, "E130"),
        (r#""New" to "New" "Open" to "Done", "No""#, "E130"),
        (r#""New" to "Open" "New" to "No" "Open" to "Done""#, "E130"),
        (r#""New" to "Open" "Open" to "Done""#, "E134"),
        (r#""New" to "Open", "No" "Open" to "Done", "No""#, "E135"),
    ] {
        stopped(&cases(steps, "text title"), code);
    }
    let source = cases(ALL, "text title");
    stopped(&source.replace(r#"= "New" steps"#, "steps"), "E131");
    stopped(
        &source.replace(
            "ready: public Bool = false",
            "ready: public Bool = false steps { \"a\" to \"b\" }",
        ),
        "E130",
    );
}

#[test]
fn a_history_is_for_those_who_may_see_the_record_and_names_need_a_purpose() {
    stopped(&cases(ALL, "history title"), "E136");
    let source = cases(ALL, "text title");
    let outside = source.replace("screen T for M {", "screen T for M { history state");
    stopped(&outside, "E136");
    let everybody = source.replace("list Case where owner == me", "list Case");
    stopped(&everybody.replace("text title history", "history"), "P015");
    let named = source.replace("history state }", "history state with person }");
    stopped(&named, "P006");
    // The field may be open. What happened to somebody's record is not.
    let open = everybody
        .replace("state: Choice", "state: public Choice")
        .replace("text title history", "history");
    stopped(&open, "P015");
    // Without roles nobody knows who somebody is.
    let nobody = r#"app A
data Case { title: public Text state: Choice("New", "Done") = "New" steps { "New" to "Done" } }
screen S { form Case list Case { text title history state with person button "B" { if state == "New" { state = "Done" } } } }"#;
    stopped(nobody, "E137");
    assert_eq!(
        codes(&nobody.replace(" with person", "")),
        Vec::<&str>::new()
    );
}

/// `line` is what the data says about places, and `inside` is shown to everybody.
fn entries(line: &str, inside: &str) -> String {
    format!(
        r#"app A roles Guest, Staff
data Course {{ name: public Text seats: public Int code: Text seen by Staff changed by Staff keep 90 days }}
data Entry {{
  course: public Course wish: Text gone: public Bool = false sick: personal Bool = false
  owner: Person = me friend: optional Person = none kind: public Choice("a", "b")
  seen by owner, Staff changed by Staff
  {line}
  keep 90 days
}}
purpose W {{ reason "Needed for testing" uses Course.code, Entry.wish, Entry.sick, Entry.owner, Entry.friend who Staff }}
purpose M {{ reason "Follow your own entry" uses Entry.wish, Entry.owner, Entry.friend who Guest }}
screen S for W {{ form Course form Entry list Course {{ text name text code button "R" asks seats }}
  list Entry {{ text wish text placed text waiting button "G" asks gone, sick }} }}
screen T for M {{ {inside} }}"#
    )
}

#[test]
fn a_line_is_read_like_what_decides_it() {
    let mine = "list Entry where owner == me { text wish text waiting }";
    for line in [
        "places 12",
        "places 12 where not gone",
        "places 12 for each course",
        "places 12 for each course, kind where not gone and kind == \"a\"",
        "places course.seats for each course where not gone",
        "places course.seats for each owner, course",
    ] {
        assert_eq!(codes(&entries(line, mine)), Vec::<&str>::new(), "{line}");
    }
    // When all of it is public, everybody may count the free places.
    for inside in [
        "text count(Entry where placed)",
        "list Course as c { text name text count(Entry where course == c and waiting > 0) }",
        "list Entry by waiting { text placed }",
    ] {
        let source = entries("places course.seats for each course where not gone", inside);
        assert_eq!(codes(&source), Vec::<&str>::new(), "{inside}");
    }
    // What decides it is not told to those who may not know it.
    stopped(&entries("places 12 where not sick", mine), "P006");
    stopped(
        &entries("places 12 for each owner", "text count(Entry where placed)"),
        "P015",
    );
    stopped(
        &entries("places 12 for each owner", "list Entry { text placed }"),
        "P015",
    );
}

#[test]
fn a_line_that_cannot_be_kept_is_stopped() {
    let mine = "list Entry where owner == me { text wish text waiting }";
    for (line, code) in [
        ("places 0", "E140"),
        ("places kind", "E140"),
        ("places course.seats", "E140"),
        ("places course.name for each course", "E140"),
        ("places count(Course)", "E140"),
        // This once went round in a circle until the compiler stopped.
        ("places placed.seats for each course", "E140"),
        ("places waiting", "E140"),
        ("places 1 where wish == course.name", "E141"),
        ("places 1 where owner == me", "E141"),
        ("places 1 where count(Entry) > 1", "E141"),
        ("places 1 where waiting > 1", "E141"),
        ("places 1 for each wish", "E142"),
        ("places 1 for each friend", "E142"),
        ("places 1 for each sick", "E142"),
        ("places 1 for each nothing", "E053"),
        ("places 1 check waiting < 3 \"Too many.\"", "E143"),
        ("places 1 places 2", "E010"),
    ] {
        stopped(&entries(line, mine), code);
    }
    for inside in [
        r#"button "B" { placed = true }"#,
        r#"button "B" asks waiting"#,
        r#"button "B" { add Entry { waiting = 1 } }"#,
    ] {
        let source = entries("places 1", mine).replace(
            "text waiting button",
            &format!("text waiting {inside} button"),
        );
        stopped(&source, "E144");
    }
}

fn told(old: &str, new: &str) -> String {
    let (old, new) = (compile(old).expect("old"), compile(new).expect("new"));
    let (a, b) = (facts(&old).unwrap(), facts(&new).unwrap());
    let (changes, notes) = report::review(&old, &new, &a, &b);
    report::compared(&old, &new, &changes, &notes)
}

const JOBS: &str = r#"app Jobs
language "sv"
roles Guest "Gäst", Staff "Personal"
data Job {
  title: public Text
  state "Läge": Choice("New", "Open", "Done") = "New" steps {
    "New" to "Open"
    "Open" to "Done"
  }
  place: public Text
  places 3 where state != "Done"
  keep 90 days
}
screen All "Alla" who Guest, Staff {
  form Job
  list Job {
    text title
    text place
    text placed
    if state == "New" {
      button "O" { state = "Open" }
    }
    if state == "Open" {
      button "D" { state = "Done" }
    }
    if state == "Done" {
      text "Klart"
    }
  }
}
screen Office "Kontoret" who Staff { list Job { text title text place } }
"#;

#[test]
fn a_new_step_and_a_shown_history_are_told_in_both_languages() {
    let more = JOBS
        .replace(r#""New" to "Open""#, r#""New" to "Open", "Done""#)
        .replace(
            r#"button "O" { state = "Open" }"#,
            r#"button "O" { state = "Open" } button "Skip" { state = "Done" }"#,
        );
    let said = told(JOBS, &more);
    assert!(said.contains("MER"), "{said}");
    assert!(
        said.contains(r#"Kan ändra "Läge" från "New" till "Done""#),
        "{said}"
    );
    let shown = JOBS.replace("text placed", "text placed history state");
    let said = told(JOBS, &shown);
    assert!(
        said.contains("Kan se varje steg som \"Läge\" har tagit, och när"),
        "{said}"
    );
    let english = |text: &str| text.replace("language \"sv\"\n", "");
    let said = told(&english(JOBS), &english(&more));
    assert!(
        said.contains(r#"Can take "Läge" from "New" to "Done""#),
        "{said}"
    );
    let said = told(&english(JOBS), &english(&shown));
    assert!(said.contains("Can see each step that"), "{said}");
    assert!(told(&more, JOBS).contains("MINDRE"));
}

#[test]
fn steps_and_places_that_come_or_go_are_told() {
    let steps = &JOBS[JOBS.find(" steps {").unwrap()..JOBS.find("  place: ").unwrap()];
    let free = JOBS.replace(steps, "\n");
    let said = told(JOBS, &free);
    assert!(
        said.contains("MER \"Läge\" i Job kan ändras hur som helst."),
        "{said}"
    );
    let said = told(&free, JOBS);
    assert!(
        said.contains("MINDRE \"Läge\" i Job kan bara ändras stegvis") && !said.contains("MER "),
        "{said}"
    );
    let said = told(JOBS, &JOBS.replace("places 3", "places 5"));
    assert!(
        said.contains("ÄNDRAT Antal platser i Job: 5. Förut: 3."),
        "{said}"
    );
    let said = told(JOBS, &JOBS.replace(r#"where state != "Done""#, ""));
    assert!(said.contains("Vilka som räknas är ändrat."), "{said}");
}

#[test]
fn the_formatter_keeps_steps_and_places_readable() {
    let messy = r#"app A data B { a: Choice("x","y")="x" steps{"x" to "y","z" "y" to "z"} places 3 for each c where a!="x" unique c "No." } screen S { list B { history a with person text a } }"#;
    let tidy = "app A

data B {
  a: Choice(\"x\", \"y\") = \"x\" steps {
    \"x\" to \"y\", \"z\"
    \"y\" to \"z\"
  }
  places 3 for each c where a != \"x\"
  unique c \"No.\"
}

screen S {
  list B {
    history a with person
    text a
  }
}
";
    let made = format::format(messy).expect("format");
    assert_eq!(made, tidy);
    assert_eq!(format::format(&made).expect("again"), tidy);
}

#[test]
fn a_field_can_still_be_called_like_the_new_words() {
    let source = r#"app A
data B { steps: public Int history: public Text places: public Int each: public Int placed: public Bool waiting: public Int }
screen S { form B list B by places { text steps text history text places text each text placed text waiting button "C" { places = places + 1 } } }"#;
    assert_eq!(codes(source), Vec::<&str>::new());
}

/// Found by tests/leaks.mjs: `waiting` counted as open although nothing else in the record is, so it told that
/// other people's records are there.
#[test]
fn a_line_does_not_open_a_record_that_is_only_for_some() {
    let app = |size: &str, inside: &str| {
        format!(
            r#"app A roles Staff, Boss
data Item {{ size: {size} owner: Person = me seen by owner, Boss changed by owner, Boss places 2 keep 90 days }}
purpose P {{ reason "Needed for testing" uses Item.size, Item.owner who Staff, Boss }}
screen S for P {{ form Item list Item where owner == me {{ text size text waiting button "R" {{ remove }} }} }}
screen T who Staff, Boss {{ {inside} }}"#
        )
    };
    for inside in [
        "text sum(Item.waiting)",
        "text count(Item)",
        "text count(Item where placed)",
        "list Item { text waiting }",
        "list Item where waiting > 0 { text \"x\" }",
    ] {
        let found = codes(&app("Int", inside));
        let kept = found.iter().any(|c| ["P015", "P016"].contains(c));
        assert!(kept, "{inside}: {found:?}");
    }
    // When something in the record is open, that it is there is no secret, and neither is the line.
    let open = codes(&app("public Int", "text sum(Item.waiting)"));
    assert!(
        !open.iter().any(|c| ["P015", "P016"].contains(c)),
        "{open:?}"
    );
}

fn tasks(steps: &str, inside: &str) -> String {
    format!(
        r#"app A roles Staff
data Task {{ title: public Text status: Choice({steps} }} keep 90 days }}
screen Desk who Staff {{ form Task list Task {{ text title text status {inside} }} }}"#
    )
}

/// From an independent review. The server refused these steps, but the button should never have been accepted.
#[test]
fn what_a_field_can_be_is_followed_through_the_whole_button() {
    let four = r#""New", "Review", "Done", "Off") = "New" steps { "New" to "Review", "Off" "Review" to "Done""#;
    let off = r#"if status == "New" { button "Off" { status = "Off" } }"#;
    // It can be Off when the button is pressed, since the way without a change leaves it as it was.
    let either = r#"button "F" { if status == "New" { status = "Review" } status = "Done" }"#;
    stopped(&tasks(four, &format!("{off} {either}")), "E132");
    // The same button is right when it can only be New or Review.
    let sure = format!(r#"{off} if status == "New" or status == "Review" {{ {either} }}"#);
    assert_eq!(codes(&tasks(four, &sure)), Vec::<&str>::new());
    let written = r#"button "F" { if status != "New" { title = "x" } else { status = "Review" } status = "Done" }"#;
    let sure = format!(r#"{off} if status == "New" or status == "Review" {{ {written} }}"#);
    assert_eq!(codes(&tasks(four, &sure)), Vec::<&str>::new());

    let three = r#""New", "Paid", "Review") = "New" steps { "New" to "Paid", "Review""#;
    let old = r#"let old = status if status == "New" { button "C" asks status { if old == "New" { status = "Review" } } }"#;
    stopped(&tasks(three, old), "E132");

    // The record of the button can be one of the many, and so can one that is still to come.
    let trap = r#"if status == "New" { button "T" { change Task where status == "New" { status = "Paid" } status = "Review" } }"#;
    stopped(&tasks(three, trap), "E132");
    let pairs = r#"button "T" { change Task where status == "New" { status = "Review" change Task where status == "New" { status = "Paid" } } }"#;
    stopped(&tasks(three, pairs), "E132");
}

/// From the review after that one: these are right, and were stopped.
#[test]
fn what_a_field_cannot_be_does_not_stop_a_step() {
    let line = r#""New", "Paid", "Sent") = "New" steps { "New" to "Paid" "Paid" to "Sent""#;
    // Both ways end at Paid, whichever of them it is that writes nothing.
    for second in [
        r#"if status == "Paid" { title = "x" } else { status = "Paid" }"#,
        r#"if status != "Paid" { status = "Paid" } else { title = "x" }"#,
    ] {
        let both = format!(
            r#"if status == "New" {{ button "S" {{ if title == "y" {{ status = "Paid" }} {second} status = "Sent" }} }}"#
        );
        assert_eq!(codes(&tasks(line, &both)), Vec::<&str>::new(), "{second}");
    }

    let round = r#""New", "Paid", "Sent") = "New" steps { "New" to "Paid" "Paid" to "Sent" "Sent" to "New""#;
    let pay = r#"if status == "New" { button "P" { status = "Paid" } }"#;
    let button = |status: &str, change: &str| {
        let button =
            format!(r#"if status == "{status}" {{ button "S" {{ {change} status = "Sent" }} }}"#);
        tasks(round, &format!("{pay} {button}"))
    };
    // The record of the button is Paid, so it is not one of those that were Sent.
    let others = r#"change Task where status == "Sent" { status = "New" }"#;
    assert_eq!(codes(&button("Paid", others)), Vec::<&str>::new());
    // Here it can be, after two steps.
    let itself = format!(r#"change Task where status == "Paid" {{ status = "Sent" }} {others}"#);
    stopped(&button("Paid", &itself), "E132");
}

/// Also from the review: whether somebody has a place tells how many places there are.
#[test]
fn a_line_does_not_tell_about_a_number_that_is_for_others() {
    let app = |seats: &str, screen: &str| {
        format!(
            r#"app A roles Member, Admin
data Course {{ title: public Text seats: {seats} owner: Person = me seen by owner, Admin changed by Admin keep 90 days }}
data Entry {{ course: public Course places course.seats for each course keep 90 days }}
purpose P {{ reason "Needed for testing" uses Course.seats, Course.owner who Member, Admin }}
screen S for P {{ form Course form Entry list Course where owner == me {{ text title text seats }} }}
screen T {screen} }}"#
        )
    };
    let line = |filter: &str| {
        format!(
            "list Entry {filter} {{ text course.title if placed {{ text \"Yes\" }} text waiting }}"
        )
    };
    let all = line("");
    for seats in ["Int", "Int = 1"] {
        stopped(&app(seats, &format!("for P {{ {all}")), "P015");
        stopped(&app(seats, &format!("who anyone {{ {all}")), "P015");
    }
    stopped(
        &app("Int", "for P { text count(Entry where placed)"),
        "P015",
    );
    let own = app(
        "Int",
        &format!("for P {{ {}", line("where course.owner == me")),
    );
    assert_eq!(codes(&own), Vec::<&str>::new());
    let open =
        app("public Int", &format!("who anyone {{ {all}")).replace("uses Course.seats, ", "uses ");
    assert_eq!(codes(&open), Vec::<&str>::new());
}
