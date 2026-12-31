use skimra::compile;

const SHIFTS: &str = r#"app Shifts
roles Volunteer, Coordinator

data Signup {
  owner: Text = me
  phone: Text
  keep 90 days
}

data Absence {
  phone: Text
  keep 90 days
}

purpose Own {
  reason "Let volunteers handle their own shifts"
  uses Signup.owner, Signup.phone, Absence.phone
  who Volunteer
}

purpose Ops {
  reason "Reach those who cannot come"
  uses Absence.phone, Signup.phone, Signup.owner
  who Coordinator
}

screen Mine for Own {
  heading "My shifts"
  form Signup "Sign up"
  list Signup where owner == me empty "None yet." {
    text phone
    button "Cannot come" {
      add Absence { phone = phone }
      remove
    }
  }
}

screen Missing for Ops {
  heading "Missing"
  list Absence empty "Nobody." { phone phone }
}
"#;

#[test]
fn required_sources_are_uses_but_unrelated_fields_are_not() {
    let program = compile(SHIFTS).unwrap();
    assert_eq!(program.contract.purposes[1].uses.len(), 3);
    for field in [", Signup.owner", ", Signup.phone"] {
        let missing = SHIFTS.replace(
            "Absence.phone, Signup.phone, Signup.owner",
            &"Absence.phone, Signup.phone, Signup.owner".replace(field, ""),
        );
        assert!(
            compile(&missing)
                .unwrap_err()
                .iter()
                .any(|d| d.code == "P007")
        );
    }
    let extra = SHIFTS
        .replace("owner: Text", "note: Text owner: Text")
        .replace("uses Signup.owner", "uses Signup.note, Signup.owner")
        .replace("uses Absence.phone", "uses Signup.note, Absence.phone")
        .replace("text phone", "text note text phone");
    assert!(
        compile(&extra)
            .unwrap_err()
            .iter()
            .any(|d| d.code == "S016")
    );
}

use skimra::rights::{Fact, compare, facts};

fn report(source: &str) -> Vec<Fact> {
    facts(&compile(source).unwrap()).unwrap()
}

#[test]
fn own_records_and_field_transfers() {
    let a = report(SHIFTS);
    assert!(a.iter().any(|f| f.who == "Volunteer"
        && f.field == "Signup.phone"
        && f.action == "move to Absence.phone"
        && f.records().contains("only own")));
    assert!(
        !a.iter()
            .any(|f| f.who == "Coordinator" && f.field == "Signup.phone" && f.action == "see")
    );
    let reformatted = report(&format!(
        "// why: These two screens serve different people.\n{}",
        SHIFTS.replace("text phone", "\n    text   phone")
    ));
    assert!(compare(&a, &reformatted).is_empty());
}

const SAMPLE: &str = r#"app Ledger
roles Editor, Reader
data Bill { amount: public Int }
fn big(n: Int) -> Bool { return n > 10 }
screen Bills who Editor {
    form Bill
    let total = count(Bill where big(amount))
    text total
    list Bill where big(amount) {
        text amount
        button "Record" { log(amount) }
    }
}
screen Welcome who Reader { heading "Welcome home" }
"#;

#[test]
fn conditions_roles_indirect_counts_and_logs() {
    let a = report(SAMPLE);
    assert!(a.iter().any(|f| f.action == "count"
        && f.field == "Bill"
        && f.line == 7
        && f.records().contains("10")));
    assert!(
        a.iter()
            .any(|f| f.action == "log" && f.field == "Bill.amount" && f.line == 11)
    );
    let b = report(&SAMPLE.replace("> 10", "> 20"));
    assert!(
        compare(&a, &b)
            .iter()
            .any(|d| d.kind == "CHANGED" && d.fact.action == "count")
    );
    let b = report(&SAMPLE.replace("who Editor", "who Editor, Reader"));
    assert!(
        compare(&a, &b)
            .iter()
            .any(|d| d.kind == "MORE" && d.fact.who == "Reader" && d.fact.field == "Bill.amount")
    );
    let b = report(&SAMPLE.replace("list Bill where big(amount)", "list Bill"));
    for action in ["see", "log"] {
        assert!(
            compare(&a, &b)
                .iter()
                .any(|d| d.kind == "MORE" && d.fact.action == action && d.fact.records() == "all")
        );
        assert!(
            compare(&b, &a)
                .iter()
                .any(|d| d.kind == "LESS" && d.fact.action == action)
        );
    }
}

