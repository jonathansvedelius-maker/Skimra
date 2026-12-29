//! `keep`: how long records are stored, what is stopped about it, and how a change to it is told.
use skimra::rights::{compare, facts};
use skimra::{codegen, compile, contract, format, report};

fn codes(source: &str) -> Vec<&'static str> {
    let found = compile(source).err().unwrap_or_default();
    found.iter().map(|d| d.code).collect()
}

fn app(data: &str, screens: &str) -> String {
    format!("app A\n{data}\n{screens}")
}

const STAY: &str = "data Stay { guest: public Text left: public Date keep 30 days after left }";
const SHOWN: &str = "screen S { form Stay list Stay { text guest text left } }";

#[test]
fn a_record_is_kept_for_so_long_after_it_is_made_or_after_a_date() {
    for (data, js) in [
        (STAY.to_string(), "keep: {days: 30, after: \"left\"}"),
        (
            STAY.replace(" after left", ""),
            "keep: {days: 30, after: null}",
        ),
        (
            "data Stay { keep 90 days guest: public Text left: public Date }".into(),
            "keep: {days: 90, after: null}",
        ),
    ] {
        let program = compile(&app(&data, SHOWN)).unwrap_or_else(|d| panic!("{d:?}"));
        assert!(codegen::program(&program).contains(js), "{data}");
    }
    // A field can still be called keep.
    let keep = "data Stay { keep: public Text }";
    assert!(compile(&app(keep, "screen S { form Stay list Stay { text keep } }")).is_ok());
}

#[test]
fn a_keep_that_makes_no_sense_or_can_never_happen_is_stopped() {
    let changed = |from: &str, to: &str| codes(&app(&STAY.replace(from, to), SHOWN));
    assert_eq!(changed("30 days", "0 days"), ["E210"]);
    assert_eq!(changed("30 days", "3651 days"), ["E210"]);
    assert_eq!(changed("after left", "after gone"), ["E053"]);
    assert_eq!(changed("after left", "after guest"), ["E211"]);
    // Nothing sets the date.
    let never = STAY.replace("public Date", "optional Date = none");
    let shown = "screen S { form Stay list Stay { text guest text left } }";
    assert_eq!(codes(&app(&never, shown)), ["E212"]);
    let set = "screen S { form Stay list Stay { text guest text left button \"Gone\" { left = today } } }";
    assert_eq!(codes(&app(&never, set)), [""; 0]);
    // Emptying it is not setting it.
    assert_eq!(
        codes(&app(&never, &set.replace("left = today", "left = none"))),
        ["E212"]
    );
    let space = "app A\nroles Host\nspace Hall who anyone as Host keep 30 days\ndata Hall { venue: public Text keep 3 days }\nscreen S who Host { list Hall { text venue } }";
    assert_eq!(codes(space), ["E213"]);
}

#[test]
fn what_others_link_to_can_only_go_if_they_can() {
    let data = "data Room { title: public Text keep 30 days }\ndata Visit { room: public Room who: public Text }";
    let screens = "screen S { form Room form Visit list Room { text title } list Visit { text who text room.title BUTTON } }";
    let with = |button: &str| codes(&app(data, &screens.replace("BUTTON", button)));
    assert_eq!(with(""), ["E212"]);
    assert_eq!(with("button \"Over\" { remove }"), [""; 0]);
    assert_eq!(with("button \"Move\" asks room"), [""; 0]);
    let both = data.replace("who: public Text", "who: public Text keep 60 days");
    assert_eq!(codes(&app(&both, &screens.replace("BUTTON", ""))), [""; 0]);
}

