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
data Entry {{ tag: public Text course: public Course ill: Bool late: public Bool places 1 for each course keep 90 days }}
data Ticket {{ entry: public Entry no: public Int keep 90 days }}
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

/// Data with something protected has to say how long it is kept.
fn member(keep: &str, button: &str) -> String {
    format!(
        r#"app A
data Member {{ name: Text {keep} }}
purpose Reach {{ reason "Reach those who are members" uses Member.name }}
screen S for Reach {{ form Member list Member {{ text name {button} }} }}"#
    )
}

const LEFT: &str = r#"button "Left" { remove }"#;
const STAYS: &str = r#"keep until removed "They are a member until they leave""#;

#[test]
fn protected_data_has_to_say_how_long_it_is_kept() {
    let found = compile(&member("", LEFT)).unwrap_err();
    assert_eq!(found.len(), 1);
    assert_eq!((found[0].code, found[0].span.line), ("P050", 2));
    assert!(found[0].message.contains("Member") && found[0].message.contains("name"));
    assert!(found[0].hint.contains("already over"));
    assert_eq!(codes(&member("keep 90 days", "")), [""; 0]);
    assert_eq!(codes(&member(STAYS, LEFT)), [""; 0]);
    // Nothing in it is protected.
    let open =
        "app A\ndata Note { text: public Text }\nscreen S { form Note list Note { text text } }";
    assert_eq!(codes(open), [""; 0]);
    // A space ends by itself, with all that is in it.
    let space = r#"app A
roles Host
space Hall who anyone as Host keep 30 days
data Hall { venue: public Text }
data Guest { name: Text }
purpose P { reason "Know who is coming here" uses Guest.name who Host }
screen S for P { form Guest list Guest { text name } }
screen T who Host { list Hall { text venue } }"#;
    assert_eq!(codes(space), [""; 0]);
    let stays = space.replace("name: Text }", &format!("name: Text {STAYS} }}"));
    assert!(codes(&stays).contains(&"E213"));
    // Other errors come first, since they can change what is protected.
    let wrong = codes(&member("", LEFT).replace("text name", "text nam"));
    assert!(!wrong.is_empty() && !wrong.contains(&"P050"), "{wrong:?}");
}