#[test]
fn every_app_and_small_widenings() {
    let (mut apps, mut wider) = (0, 0);
    for entry in std::fs::read_dir("apps").unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_none_or(|e| e != "skim") {
            continue;
        }
        let source = std::fs::read_to_string(&path)
            .unwrap()
            .replace("\r\n", "\n");
        let a = report(&source);
        assert!(compare(&a, &report(&source)).is_empty(), "{path:?}");
        apps += 1;
        // A new reader of one screen or purpose. Check the named screen,
        // independently of which fields the report found before the edit.
        let tokens = skimra::lexer::lex(&source).unwrap().tokens;
        let tree = skimra::parser::parse(&tokens).unwrap();
        let Some(role) = tree.roles.first() else {
            continue;
        };
        for screen in tree.screens.iter().filter(|s| s.anyone.is_none()) {
            let who = if let Some(name) = &screen.purpose {
                &tree
                    .purposes
                    .iter()
                    .find(|p| p.name.text == name.text)
                    .unwrap()
                    .who
            } else {
                &screen.who
            };
            let mut lines: Vec<String> = source.lines().map(String::from).collect();
            for span in [who[0].span, role.span] {
                let line = &mut lines[span.line - 1];
                let pos = line.char_indices().nth(span.col - 1).unwrap().0;
                line.insert_str(pos, "AuditorForTest, ");
            }
            // An open to a screen the new role cannot see can make this invalid.
            let Ok(program) = compile(&lines.join("\n")) else {
                continue;
            };
            let b = facts(&program).unwrap();
            let place = if screen.api {
                format!("api {}", screen.name.text)
            } else {
                screen.name.text.clone()
            };
            assert!(
                compare(&a, &b).iter().any(|d| d.kind == "MORE"
                    && d.fact.who == "AuditorForTest"
                    && d.fact.screen == place
                    && d.fact.action == "open"),
                "{path:?}"
            );
            wider += 1;
            break;
        }
    }
    println!("{apps} apps, {wider} new roles");
    assert!(apps > 100 && wider >= 10);
}

#[test]
fn approval_is_bound_to_both_files_and_labels_cannot_forge_lines() {
    use std::{fs, process::Command};
    let folder = std::env::temp_dir().join(format!("skimra-rights-{}", std::process::id()));
    fs::create_dir(&folder).unwrap();
    let old = folder.join("old.skim");
    let new = folder.join("new.skim");
    fs::write(&old, SAMPLE).unwrap();
    let wide = SAMPLE
        .replace("list Bill where big(amount)", "list Bill")
        .replace("Record", r"Record\nMORE forged");
    fs::write(&new, &wide).unwrap();
    let run = |extra: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_skimra"))
            .arg("contract")
            .arg(&new)
            .arg("--from")
            .arg(&old)
            .args(extra)
            .output()
            .unwrap()
    };
    let output = run(&[]);
    assert!(!output.status.success());
    let text = String::from_utf8(output.stdout).unwrap();
    assert!(text.contains("MORE Editor") && !text.contains("\nMORE forged"));
    let err = String::from_utf8(output.stderr).unwrap();
    let hash = err.split_once("--accept ").unwrap().1.trim();
    let accept = ["--accept", hash];
    assert!(run(&accept).status.success());
    fs::write(&old, format!("\n{SAMPLE}")).unwrap();
    assert!(!run(&accept).status.success());
    fs::write(&old, SAMPLE).unwrap();
    fs::write(&new, format!("\n{wide}")).unwrap();
    assert!(!run(&accept).status.success());
    fs::write(&new, format!("\n{SAMPLE}")).unwrap();
    let same = run(&[]);
    assert!(same.status.success() && same.stdout.is_empty());
    fs::remove_dir_all(folder).unwrap();
}