/// The date that decides when a record goes is protected, so its going tells about it.
fn guests(uses: &str, extra: &str, date: &str) -> String {
    format!(
        "app A\nroles Staff\ndata Stay {{ guest: Text left: {date} keep 30 days after left {extra} }}
purpose Desk {{ reason \"Know who stayed here\" uses Stay.guest, Stay.left who Staff }}
purpose Count {{ reason \"Count the visits here\" uses {uses} who Staff }}
screen Start for Desk {{ form Stay list Stay {{ text guest text left }} }}
screen Other for Count {{ list Stay {{ text guest }} }}"
    )
}

#[test]
fn a_protected_date_is_told_by_the_record_being_gone() {
    assert_eq!(codes(&guests("Stay.guest", "", "Date")), ["P007"]);
    assert_eq!(codes(&guests("Stay.guest, Stay.left", "", "Date")), [""; 0]);
    // Open, so nobody is told anything.
    let open =
        guests("Stay.guest", "", "public Date").replace("Stay.guest, Stay.left", "Stay.guest");
    assert_eq!(codes(&open), [""; 0]);
    let held = "app A\nroles Staff\ndata Stay { guest: Text left: Date keep 30 days after left receipt may see }
purpose Desk { reason \"Know who stayed here\" uses Stay.guest, Stay.left who Staff }
screen Join for Desk who anyone { form Stay }
screen Start for Desk { list Stay { text guest text left } }";
    assert_eq!(codes(held), ["P032"]);
    assert_eq!(
        codes(
            &held
                .replace("left: Date", "left: public Date")
                .replace(", Stay.left", "")
        ),
        [""; 0]
    );
}

#[test]
fn a_protected_link_to_a_record_that_waits_is_told_too() {
    let source = "app A\nroles Staff\ndata Room { title: public Text keep 30 days }\ndata Visit { room: Room who: public Text keep 30 days }
purpose Desk { reason \"Know who visits here\" uses Visit.room who Staff }
screen Start for Desk { form Room form Visit list Visit { text who text room.title } }
screen Rooms who Staff { list Room { text title } }";
    assert_eq!(codes(source), ["P007"]);
    assert_eq!(
        codes(
            &source
                .replace("room: Room", "room: public Room")
                .replace("uses Visit.room", "uses")
                .replace(
                    "purpose Desk { reason \"Know who visits here\" uses who Staff }\n",
                    ""
                )
                .replace("Start for Desk", "Start who Staff")
        ),
        [""; 0]
    );
}

fn notes(before: &str, after: &str) -> Vec<(&'static str, String)> {
    let old = compile(before).unwrap_or_else(|d| panic!("{d:?}"));
    let new = compile(after).unwrap_or_else(|d| panic!("{d:?}"));
    report::notes(&old, &new)
        .into_iter()
        .map(|n| (n.kind, n.text))
        .collect()
}

#[test]
fn a_longer_time_is_more_and_is_said_in_both_languages() {
    let of = |keep: &str| app(&STAY.replace("keep 30 days after left", keep), SHOWN);
    let thirty = of("keep 30 days after left");
    let told = |to: &str| notes(&thirty, &of(to));
    assert_eq!(
        told("keep 60 days after left"),
        [(
            "MORE",
            "How long Stay is kept: 60 days after \"Left\". Before: 30 days after \"Left\".".into()
        )]
    );
    assert_eq!(
        told(""),
        [(
            "MORE",
            "How long Stay is kept: no limit. Before: 30 days after \"Left\".".into()
        )]
    );
    assert_eq!(told("keep 7 days after left")[0].0, "CHANGED");
    assert_eq!(told("keep 60 days")[0].0, "CHANGED");
    assert_eq!(notes(&of(""), &thirty)[0].0, "CHANGED");
    let swedish = |source: &str| source.replace("app A", "app A\nlanguage \"sv\"");
    assert_eq!(
        notes(&swedish(&thirty), &swedish(&of("keep 60 days after left")))[0].1,
        "Så länge sparas Stay: 60 dagar efter \"Left\". Förut: 30 dagar efter \"Left\"."
    );
    // Nothing about who can do what changes.
    let old = compile(&thirty).unwrap();
    let new = compile(&of("keep 60 days after left")).unwrap();
    assert!(compare(&facts(&old).unwrap(), &facts(&new).unwrap()).is_empty());
}

#[test]
fn what_is_taken_away_is_said_to_be_deleted() {
    let before =
        "app A\ndata Stay { guest: public Text nick: public Text }\ndata Old { text: public Text }
screen S { form Stay list Stay { text guest text nick } form Old list Old { text text } }";
    let after =
        "app A\ndata Stay { guest: public Text }\nscreen S { form Stay list Stay { text guest } }";
    assert_eq!(
        notes(before, after),
        [
            ("CHANGED", "Deleted from the database when skimra run starts this version: \"Nick\" in Stay.".into()),
            ("CHANGED", "Deleted from the database when skimra run starts this version: everything stored as Old.".into()),
        ]
    );
    let swedish = |source: &str| source.replace("app A", "app A\nlanguage \"sv\"");
    assert!(
        notes(&swedish(before), &swedish(after))[0]
            .1
            .starts_with("Raderas ur databasen")
    );
    // SQLite sees no difference, so nothing goes.
    assert!(notes(after, &after.replace("guest", "Guest")).is_empty());
}

#[test]
fn the_contract_says_how_long_and_the_formatter_keeps_it() {
    let source = app(
        &format!(
            "{STAY}\ndata Note {{ text: public Text keep 7 days }}\ndata Plain {{ text: public Text }}"
        ),
        "screen S { form Stay list Stay { text guest text left } form Note list Note { text text } form Plain list Plain { text text } }",
    );
    let said = contract::render(&compile(&source).unwrap());
    for line in [
        "    Stay 30 days after left\n",
        "    Note 7 days after it is made\n",
        "    Plain nothing says how long\n",
    ] {
        assert!(said.contains(line), "{said}");
    }
    let tidy = format::format("app A\ndata Stay {\n  left: public Date\n  keep 30 days after left\n}\nscreen S {\n  form Stay\n  list Stay {\n    text left\n  }\n}\n").unwrap();
    assert!(
        tidy.contains("  left: public Date\n  keep 30 days after left\n}"),
        "{tidy}"
    );
}

/// Staff see the date on the list, but whoever has the receipt never does.
#[test]
fn a_date_that_only_some_see_is_not_told_to_whoever_has_a_receipt() {
    let source = "app A\nroles Staff\ndata Stay { guest: public Text left: Date = today keep 30 days after left seen by Staff changed by Staff receipt may see }
screen Join who anyone { form Stay }
screen Start who Staff { list Stay { text guest text left button \"Gone\" { left = today } } }";
    assert_eq!(codes(source), ["P032"]);
    let counted = source.replace("30 days after left", "30 days");
    assert_eq!(codes(&counted), [""; 0]);
}

#[test]
fn a_line_that_moves_up_does_not_tell_about_somebody_elses_record() {
    let source = "app A\nroles Staff\ndata Stay { guest: public Text left: Date by: Person = me keep 30 days after left places 2 seen by by changed by by }
purpose Desk { reason \"Know who stayed here\" uses Stay.left, Stay.by who Staff }
screen Start for Desk { form Stay list Stay where by == me { text guest text left text \"{placed}\" } }";
    assert_eq!(codes(source), ["P007"]);
    assert_eq!(
        codes(&source.replace("30 days after left", "30 days")),
        [""; 0]
    );
}

/// Somebody who moves up in a waiting line shows that another was removed, also through a link.
#[test]
fn a_place_that_becomes_free_does_not_tell_why() {
    let app = |filter: &str| {
        format!(
            r#"app Camp
roles Staff, Reader
data Course {{ title: public Text shown "Course {{title}}" }}
data Entry {{ tag: public Text course: public Course ill: Bool late: public Bool places 1 for each course }}
data Ticket {{ entry: public Entry no: public Int }}
purpose Care {{ reason "Remove those who are ill" uses Entry.ill who Staff }}
screen Work for Care {{
  form Course form Entry form Ticket
  list Course as c {{ text title button "Clear" {{ remove Entry where course == c and {filter} }} }}
  list Entry {{ if ill {{ text "ill" }} }}
}}
screen See who Reader {{ list Ticket {{ text no if entry.placed {{ text "in" }} }} }}"#
        )
    };
    let found = codes(&app("ill"));
    assert!(
        !found.is_empty() && found.iter().all(|c| *c == "P007"),
        "{found:?}"
    );
    assert_eq!(codes(&app("late")), Vec::<&str>::new());
}

/// `seen by` keeps the date from those who only see what is public, but they notice when the record goes.
#[test]
fn a_date_that_is_kept_from_some_is_not_told_by_the_record_being_gone() {
    let app = |keep: &str, seen: &str, send: &str| {
        format!(
            "app A\nroles Staff, Boss\ndata D {{ d1: public Text d2: Date = today seen by {seen} changed by {seen} {keep} }}
screen Work who Boss {{ form D list D {{ text d1 text d2 button \"Later\" {{ d2 = 2030-05-05 }} }} }}
screen Send {send} {{ list D {{ text d1 }} }}"
        )
    };
    let keep = "keep 1 days after d2";
    assert_eq!(codes(&app(keep, "Staff, Boss", "who anyone")), ["P018"]);
    assert_eq!(codes(&app(keep, "Boss", "who Staff")), ["P018"]);
    assert_eq!(codes(&app(keep, "Staff, Boss", "who Staff")), [""; 0]);
    assert_eq!(codes(&app("keep 1 days", "Boss", "who Staff")), [""; 0]);
}

/// A record waits for those that link to it, so that it stays tells that there is one.
#[test]
fn a_link_that_is_kept_from_some_is_not_told_by_the_record_that_waits() {
    let source = r#"app A
roles Member, Board
data Club { about: Text owner: Person = me seen by owner, Board changed by owner, Board keep 30 days }
data Note { club: Club where owner == me body: Text seen by club.owner, Board changed by club.owner, Board keep 30 days }
purpose P { reason "Keep notes about clubs" uses Club.about, Club.owner, Note.club, Note.body who Member, Board }
screen S for P {
  form Club
  list Club where owner == me { text about }
  form Note
  list Note where club.owner == me { text body }
}"#;
    assert_eq!(codes(source), [""; 0]);
    let only_board = source.replace("seen by club.owner, Board", "seen by Board");
    assert!(codes(&only_board).contains(&"P018"));
    // Everybody sees that the club is there, also when the notes are not for them.
    let open = source
        .replace("about: Text", "about: public Text")
        .replace("Club.about, ", "");
    assert_eq!(codes(&open), ["P018"]);
    let link = open
        .replace("club: Club where owner == me", "club: public Club")
        .replace("Note.club, ", "");
    assert_eq!(codes(&link), [""; 0]);
}

/// From the review: a record that is held by something that never goes holds on to others in its turn.
#[test]
fn what_waits_for_ever_holds_on_to_what_it_points_to() {
    let app = |keep: &str, button: &str| {
        format!(
            "app A\ndata Top {{ title: public Text keep 1 days }}\ndata Mid {{ top: public Top name: public Text }}\ndata Low {{ mid: public Mid text: public Text {keep} }}
screen S {{ form Top form Mid form Low list Top {{ text title }} list Mid {{ text name text top.title button \"Remove\" {{ remove }} }} list Low {{ text text text mid.name {button} }} }}"
        )
    };
    let waits = |keep: &str, button: &str| codes(&app(keep, button)).contains(&"E212");
    assert!(waits("", ""));
    assert!(!waits("keep 1 days", ""));
    assert!(!waits("", "button \"Gone\" { remove }"));
    assert!(!waits("", "button \"Move\" asks mid"));
}

/// The message names what has to be changed, which can be at the end of several links.
#[test]
fn what_is_never_removed_is_named() {
    let source = r#"app A
data Room { name: public Text keep 90 days }
data Booking { title: public Text room: public Room }
data Fault { note: public Text booking: optional Booking = none }
screen S {
  form Room
  list Room { text name }
  form Booking
  list Booking { text title text room.name button "Cancel" { remove }
    button "Report" { add Fault { note = "Broken" booking = it } } }
  list Fault { text note text booking.title }
}"#;
    let found = compile(source).unwrap_err();
    let told = found.iter().find(|d| d.code == "E212").unwrap();
    assert!(
        told.message.contains("waits for a Fault"),
        "{}",
        told.message
    );
    assert!(
        told.hint.contains("Give Fault its own keep"),
        "{}",
        told.hint
    );
    let kept = source.replace("= none }", "= none keep 90 days }");
    assert!(!codes(&kept).contains(&"E212"));
}