#[test]
fn until_removed_needs_a_reason_and_a_way_out() {
    let of = |keep: &str| codes(&member(keep, LEFT));
    assert_eq!(of(r#"keep until removed "Members""#), ["E024"]);
    assert_eq!(of(r#"keep until removed "         a""#), ["E024"]);
    assert_eq!(of("keep until removed"), ["E010"]);
    assert_eq!(of(r#"keep until later "They are a member""#), ["E010"]);
    assert_eq!(of(&format!("{STAYS} keep 90 days")), ["E010"]);
    assert_eq!(codes(&member(STAYS, "")), ["E212"]);
    // The button is there, but what points to the record never goes.
    let held = format!(
        "{}\ndata Fee {{ of: public Member sum: public Int }}\nscreen F {{ form Fee list Fee {{ text sum }} }}",
        member(STAYS, LEFT).replace("name: Text", "nick: public Text name: Text")
    );
    let found = compile(&held).unwrap_err();
    let told = found.iter().find(|d| d.code == "E212").unwrap();
    assert!(told.message.contains("Fee"), "{}", told.message);
}

#[test]
fn whoever_approves_reads_why_no_time_is_set() {
    let days = member("keep 90 days", LEFT);
    let stays = member(STAYS, LEFT);
    assert_eq!(
        notes(&days, &stays),
        [(
            "MORE",
            "How long Member is kept: until somebody removes it, because \"They are a member until they leave\". Before: 90 days after it is made.".into()
        )]
    );
    assert_eq!(notes(&stays, &days)[0].0, "CHANGED");
    let other = stays.replace("until they leave", "for as long as they pay");
    assert_eq!(notes(&stays, &other)[0].0, "CHANGED");
    let swedish = |source: &str| source.replace("app A", "app A\nlanguage \"sv\"");
    let told = &notes(&swedish(&days), &swedish(&stays))[0].1;
    let said = "Så länge sparas Member: tills någon tar bort det, eftersom \"They are";
    assert!(told.starts_with(said), "{told}");
    // Also when the data is new.
    let note = "data Note { text: public Text }\nscreen N { form Note list Note { text text } }";
    let told = notes(&format!("app A\n{note}"), &format!("{stays}\n{note}"));
    assert!(
        told.iter()
            .any(|n| n.1.contains("until somebody removes it")),
        "{told:?}"
    );
    let said = contract::render(&compile(&stays).unwrap());
    let line = "    Member until somebody removes it: They are a member until they leave\n";
    assert!(said.contains(line), "{said}");
}

#[test]
fn an_empty_date_is_said_to_keep_the_record() {
    let home = SHOWN.replace("text left", r#"text left button "Home" asks left"#);
    let source = app(&STAY.replace("public Date", "public optional Date"), &home);
    let said = contract::render(&compile(&source).unwrap());
    let line = "    Stay 30 days after left, and for as long as that is empty\n";
    assert!(said.contains(line), "{said}");
    let told = notes(&source, &source.replace("30 days", "60 days"));
    assert!(told[0].1.contains("and for as long as that is empty"));
}

#[test]
fn the_formatter_and_the_names_of_fields_take_the_new_words() {
    let source = r#"app A

data Stay {
  removed: public Bool
  until: public Date
  keep until removed "They stay until they go home"
}

screen S {
  form Stay
  list Stay {
    text until
    if removed { button "Gone" { remove } }
  }
}
"#;
    assert_eq!(codes(source), [""; 0]);
    assert_eq!(format::format(source).unwrap(), source);
}

#[test]
fn a_history_with_names_needs_an_end_too() {
    let source = r#"app A
roles Staff
data Job { title: public Text state: Choice("New", "Done") = "New" steps { "New" to "Done" } }
screen S who Staff { form Job list Job { text title if state == "New" { button "Done" { state = "Done" } } } }"#;
    let found = compile(source).unwrap_err();
    assert_eq!(found[0].code, "P050");
    assert!(
        found[0].message.contains("state.person"),
        "{}",
        found[0].message
    );
    assert_eq!(
        codes(&source.replace("\"Done\" } }\nscreen", "\"Done\" } keep 90 days }\nscreen")),
        [""; 0]
    );
    // Without roles nobody has an account, so there is no name in it.
    let nobody = source
        .replace("roles Staff\n", "")
        .replace("who Staff ", "");
    assert_eq!(codes(&nobody), [""; 0]);
}

#[test]
fn a_receipt_alone_is_no_way_out() {
    let source = format!(
        r#"app A
roles Staff
data Entry {{ name: Text receipt may cancel {STAYS} }}
purpose P {{ reason "Know who is coming to it" uses Entry.name who Staff }}
screen Open for P who anyone {{ form Entry }}
screen S for P {{ form Entry list Entry {{ text name }} }}"#
    );
    let found = compile(&source).unwrap_err();
    assert_eq!(found[0].code, "E212");
    assert!(found[0].message.contains("receipt"), "{}", found[0].message);
    assert_eq!(
        codes(&source.replace("{ text name }", &format!("{{ text name {LEFT} }}"))),
        [""; 0]
    );
}

#[test]
fn a_date_left_empty_has_to_be_set_some_time() {
    let data = STAY.replace("public Date", "public optional Date");
    let shown = |more: &str| codes(&app(&data, &SHOWN.replace("text left", more)));
    assert_eq!(shown("text left"), ["E212"]);
    assert_eq!(shown(r#"text left button "Home" asks left"#), [""; 0]);
    assert_eq!(
        shown(r#"text left button "Home" { left = today }"#),
        [""; 0]
    );
    assert_eq!(shown(&format!("text left {LEFT}")), [""; 0]);
}

#[test]
fn a_reason_cannot_look_like_more_lines_and_needs_words() {
    let forged = STAYS.replace("until they leave", "\\n    Visit 1 days after it is made");
    let said = contract::render(&compile(&member(&forged, LEFT)).unwrap());
    assert!(!said.contains("\n    Visit 1 days"), "{said}");
    assert_eq!(
        codes(&member(r#"keep until removed ". . . . . . . .""#, LEFT)),
        ["E024"]
    );
}

#[test]
fn a_wrong_keep_is_told_which_forms_there_are() {
    for (keep, said) in [
        (format!("keep 30 days {STAYS}"), "already says how long"),
        ("keep 30 days keep 60 days".into(), "already says how long"),
        ("keep forever".into(), "does not say how long"),
    ] {
        let found = compile(&member(&keep, LEFT)).unwrap_err();
        assert_eq!(found[0].code, "E010");
        assert!(
            found[0].message.contains(said) && found[0].hint.contains("until removed"),
            "{keep}: {} {}",
            found[0].message,
            found[0].hint
        );
    }
}

#[test]
fn an_earlier_version_without_an_end_can_still_be_compared() {
    let old = skimra::compile_earlier(&member("", LEFT)).unwrap();
    let new = compile(&member("keep 90 days", LEFT)).unwrap();
    let told = report::notes(&old, &new);
    assert_eq!(told.len(), 1);
    assert_eq!(
        told[0].text,
        "How long Member is kept: 90 days after it is made. Before: no limit."
    );
    // Everything else is still asked of it.
    assert!(skimra::compile_earlier(&member("", "text nam")).is_err());
}

#[test]
fn the_time_of_a_space_and_of_new_data_is_told() {
    let space = r#"app A
roles Host
space Hall who anyone as Host keep 30 days
data Hall { venue: public Text }
data Guest { name: Text }
purpose P { reason "Know who is coming here" uses Guest.name who Host }
screen S for P { form Guest list Guest { text name } }
screen T who Host { list Hall { text venue } }"#;
    let longer = notes(space, &space.replace("30 days", "60 days"));
    assert_eq!((longer.len(), longer[0].0), (1, "MORE"));
    assert_eq!(
        notes(&space.replace("30 days", "60 days"), space)[0].0,
        "CHANGED"
    );
    let own = space.replace("name: Text }", "name: Text keep 7 days }");
    let told = notes(&own, space);
    assert_eq!(told[0].0, "MORE");
    assert!(told[0].1.contains("as long as the space"), "{told:?}");
    // An empty date that now can keep the record.
    let dated = |date: &str| {
        app(
            &STAY.replace("public Date", date),
            &SHOWN.replace("text left", &format!("text left {LEFT}")),
        )
    };
    let told = notes(&dated("public Date"), &dated("public optional Date"));
    assert!(
        told.iter()
            .any(|n| n.0 == "MORE" && n.1.starts_with("How long")),
        "{told:?}"
    );
    let note = "data Note { text: public Text }\nscreen N { form Note list Note { text text } }";
    let told = notes(
        &format!("app A\n{note}"),
        &format!("{}\n{note}", member("keep 3650 days", LEFT)),
    );
    assert!(told.iter().any(|n| n.1.contains("3650 days")), "{told:?}");
}

/// A remove that can never be reached is no way out. What is not followed counts as possible.
#[test]
fn a_remove_whose_conditions_can_never_hold_does_not_count() {
    let app = |list: &str| {
        let source = format!(
            r#"app A
data Item {{ name: Text size: public Int left: public Int old: public Bool title: public Text
  kind: public Choice("a", "b", "c") {STAYS} }}
purpose P {{ reason "Know what there is here" uses Item.name }}
screen S for P {{ form Item list Item {{ text name text size text left text old text title text kind }}
  {list} }}"#
        );
        let found = compile(&source).err().unwrap_or_default();
        found
            .iter()
            .map(|d| format!("{} {}", d.code, d.message))
            .collect::<Vec<_>>()
    };
    let gone = r#"button "Go" { remove }"#;
    for list in [
        format!("list Item where size > 5 {{ if size < 6 {{ {gone} }} }}"),
        format!("list Item where size == 1 and 2 == size {{ {gone} }}"),
        format!("list Item where size > 5 {{ if 5 > size or size == 0 {{ {gone} }} }}"),
        format!("list Item where left == 1 {{ if left != 1 {{ {gone} }} }}"),
        format!("list Item where old {{ if not old {{ {gone} }} }}"),
        format!("list Item where old {{ if old {{ text title }} else {{ {gone} }} }}"),
        format!("list Item where kind == \"a\" {{ if kind == \"b\" {{ {gone} }} }}"),
        format!(
            "list Item where kind != \"a\" and kind != \"b\" {{ if kind != \"c\" {{ {gone} }} }}"
        ),
        format!("list Item where false {{ {gone} }}"),
        "list Item where size == 1 { button \"Go\" { if size == 2 { remove } } }".into(),
        "button \"All\" { remove Item where size < 1 and size > 1 }".into(),
    ] {
        let found = app(&list);
        assert!(
            found
                .iter()
                .any(|d| d.starts_with("E212") && d.contains("never all be true")),
            "{list}: {found:?}"
        );
    }
    for list in [
        format!("list Item where size > 5 {{ if size < 7 {{ {gone} }} }}"),
        format!("list Item where size >= 5 {{ if size <= 5 {{ {gone} }} }}"),
        format!("list Item where size == 1 or size == 2 {{ if size != 1 {{ {gone} }} }}"),
        format!("list Item where size > -2 {{ if size < 0 {{ {gone} }} }}"),
        format!("list Item where kind != \"a\" and kind != \"b\" {{ {gone} }}"),
        // Another record, and a text, are not followed.
        format!("list Item as a where size == 1 {{ list Item as b where size == 2 {{ {gone} }} }}"),
        format!("list Item where title == \"x\" {{ if title == \"X\" {{ {gone} }} }}"),
        format!("list Item where size == 1 and left == 2 {{ {gone} }}"),
        // The button has changed it since.
        "list Item where size == 1 { button \"Go\" { size = 2 if size == 2 { remove } } }".into(),
        "list Item where size == 1 { button \"Go\" asks size { if size == 2 { remove } } }".into(),
        "list Item where size == 1 { button \"Go\" { change Item { size = 2 } if size == 2 { remove } } }".into(),
        // Another button changed it, and this one can be reached too.
        format!("list Item where size == 1 {{ button \"Up\" {{ size = 2 }} if size == 2 {{ {gone} }} {gone} }}"),
        "button \"All\" { remove Item where size < 2 and size > 0 }".into(),
    ] {
        let found = app(&list);
        assert!(!found.iter().any(|d| d.starts_with('E')), "{list}: {found:?}");
    }
}

/// When only the owner can remove a record, nobody can once their account is gone.
#[test]
fn what_only_its_owner_can_remove_needs_another_way_out() {
    let app = |keep: &str, more: &str| {
        format!(
            r#"app A roles Member, Board
data Note {{ text: Text owner: Person = me seen by owner, Board changed by owner, Board {keep} }}
purpose P {{ reason "Keep notes for the members" uses Note.text, Note.owner who Member, Board }}
purpose Q {{ reason "Look after all the notes" uses Note.text, Note.owner who Board }}
screen S for P {{ form Note list Note where owner == me {{ text text button "Remove" {{ remove }} }} }}
screen T for Q {{ list Note {{ text text text owner {more} }} }}"#
        )
    };
    let found = compile(&app(STAYS, "")).unwrap_err();
    assert_eq!(found.len(), 1, "{found:?}");
    assert!(
        found[0].code == "E212" && found[0].message.contains("account"),
        "{}",
        found[0].message
    );
    assert_eq!(codes(&app("keep 90 days", "")), [""; 0]);
    assert_eq!(codes(&app(STAYS, LEFT)), [""; 0]);
    // Or somebody else can get it.
    assert_eq!(codes(&app(STAYS, r#"button "Give" asks owner"#)), [""; 0]);
    let mine = app(STAYS, &format!("if owner == me {{ {LEFT} }}"));
    assert_eq!(codes(&mine), ["E212"]);
    let others = app(STAYS, &format!("if owner != me {{ {LEFT} }}"));
    assert!(!codes(&others).contains(&"E212"));
}
