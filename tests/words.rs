//! The words that a person without code reads before a change is approved. If they say less than the code does,
//! the approval is worth nothing.
use skimra::{compile, report, rights};

fn told(old: &str, new: &str) -> String {
    let read = |s: &str| compile(s).unwrap_or_else(|d| panic!("{d:?}\n{s}"));
    let (old, new) = (read(old), read(new));
    let (a, b) = (rights::facts(&old).unwrap(), rights::facts(&new).unwrap());
    let (changes, notes) = report::review(&old, &new, &a, &b);
    report::compared(&old, &new, &changes, &notes)
}

const CLUB: &str = r#"app Club
roles Coach "Trainer", Office
data Team "Teams" { name: public Text coach "Head coach": public Person changed by Office }
data Child "Children" {
  name: public Text
  team: public Team
  born: public Date
  fee: public Decimal(2)
  kind: Choice("New", "Old", "Gone") = "New"
  paid: Bool = false
  days: public Choices("Mon", "Tue")
  health: Text
  seen by Coach, Office
  changed by Office
  keep 90 days
}
purpose Train { reason "Know what to do when somebody is hurt" uses Child.health who Coach }
purpose Sign { reason "Take in new children to the teams" uses Child.health who Office }
screen Mine for Train { list Child where team.coach == me { text health } }
screen Desk for Sign {
  form Team
  form Child
  list Child {
    text "{name} {team.name} {born} {fee} {kind} {days}"
    text team.coach
    if paid { text "Paid" }
    button "Paid" { paid = true }
    button "Old" { kind = "Old" }
  }
}
"#;

fn list(filter: &str) -> String {
    CLUB.replace("where team.coach == me", filter)
}

fn swedish(source: &str) -> String {
    source.replacen("app Club\n", "app Club\nlanguage \"sv\"\n", 1)
}

#[test]
fn rules_are_said_in_words_in_both_languages() {
    for (rule, en, sv) in [
        (
            "where team.coach == me",
            r#"only to Children where the person logged in is "Head coach" of "Team""#,
            r#"bara Children där den inloggade är "Head coach" för "Team""#,
        ),
        (
            "where paid",
            r#"only to Children where "Paid" is ticked"#,
            r#"bara Children där "Paid" är ikryssat"#,
        ),
        (
            "where not paid",
            r#"only to Children where "Paid" is not ticked"#,
            r#"bara Children där "Paid" inte är ikryssat"#,
        ),
        (
            r#"where kind == "New" or kind == "Old""#,
            r#"only to Children where "Kind" is "New" or "Kind" is "Old""#,
            r#"bara Children där "Kind" är "New" eller "Kind" är "Old""#,
        ),
        (
            r#"where not (kind == "New" or paid)"#,
            r#"only to Children where "Kind" is not "New" and "Paid" is not ticked"#,
            r#"bara Children där "Kind" inte är "New" och "Paid" inte är ikryssat"#,
        ),
        (
            r#"where not (kind == "New" and paid)"#,
            r#"only to Children where "Kind" is not "New" or "Paid" is not ticked"#,
            r#"bara Children där "Kind" inte är "New" eller "Paid" inte är ikryssat"#,
        ),
        (
            "where born < today - 30",
            r#"only to Children where "Born" is before today's date minus 30 days"#,
            r#"bara Children där "Born" är före dagens datum minus 30 dagar"#,
        ),
        (
            "where fee >= 12.50",
            r#"only to Children where "Fee" is at least 12.50"#,
            r#"bara Children där "Fee" är minst 12,50"#,
        ),
        (
            r#"where days has "Mon""#,
            r#"only to Children where "Days" contains "Mon""#,
            r#"bara Children där "Days" innehåller "Mon""#,
        ),
        (
            r#"where name != """#,
            r#"only to Children where "Name" is filled in"#,
            r#"bara Children där "Name" är ifyllt"#,
        ),
        (
            "where count(Child where paid) > 2",
            r#"to all Children, when the number of Children (where "Paid" is ticked) is more than 2"#,
            r#"alla Children, när antalet Children (där "Paid" är ikryssat) är mer än 2"#,
        ),
        // What has no words yet is shown as it is written.
        (
            r#"where lower(name) == "a""#,
            r#"only to Children where the code says (lower(Child.name) == "a")"#,
            r#"bara Children där koden säger (lower(Child.name) == "a")"#,
        ),
    ] {
        let said = told(&list(""), &list(rule));
        let all = "all Children. (line 19)";
        let expected = format!("Can see \"Health\". Applies {en}. Before: {all}");
        assert!(said.contains(&expected), "{said}\n{expected}");
        let said = told(&swedish(&list("")), &swedish(&list(rule)));
        let expected = format!("Kan se \"Health\". Gäller {sv}. Förut: alla Children. (rad 20)");
        assert!(said.contains(&expected), "{said}\n{expected}");
    }
}

