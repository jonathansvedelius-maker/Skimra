//! Purposes that somebody has to open: what is accepted, and how a change to it is told.
use skimra::{api, codegen, compile, contract, format, report};

const APP: &str = r#"app Clinic

roles Nurse, Boss "Manager"

data Visit {
  patient: Text
  note: Text
  done: Bool = false
  keep 365 days
}

purpose Treat {
  reason "Care for those who are here"
  uses Visit.patient
  who Nurse, Boss
}

purpose Look {
  reason "Read an earlier visit when it matters"
  uses Visit.patient, Visit.note
  who Nurse, Boss
  open for 2 hours
}

screen Desk for Treat {
  list Visit where not done {
    text patient
    button "Done" { done = true }
  }
}

screen Earlier for Look {
  form Visit
  list Visit {
    text patient
    text note
  }
}
"#;

fn codes(source: &str) -> Vec<&'static str> {
    let found = compile(source).err().unwrap_or_default();
    found.iter().map(|d| d.code).collect()
}

fn notes(before: &str, after: &str) -> Vec<(&'static str, String)> {
    let [old, new] = [before, after].map(|s| compile(s).unwrap_or_else(|d| panic!("{d:?}\n{s}")));
    let found = report::notes(&old, &new).into_iter();
    found
        .filter(|n| n.text.contains("open") || n.text.contains("öppna"))
        .map(|n| (n.kind, n.text))
        .collect()
}

#[test]
fn the_server_knows_which_screens_are_closed_and_the_contract_says_so() {
    let program = compile(APP).unwrap_or_else(|d| panic!("{d:?}"));
    let js = codegen::program(&program);
    let known =
        "purposes: [{name: \"Look\", reason: \"Read an earlier visit when it matters\", hours: 2}]";
    assert!(js.contains(known), "{js}");
    assert!(js.contains("{opens: \"Look\", name: \"Earlier\""), "{js}");
    assert_eq!(js.matches("opens:").count(), 1);
    let text = contract::render(&program);
    assert!(text.contains("for 2 hours at a time"), "{text}");
    let json = contract::json(&program);
    assert_eq!(json.matches("\"openHours\":2").count(), 1);
    assert_eq!(json.matches("\"openHours\":null").count(), 1);
    assert_eq!(format::format(APP).unwrap(), APP);
}

#[test]
fn an_api_says_that_it_has_to_be_opened_and_others_are_as_before() {
    let app = |open: &str| {
        format!(
            "app A roles Nurse data Visit {{ note: Text keep 9 days }}
            purpose Look {{ reason \"Needed for testing\" uses Visit.note who Nurse {open} }}
            screen New for Look {{ form Visit }}
            api Earlier for Look {{ all: list Visit {{ note }} }}"
        )
    };
    let json = |source: &str| {
        api::schema(&compile(source).unwrap_or_else(|d| panic!("{d:?}\n{source}"))).json()
    };
    let opens = r#""opens":{"purpose":"Look","hours":2}"#;
    assert!(json(&app("open for 2 hours")).contains(opens));
    assert!(!json(&app("")).contains("opens"));
}

#[test]
fn hours_and_apps_that_make_no_sense_are_stopped() {
    let hours = |n: &str| codes(&APP.replace("for 2 hours", n));
    assert_eq!(hours("for 1 hours"), [""; 0]);
    assert_eq!(hours("for 12 hours"), [""; 0]);
    assert_eq!(hours("for 0 hours"), ["E214"]);
    assert_eq!(hours("for 13 hours"), ["E214"]);
    assert_eq!(hours("for 99999999999 hours"), ["E214"]);
    assert_eq!(hours("for 2 days"), ["E010"]);
    let look = |uses: &str| {
        format!("purpose L {{ reason \"Needed for testing\" uses {uses} open for 1 hours }}")
    };
    let anyone = format!(
        "app A roles Staff data V {{ note: Text keep 9 days }} {} screen S for L who anyone {{ form V }} screen T for L {{ list V {{ text note }} }}",
        look("V.note who Staff")
    );
    assert_eq!(codes(&anyone), ["E215"]);
    let nobody = format!(
        "app A data V {{ note: Text keep 9 days }} {} screen S for L {{ form V list V {{ text note }} }}",
        look("V.note")
    );
    assert_eq!(codes(&nobody), ["E215"]);
    let space = format!(
        "app A roles Host space Hall who anyone as Host keep 30 days data Hall {{ venue: Text }} {} screen S for L {{ list Hall {{ text venue }} }}",
        look("Hall.venue who Host")
    );
    assert_eq!(codes(&space), ["E215"]);
}

#[test]
fn a_comparison_says_when_less_has_to_be_opened() {
    let never = APP.replace("\n  open for 2 hours", "");
    let longer = APP.replace("for 2 hours", "for 5 hours");
    let shorter = APP.replace("for 2 hours", "for 1 hours");
    assert!(notes(APP, APP).is_empty());
    let found = notes(APP, &never);
    let said = "What is shown on \"Earlier\": always there, without opening. Before: opened for 2 hours at a time.";
    assert_eq!(found[0], ("MORE", said.to_string()));
    // The field that is nowhere else is named too, for those who see it.
    assert_eq!(found.len(), 2, "{found:?}");
    assert!(found[1].1.contains("for Manager and Nurse"), "{found:?}");
    let found = notes(APP, &longer);
    assert_eq!(found.len(), 2);
    assert!(found.iter().all(|n| n.0 == "MORE"));
    for (before, after) in [(never.as_str(), APP), (APP, shorter.as_str())] {
        let found = notes(before, after);
        assert!(!found.is_empty() && found.iter().all(|n| n.0 == "LESS"));
    }
    let swedish = |s: &str| s.replacen('\n', "\nlanguage \"sv\"\n", 1);
    assert_eq!(
        notes(&swedish(APP), &swedish(&never))[0].1,
        "Det som visas på \"Earlier\": alltid framme, utan att öppnas. Förut: öppnas för 2 timmar i taget."
    );
}

/// The rights are the same as before then: the same role reads the same field.
#[test]
fn a_way_around_what_has_to_be_opened_is_told() {
    let wider = APP.replace("uses Visit.patient\n", "uses Visit.patient, Visit.note\n");
    let second = wider.replace(
        "    text patient\n    button",
        "    text patient note\n    button",
    );
    let second = second.replace("text patient note", "text \"{patient} {note}\"");
    let found = notes(APP, &second);
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0].0, "MORE");
    // The screen itself moved to a purpose that is always open.
    let moved = wider.replace("Earlier for Look", "Earlier for Treat");
    let start = moved.find("purpose Look").unwrap();
    let end = moved.find("screen Desk").unwrap();
    let moved = format!("{}{}", &moved[..start], &moved[end..]);
    assert_eq!(notes(APP, &moved)[0].0, "MORE");
}