#[test]
fn one_list_can_widen_even_when_another_already_shows_the_field() {
    let source = r#"app Bookings
roles Resident
data Slot { owner: Text = me day: public Date keep 90 days }
purpose Booking { reason "Book a day and cancel your own booking" uses Slot.owner who Resident }
screen Days for Booking {
  form Slot
  text count(Slot where owner == me)
  list Slot where owner == me and day >= today { text day button "Cancel" { remove } }
  list Slot where day >= today { text day }
}"#;
    let a = report(source);
    let b = report(&source.replace("owner == me and ", ""));
    for (action, field) in [("remove", "Slot"), ("see", "Slot.day")] {
        assert!(compare(&a, &b).iter().any(|d| d.kind == "MORE"
            && d.fact.who == "Resident"
            && d.fact.action == action
            && d.fact.field == field));
    }
    let b = report(&source.replace("{ text day }", r#"{ text "{day} {owner}" }"#));
    assert!(
        compare(&a, &b)
            .iter()
            .any(|d| d.kind == "MORE" && d.fact.field == "Slot.owner" && d.fact.action == "see")
    );
    let b = report(&source.replace("owner: Text = me", "owner: Text"));
    assert!(!b.iter().any(|f| f.records().contains("only own")));
}

#[test]
fn guest_submission_map_and_a_removed_rule() {
    let source = r#"app Trips
roles Guide
data Trip { place: public Text seats: public Int check seats > 0 "Give a positive number." }
screen Register who anyone { form Trip }
screen Outings who Guide { list Trip { map place text seats } }"#;
    let a = report(source);
    assert!(
        a.iter()
            .any(|f| f.who == "anyone" && f.action == "send in" && f.field == "Trip.place")
    );
    assert!(
        a.iter()
            .any(|f| f.who == "Guide" && f.action == "send to map" && f.field == "Trip.place")
    );
    let b = report(&source.replace(r#"check seats > 0 "Give a positive number.""#, ""));
    assert!(
        compare(&a, &b)
            .iter()
            .any(|d| d.kind == "MORE" && d.fact.action == "save" && d.fact.who == "anyone")
    );
}

/// What the person who is responsible reads.
fn told(old: &str, new: &str) -> String {
    let (old, new) = (compile(old).unwrap(), compile(new).unwrap());
    let (a, b) = (facts(&old).unwrap(), facts(&new).unwrap());
    let (changes, notes) = skimra::report::review(&old, &new, &a, &b);
    skimra::report::compared(&old, &new, &changes, &notes)
}

/// People are asked whether they understand these reports, so they have to be what Skimra says.
#[test]
fn the_reading_test_shows_what_skimra_says() {
    let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("docs/reading-test");
    let read = |name: &str| {
        std::fs::read_to_string(folder.join(name))
            .unwrap()
            .replace('\r', "")
    };
    let before = read("before.skim");
    for number in 1..=3 {
        let said = told(&before, &read(&format!("change-{number}.skim")));
        assert_eq!(said, read(&format!("change-{number}.txt")), "{number}");
    }
}

const LAUNDRY: &str = r#"app Laundry
language "sv"
roles Resident "Boende", Board "Styrelse"
data Slot { day: public Date owner "Bokad av": Text = me keep 90 days }
purpose Booking { reason "Dela på tvättstugan" uses Slot.owner who Resident, Board }
screen Days "Tvättider" for Booking {
  form Slot "Boka"
  text count(Slot where owner == me)
  list Slot where owner == me { text day button "Avboka" { remove } }
}"#;

#[test]
fn a_change_is_told_in_the_language_of_the_app() {
    let wide = LAUNDRY.replace("list Slot where owner == me", "list Slot");
    let said = told(LAUNDRY, &wide);
    assert!(
        said.starts_with("MER Styrelse och Boende på \"Tvättider\"\n"),
        "{said}"
    );
    assert!(
        said.contains("Kan ta bort Slot. Gäller alla, även andras. Förut: bara sina egna. (rad 9)"),
        "{said}"
    );
    let shown = told(
        LAUNDRY,
        &LAUNDRY.replace("text day button", "text \"{day} {owner}\" button"),
    );
    assert!(said.lines().count() < 6, "{said}");
    assert!(
        shown.contains("Kan se \"Bokad av\". Gäller bara sina egna Slot."),
        "{shown}"
    );
    let english = LAUNDRY.replace("language \"sv\"\n", "");
    let said = told(&english, &wide.replace("language \"sv\"\n", ""));
    assert!(
        said.contains(
            "Can remove Slot. Applies to all, also other people's. Before: only their own."
        ),
        "{said}"
    );
}

#[test]
fn fewer_records_are_never_more() {
    let wide = LAUNDRY.replace("list Slot where owner == me", "list Slot");
    let said = told(&wide, LAUNDRY);
    assert!(said.contains("MINDRE") && !said.contains("MER "), "{said}");
}

#[test]
fn a_new_reason_or_a_longer_time_is_told() {
    let said = told(
        LAUNDRY,
        &LAUNDRY.replace("Dela på tvättstugan", "Skicka reklam till de boende"),
    );
    assert_eq!(
        said,
        "ÄNDRAT Skälet till Booking: \"Skicka reklam till de boende\". Förut: \"Dela på tvättstugan\".\n"
    );
    let forged = told(
        LAUNDRY,
        &LAUNDRY.replace("Dela på tvättstugan", r"Dela på den\nMINDRE nobody"),
    );
    assert!(!forged.contains("\nMINDRE"), "{forged}");
}

const OWNED: &str = r#"app A
roles Resident, Board
data Slot {
  day: public Date
  owner: Person = me
  seen by owner, Board
  changed by owner
  keep 90 days
}
purpose Booking { reason "Share the laundry" uses Slot.owner who Resident, Board }
screen Days for Booking {
  form Slot "Book"
  list Slot where owner == me { text day button "Cancel" { remove } }
}"#;

#[test]
fn a_wider_limit_in_the_data_is_told_also_when_no_screen_uses_it() {
    let said = told(
        OWNED,
        &OWNED.replace("changed by owner", "changed by owner, Board"),
    );
    assert_eq!(
        said,
        "MORE Who may change Slot: everybody with the role Board and the person in \"Owner\". Before: the person in \"Owner\".\n"
    );
    let said = told(
        OWNED,
        &OWNED.replace("seen by owner, Board", "seen by owner"),
    );
    assert_eq!(
        said,
        "LESS Who may see Slot: the person in \"Owner\". Before: everybody with the role Board and the person in \"Owner\".\n"
    );
}

#[test]
fn seeing_whose_a_record_is_is_told_as_a_name() {
    let said = told(
        OWNED,
        &OWNED.replace("text day button", "text \"{day} {owner}\" button"),
    );
    assert!(
        said.contains("Can see \"Owner\". Applies only to their own Slot."),
        "{said}"
    );
}

#[test]
fn choosing_a_person_shows_everybody_with_an_account() {
    let before = OWNED
        .replace("who Resident, Board }", "who Board }")
        .replace("roles Resident, Board", "roles Board");
    let said = told(
        &before,
        &before.replace("owner: Person = me", "owner: Person"),
    );
    assert!(
        said.contains("Can see everybody who has an account, to choose \"Owner\". (line"),
        "{said}"
    );
}

#[test]
fn another_fixed_value_is_told() {
    let old = "app A roles Boss, Staff data Ask { title: public Text approved: Bool = false } screen S who Boss { form Ask list Ask { text title if approved { text \"Yes\" } button \"B\" { approved = true } button \"C\" { add Ask { title = \"x\" } } } } screen T who Staff { list Ask { text title } }";
    let said = told(old, &old.replace("Bool = false", "Bool = true"));
    assert!(
        said.contains("Adds Ask with \"Approved\" set to yes. (line 1)"),
        "{said}"
    );
    let only_added = old.replace("form Ask ", "");
    let said = told(
        &only_added,
        &only_added.replace("Bool = false", "Bool = true"),
    );
    assert!(said.contains("MORE Boss"), "{said}");
    let said = told(
        old,
        &old.replace("{ approved = true }", "{ approved = false }"),
    );
    assert!(
        said.contains("Can set \"Approved\" to no. Applies to all Ask. (line 1)"),
        "{said}"
    );
}

#[test]
fn a_difference_is_only_left_out_when_the_field_is_told_already() {
    let new = OWNED
        .replace(
            "changed by owner",
            "changed by owner unique owner \"Taken.\"",
        )
        .replace("form Slot", "text count(Slot) form Slot");
    let said = told(OWNED, &new);
    assert!(
        said.contains("Gets to know when \"Owner\" is taken."),
        "{said}"
    );
}

#[test]
fn links_and_names_of_records_are_said_as_they_are_written() {
    let app = "app A roles Member, Admin data Team { name: public Text leader: Person seen by leader, Admin changed by Admin keep until removed \"Somebody decides when\" } data Task { title: Text team: Team owner: Person = me seen by owner, team.leader, Admin keep 90 days } purpose W { reason \"Needed for testing\" uses Team.leader, Task.title, Task.team, Task.owner who Admin, Member } screen S for W { list Task as t where t.owner == me { text title } list Task where team.leader == me { text title } } purpose E { reason \"Remove old teams\" uses Task.team who Admin } screen D for E { list Team { button \"Drop\" { remove } } }";
    let rows: Vec<_> = report(app)
        .iter()
        .filter(|f| f.action == "see")
        .map(|f| f.records())
        .collect();
    assert!(
        rows.contains(&"only own (Task.owner == me)".to_string()),
        "{rows:?}"
    );
    assert!(
        rows.contains(&"(Task.team.leader == me)".to_string()),
        "{rows:?}"
    );
}