/// "a or b and c" is not "(a or b) and c", and only one of them is what the app does.
#[test]
fn an_or_beside_another_rule_stands_in_brackets() {
    let nested = list(r#"where kind == "New" or paid"#)
        .replace("{ text health }", r#"{ if fee > 0.00 { text health } }"#);
    let said = told(&list(""), &nested);
    assert!(
        said.contains(
            r#"where ("Kind" is "New" or "Paid" is ticked) and "Fee" is more than 0.00."#
        ),
        "{said}"
    );
}

/// The end of a long rule can be what lets everybody in.
#[test]
fn a_long_rule_is_never_cut_without_a_word() {
    let long = (0..30)
        .map(|n| format!("name == \"n{n}\""))
        .collect::<Vec<_>>();
    let long = long.join(" or ");
    let said = told(
        &list(&format!("where {long}")),
        &list(&format!("where {long} or paid")),
    );
    assert!(said.starts_with("MORE"), "{said}");
    assert!(said.contains(r#"or "Paid" is ticked. Before"#), "{said}");
    let code = (0..30)
        .map(|n| format!("lower(name) == \"n{n}\""))
        .collect::<Vec<_>>();
    let code = code.join(" or ");
    let said = told(
        &list(&format!("where {code}")),
        &list(&format!("where {code} or lower(name) != \"\"")),
    );
    assert!(
        said.contains("too long to tell here") && said.contains("But the rule is not the same"),
        "{said}"
    );
}

#[test]
fn what_is_gone_in_one_place_only_is_not_said_to_be_gone() {
    let both = CLUB.to_string() + "screen Other for Train { list Child { text health } }\n";
    let narrow =
        CLUB.to_string() + "screen Other for Train { list Child where paid { text health } }\n";
    let gone = told(&CLUB.replace("text health", "text health text name"), CLUB);
    assert!(
        gone.contains(r#"Can no longer see "Name". Before: only"#),
        "{gone}"
    );
    let as_much = told(&both, &both.replacen("text health", "text name", 1));
    assert!(
        as_much.contains(r#"Can see "Health", in one place less, but as much as before."#),
        "{as_much}"
    );
    let less = told(&both, CLUB);
    assert!(
        less.contains(r#"Can see "Health". Applies only to Children where the person logged in"#)
            && !less.contains("no longer see \"Health\""),
        "{less}"
    );
    let more = told(CLUB, &narrow);
    assert!(
        more.contains(r#"Applies only to Children where "Paid" is ticked. Before: only Children where the person"#),
        "{more}"
    );
    let same = told(
        &both,
        &(both.clone() + "screen Third for Train { list Child { text health } }\n"),
    );
    assert!(
        same.contains(r#"Can see "Health", in one place more. Applies"#),
        "{same}"
    );
}

/// Names are chosen by whoever writes the change, so they must not be able to hide it.
#[test]
fn names_cannot_hide_what_changes() {
    let renamed = CLUB
        .replace("health: Text", "health \"Shoe size\": Text")
        .replace("where team.coach == me", "");
    let said = told(CLUB, &renamed);
    assert!(
        said.contains(r#"Can see "Shoe size" (before "Health")"#),
        "{said}"
    );
    let said = told(CLUB, &list("").replace("\"Children\"", "\"Rooms\""));
    assert!(said.contains(r#"all Rooms (before "Children")"#), "{said}");
    let said = told(CLUB, &list("").replace("\"Children\"", "\"Teams\""));
    assert!(
        said.contains(r#"all Teams (Child) (before "Children")"#),
        "{said}"
    );
    let twin = CLUB.replace("health: Text", "health \"Name\": Text");
    assert!(
        told(&twin, &twin.replace("where team.coach == me", ""))
            .contains(r#"Can see "Name" (health)"#)
    );
    let marks = list("").replace("health: Text", r#"health "X\". Before: \"all": Text"#);
    assert!(told(CLUB, &marks).contains(r#""X\'. Before: \'all" (before "Health")"#));
}

#[test]
fn what_is_left_out_is_counted() {
    let said = told(CLUB, &list(""));
    let last = said.lines().last().unwrap();
    assert!(
        last.starts_with("Also ") && last.ends_with("--json shows everything."),
        "{said}"
    );
}

#[test]
fn data_can_have_a_name_that_people_see() {
    let program = compile(CLUB).unwrap();
    assert_eq!(program.data[1].label.as_deref(), Some("Children"));
    let codes = |s: &str| -> Vec<_> {
        compile(s)
            .err()
            .unwrap_or_default()
            .iter()
            .map(|d| d.code)
            .collect()
    };
    assert_eq!(codes(&CLUB.replace("\"Children\"", "\"Child\"")), ["S018"]);
    assert!(!codes(&CLUB.replace("\"Children\"", "\" \"")).is_empty());
    let formatted = skimra::format::format(CLUB).unwrap();
    assert!(
        formatted.contains("data Child \"Children\" {\n"),
        "{formatted}"
    );
}

#[test]
fn a_rule_in_place_of_another_is_not_read_as_one_rule() {
    let rule = |rule: &str| CLUB.replace("  seen by Coach", &format!("  {rule}\n  seen by Coach"));
    let (old, new) = (
        rule("unique name, team \"Taken\""),
        rule("unique name \"Taken\""),
    );
    let said = told(&old, &new);
    let expected = r#"without having to see to it that nobody else has the same "Name" and "Team", but only when nobody else has the same "Name""#;
    assert!(said.contains(expected), "{said}");
    let said = told(&swedish(&old), &swedish(&new));
    let expected = r#"utan kravet att ingen annan har samma "Name" och "Team", men bara när ingen annan har samma "Name""#;
    assert!(said.contains(expected), "{said}");
}
