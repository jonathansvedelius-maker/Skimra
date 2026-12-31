//! Records that belong to people: what a screen may do with somebody else's, and what is stopped.
use skimra::{codegen, compile};

fn codes(source: &str) -> Vec<&'static str> {
    let found = compile(source).err().unwrap_or_default();
    // Unused fields and roles do not matter in these small programs.
    let found = found
        .iter()
        .filter(|d| !["S010", "S011", "S016", "S019"].contains(&d.code));
    found.map(|d| d.code).collect()
}

/// `inside` is on a screen that both residents and the board see.
fn app(more: &str, inside: &str) -> String {
    format!(
        r#"app A roles Resident, Board
data Fault as fault {{
  title: Text place: public Text state: Choice("New", "Done") = "New" secret: personal Int = 0
  owner: Person = me handler: optional Person = none
  seen by owner, Board changed by owner, Board
}}
data Note {{ fault: Fault text: Text seen by fault.owner, Board changed by Board }}
data Notice {{ text: Text open: public Text seen by Resident, Board changed by Board }}
{more}
purpose W {{ reason "Needed for testing" uses Fault.title, Fault.secret, Fault.owner, Fault.handler, Note.fault, Note.text, Notice.text who Resident, Board }}
screen S for W {{ form Fault {inside} }}"#
    )
}

fn accepted(more: &str, inside: &str) {
    assert_eq!(
        codes(&app(more, inside)),
        Vec::<&str>::new(),
        "{more} / {inside}"
    );
}

fn stopped(more: &str, inside: &str, code: &str) {
    let found = codes(&app(more, inside));
    assert!(
        found.contains(&code),
        "expected {code}, got {found:?}: {more} / {inside}"
    );
}

#[test]
fn what_is_your_own_or_public_is_shown() {
    for inside in [
        "list Fault { text place }",
        "text count(Fault)",
        r#"text count(Fault where place == "x")"#,
        "list Fault where owner == me { text title text state text owner }",
        "list Fault where me == it.owner and secret > 1 by title { text title }",
        r#"list Fault where title == "x" and owner == me { text title }"#,
        r#"text count(Fault where owner == me and title == "x")"#,
        "text sum(Fault.secret where owner == me)",
        "list Fault { text place if owner == me { text title } }",
        "list Fault { if owner != me { text place } }",
        "list Fault as f where owner == me { list Note where fault == f { text text } }",
        "list Note where fault.owner == me { text fault.title text text }",
        "list Fault as f { if f.owner == me { let t = f.title text t text count(Note where fault == f) } }",
        "list Fault where owner == me or owner == me and secret > 1 { text title }",
        "list Fault where owner == me { button \"B\" { remove } }",
        "list Fault where owner == me { button \"B\" asks title { secret = secret + 1 } }",
        "button \"B\" { remove Fault where owner == me }",
        "button \"B\" { change Fault where owner == me { secret = secret + 1 } }",
        "list Fault { text place button \"B\" who Board { log(mask(title)) secret = 1 } }",
        "list Fault as f where owner == me { button \"B\" { add Note { fault = f text = title } } }",
    ] {
        accepted("", inside);
    }
    accepted(
        "fn f(x: Fault) -> personal Text { return x.title }",
        "list Fault where owner == me { text f(it) }",
    );
    accepted(
        "fn f(x: Fault) -> personal Text { if x.owner == me { return x.title } return \"\" }",
        "list Fault { text f(it) }",
    );
}

#[test]
fn somebody_elses_record_is_not_shown() {
    for inside in [
        "list Fault { text title }",
        "list Fault { text it.title }",
        "list Fault { text owner }",
        // Not protected in itself, but it is still about somebody else's record.
        "list Fault { text state }",
        "list Fault { text mask(title) }",
        "list Fault { phone title }",
        "list Fault by title { text place }",
        r#"list Fault where title == "x" { text place }"#,
        r#"list Fault where owner == me or title == "x" { text place }"#,
        "list Fault where owner != me { text title }",
        "list Fault where not (owner == me) { text title }",
        "list Fault where handler == me { text place }",
        r#"text count(Fault where title == "x")"#,
        "text sum(Fault.secret)",
        "text sum(Fault.secret where not (owner == me))",
        "list Fault { if owner == me { text title } else { text title } }",
        "list Fault { if owner == me { text title } text title }",
        "list Fault { let t = title if owner == me { text t } }",
        "list Fault as f where owner == me { list Fault as g { text g.title } }",
        "list Fault as f where owner == me { text count(Fault where title == f.title) }",
        // The condition is about another record.
        "list Fault as f { if count(Fault where owner == me) > 0 { text title } }",
        "list Fault { button \"B\" asks title }",
    ] {
        stopped("", inside, "P015");
    }
    // Nothing in a note is public, so not even that it is there.
    for inside in [
        "text count(Note)",
        "list Note { text \"x\" }",
        "list Fault as f { text count(Note where fault == f) }",
        "list Fault { text place list Note where fault.owner != me { text \"x\" } }",
    ] {
        stopped("", inside, "P016");
    }
}

#[test]
fn a_function_or_a_name_does_not_get_around_it() {
    let title = "fn f(x: Fault) -> personal Text { return x.title }";
    stopped(title, "list Fault { text f(it) }", "P015");
    stopped(title, "list Fault { let r = it text f(r) }", "P015");
    stopped(
        "fn g(x: Fault) -> personal Text { return f(x) } fn f(x: Fault) -> personal Text { return x.title }",
        "list Fault { text g(it) }",
        "P015",
    );
    stopped(
        "fn f(a: Fault, b: Fault) -> personal Text { return b.title + \"!\" }",
        "list Fault as mine where owner == me { list Fault as other { text f(mine, other) } }",
        "P015",
    );
    accepted(
        "fn f(a: Fault, b: Fault) -> personal Text { return a.title + b.place }",
        "list Fault as mine where owner == me { list Fault as other { text f(mine, other) } }",
    );
}

#[test]
fn somebody_elses_record_is_not_changed() {
    for inside in [
        "list Fault { button \"B\" { remove } }",
        "list Fault { text place button \"B\" { secret = 1 } }",
        "list Fault where handler == me { button \"B\" { secret = 1 } }",
        "button \"B\" { remove Fault }",
        "button \"B\" { remove Fault where place == \"x\" }",
        "button \"B\" { change Fault { secret = 1 } }",
        "list Fault as f where owner == me { button \"B\" { change Fault as g { secret = 1 } } }",
        // The board may change it, and the owner may only see it.
        "list Note where fault.owner == me { button \"B\" { remove } }",
        "list Note where fault.owner == me { button \"B\" asks text }",
    ] {
        stopped("", inside, "P017");
    }
    accepted(
        "",
        "list Note where fault.owner == me { text text button \"B\" who Board { remove } }",
    );
}

#[test]
fn a_link_that_was_changed_leads_to_an_unknown_record() {
    let data = "data Box { to: Fault where owner == me note: Text owner: Person = me seen by owner, Board changed by owner, Board }";
    let source = |inside: &str| {
        app(
            data,
            &format!("form Box list Box as b where owner == me and to.owner == me {{ {inside} }}"),
        )
        .replace("uses Fault", "uses Box.to, Box.note, Box.owner, Fault")
    };
    let button = |body: &str| {
        let list =
            format!("text note text to.title list Fault as f {{ button \"B\" {{ {body} }} }}");
        codes(&source(&list))
    };
    assert_eq!(
        button("change Box where it == b { note = to.title to = f }"),
        ["P015"]
    );
    assert_eq!(codes(&source("text to.title")), Vec::<&str>::new());
    assert_eq!(
        codes(&source("button \"B\" { note = to.title }")),
        Vec::<&str>::new()
    );
    assert!(codes(&source("button \"B\" asks to { note = to.title }")).contains(&"P015"));
}

#[test]
fn a_value_does_not_move_to_where_more_people_see_it() {
    for (inside, code) in [
        (
            "list Fault where owner == me { button \"B\" { add Notice { text = title open = \"x\" } } }",
            "P018",
        ),
        (
            "list Fault where owner == me { button \"B\" { if secret > 1 { add Notice { text = \"a\" open = \"x\" } } } }",
            "P018",
        ),
        (
            "list Fault where owner == me { let t = title button \"B\" { add Notice { text = t open = \"x\" } } }",
            "P018",
        ),
        (
            "list Fault where owner == me and state == \"New\" { button \"B\" { place = \"x\" } }",
            "P018",
        ),
        // From one person's record to another's.
        (
            "list Fault as f { list Fault as g { button \"B\" who Board { add Note { fault = g text = f.title } } } }",
            "P018",
        ),
    ] {
        stopped("", inside, code);
    }
    accepted(
        "",
        "list Fault as f { list Fault as g { text place button \"B\" who Board { add Note { fault = g text = g.title } } } }",
    );
}

#[test]
fn a_choice_shows_only_what_the_person_may_see() {
    let with = |fields: &str| {
        format!(
            "data Reply {{ {fields} owner: Person = me seen by owner, Board changed by Board }}"
        )
    };
    let source = |fields: &str| {
        app(&with(fields), "form Reply").replace("uses Fault", "uses Reply.about, Fault")
    };
    assert!(codes(&source("about: Fault")).contains(&"P015"));
    assert!(codes(&source("about: Fault where place == \"x\"")).contains(&"P015"));
    assert_eq!(
        codes(&source("about: Fault where owner == me")),
        Vec::<&str>::new()
    );
    let shown = |fields: &str, shown: &str| {
        source(fields).replace(
            "  owner: Person = me handler",
            &format!("  shown \"{shown}\" owner: Person = me handler"),
        )
    };
    assert_eq!(
        codes(&shown("about: Fault", "{place}!")),
        Vec::<&str>::new()
    );
    assert!(codes(&shown("about: Fault", "{place} {state}")).contains(&"P015"));
    assert_eq!(
        codes(&shown("about: Fault where owner == me", "{place} {state}")),
        Vec::<&str>::new()
    );
    // Everybody with an account can be chosen, so only those who see every record may do it.
    assert!(
        codes(
            &source("about: Fault where owner == me who: Person")
                .replace("uses Reply.about", "uses Reply.who, Reply.about")
        )
        .contains(&"P019")
    );
    stopped(
        "",
        "list Fault where owner == me { button \"B\" asks handler }",
        "P019",
    );
    accepted(
        "",
        "list Fault { text place button \"B\" who Board asks handler }"
            .replace("who Board asks handler", "asks handler who Board")
            .as_str(),
    );
}

#[test]
fn rules_look_at_every_record_and_say_so() {
    let source = include_str!("../apps/house.skim");
    let program = compile(source).unwrap_or_else(|found| panic!("{:?}", found[0].message));
    let line = |text: &str| 1 + source.lines().position(|l| l.contains(text)).unwrap();
    let quota = line("two laundry times a week");
    let told = &program.contract.telling;
    assert!(
        told.iter()
            .any(|(at, what)| *at == quota && what.contains("Laundry.owner")),
        "{told:?}"
    );
    // This rule only reads the record itself.
    let own = line("Choose today or a later day");
    assert!(told.iter().all(|(at, _)| *at != own), "{told:?}");
}

#[test]
fn the_data_says_whose_it_is() {
    let source = |data: &str| {
        format!(
            "app A roles X, Y {data} data T {{ name: public Text }} purpose W {{ reason \"Needed for testing\" uses P.a who X, Y }} screen S for W {{ form P }}"
        )
    };
    for (data, code) in [
        ("data P { a: Text owner: Person = me }", "E091"),
        ("data P { a: Text seen by X, Y } data Q { b: Text }", "E091"),
        (
            "data P { a: Text owner: Person = me seen by nobody }",
            "E092",
        ),
        ("data P { a: Text owner: Person = me seen by a }", "E092"),
        ("data P { a: Text t: T seen by t }", "E092"),
        ("data P { a: Text t: T seen by t.name }", "E092"),
        (
            "data P { a: Text owner: Person = me seen by owner.name }",
            "E092",
        ),
        (
            "data P { a: Text owner: Person = me seen by owner, owner }",
            "E092",
        ),
        ("data P { a: Text X: Person = me seen by X }", "E092"),
        (
            "data P { a: Text o: Person = me p: optional P = none seen by p.p.p.p.p.p.o }",
            "E092",
        ),
        (
            "data P { a: Text owner: Person = me seen by owner changed by X }",
            "E093",
        ),
        ("data P { a: public Text seen by X }", "E094"),
    ] {
        let found = codes(&source(data));
        assert!(
            found.contains(&code),
            "expected {code}, got {found:?}: {data}"
        );
    }
    let found = codes(
        "app A data P { a: public Text owner: public Person = me } screen S { form P list P { text a } }",
    );
    assert!(found.contains(&"E090"), "{found:?}");
    let space = "app A roles X data E { name: public Text } space E who anyone as X keep 9 days data P { a: Text seen by X } purpose W { reason \"Needed for testing\" uses P.a who X } screen S for W { form P list P { text a } list E { text name } }";
    assert!(codes(space).contains(&"E090"));
    let anyone = "app A roles X data P { a: Text owner: Person = me seen by owner, X } purpose W { reason \"Needed for testing\" uses P.a who X } screen S for W who anyone { form P }";
    assert!(codes(anyone).contains(&"E095"));
    stopped(
        "",
        "list Fault where owner == me by owner { text title }",
        "E096",
    );
}

#[test]
fn who_anyone_never_sees_more_than_what_is_public() {
    let source = |line: &str| {
        app("", "").replace(
            "screen S for W",
            &format!("screen Out who anyone {{ list Fault {{ {line} }} }} screen S for W"),
        )
    };
    assert_eq!(codes(&source("text place")), Vec::<&str>::new());
    assert!(codes(&source("text state")).contains(&"P015"));
}

#[test]
fn a_person_is_never_stored_or_shown_as_a_name() {
    let program = compile(include_str!("../apps/house.skim"));
    let code = codegen::program(&program.unwrap_or_else(|d| panic!("{}", d[0].message)));
    for part in [
        "rt.person(",
        "[\"handler\"] = rt.self()",
        "rt.stored(rt.self())",
        "() => rt.self()",
    ] {
        assert!(code.contains(part), "{part} is missing:\n{code}");
    }
    stopped(
        "",
        "list Fault where owner == \"anna\" { text place }",
        "E050",
    );
    stopped(
        "",
        "list Fault where owner == me { button \"B\" { title = owner } }",
        "E050",
    );
}

#[test]
fn data_can_still_be_called_person() {
    let source = "app A roles X data Person { name: public Text } data P { who: public Person } screen S who X { form Person form P list P { text who.name } }";
    assert_eq!(codes(source), Vec::<&str>::new());
}

#[test]
fn searching_sorting_and_downloading_follow_the_same_rules() {
    for inside in [
        "list Fault where owner == me search title, owner by state, title { text title }",
        "list Fault search place { text place }",
        "export Fault where owner == me by title { title, owner }",
        "export Fault { place }",
        "export Fault who Board { title, owner }",
        "export Note where fault.owner == me { fault.title, text }",
    ] {
        accepted("", inside);
    }
    for (inside, code) in [
        ("list Fault search title { text place }", "P015"),
        ("list Fault search place by title { text place }", "P015"),
        ("list Fault by state, title { text place }", "P015"),
        ("export Fault { title }", "P015"),
        ("export Fault { place, owner }", "P015"),
        ("export Fault by title { place }", "P015"),
        ("export Fault where state == \"New\" { place }", "P015"),
        ("export Note { text }", "P016"),
        ("export Fault where owner == me by owner { title }", "E096"),
    ] {
        stopped("", inside, code);
    }
}

/// Where one more value ends up than its owner knows of. An independent review found the first four.
#[test]
fn what_a_button_does_cannot_tell_others_about_a_record() {
    let own =
        "fn reveal(f: Fault) -> personal Text { if f.owner == me { return f.title } return \"\" }";
    let list = |step: &str| {
        format!("list Fault as f where owner == me {{ text title button \"B\" {{ {step} }} }}")
    };
    // A function that makes sure itself that the record is the person's own.
    stopped(
        own,
        &list("change Fault where place == \"x\" { title = reveal(f) }"),
        "P017",
    );
    stopped(
        &format!(
            "{own} data Wall {{ text: Text = \"\" n: public Int seen by Resident, Board changed by Resident, Board }}"
        ),
        &list("change Wall { text = reveal(f) }"),
        "P018",
    );
    // How many there are of something that others do not know of, and that a record goes.
    let hidden =
        "data Hidden { note: Text owner: Person = me seen by owner, Board changed by Board }
data Sign { title: public Text total: public Int = 0 changed by Board }";
    stopped(
        hidden,
        "form Hidden form Sign button \"B\" who Board { change Sign { total = count(Hidden) } }",
        "P018",
    );
    stopped(
        "data Sign { title: public Text changed by Board }",
        "form Sign list Fault { text place button \"B\" who Board { if state == \"Done\" { remove Sign where title == \"x\" } } }",
        "P018",
    );
    // To take away one's own record, or one that the public fields choose, tells nothing.
    accepted(
        "",
        "list Fault where owner == me { button \"B\" { remove } }",
    );
    accepted(
        "",
        "button \"B\" who Board { remove Fault where place == \"x\" }",
    );
}

#[test]
fn a_new_link_does_not_make_the_record_there_ones_own() {
    let app = |step: &str| {
        format!(
            r#"app A roles Member, Admin
data Team {{ name: public Text secret: Text leader: Person seen by leader, Admin changed by leader, Admin }}
data Task {{ title: Text team: Team seen by team.leader, Admin changed by team.leader, Admin }}
purpose W {{ reason "Needed for testing" uses Team.secret, Team.leader, Task.title, Task.team who Member, Admin }}
screen S for W {{ list Task as task where team.leader == me {{ text title button "B" {step} }} }}"#
        )
    };
    let write = "{ change Team where it == task.team { secret = \"x\" } }";
    assert_eq!(codes(&app(write)), Vec::<&str>::new());
    assert!(codes(&app(&format!("asks team {write}"))).contains(&"P017"));
}

#[test]
fn a_rule_cannot_tell_anyone_what_only_some_may_see() {
    let app = |rule: &str| {
        format!(
            r#"app A roles Staff, Board
data Note {{ text: Text owner: Person = me seen by owner, Board }}
data Entry {{ place: public Text state: Choice("New", "Done") = "New" seen by Board changed by Board {rule} }}
purpose W {{ reason "Needed for testing" uses Note.text, Note.owner who Staff, Board }}
screen S for W {{ form Note }}
screen Out who anyone {{ form Entry }}"#
        )
    };
    assert_eq!(
        codes(&app("check place != \"\" \"Say where.\"")),
        Vec::<&str>::new()
    );
    for rule in [
        "check count(Entry where state == \"Done\") < 2 and place != \"\" \"Too many.\"",
        "check count(Note) < 2 and place != \"\" \"Too many.\"",
    ] {
        assert_eq!(codes(&app(rule)), ["E074"], "{rule}");
    }
}

/// Found by tests/leaks.mjs. What a button is there for can be read from the new value, also when a person types it.
#[test]
fn a_button_that_asks_does_not_tell_what_it_is_there_for() {
    let app = |inside: &str| {
        format!(
            r#"app A roles Staff
data Sign {{ day: public Int note: Int = 0 name: Text seen by Staff changed by Staff keep 90 days }}
purpose W {{ reason "Needed for testing" uses Sign.name who Staff }}
screen Out for W who anyone {{ form Sign list Sign {{ text day }} }}
screen In for W {{ list Sign {{ text name text note button "Note" {{ note = 1 }} }} {inside} }}"#
        )
    };
    for inside in [
        r#"list Sign { if note == 1 { button "X" asks day } }"#,
        r#"list Sign where note == 1 { button "X" asks day }"#,
        r#"list Sign { if note == 1 { button "X" { day = 2 } } }"#,
    ] {
        assert_eq!(codes(&app(inside)), ["P018"], "{inside}");
    }
    for inside in [
        r#"list Sign { button "X" asks day }"#,
        r#"list Sign where day > 1 { button "X" asks day }"#,
        r#"list Sign { if note == 1 { button "X" asks name } }"#,
    ] {
        assert_eq!(codes(&app(inside)), Vec::<&str>::new(), "{inside}");
    }
}

/// The log is for the operator. What somebody has typed in stays out of it, and a note that no one typed may be there.
#[test]
fn only_what_is_typed_in_is_kept_from_the_log() {
    let app = |inside: &str| {
        format!(
            r#"app A roles Staff
data Sign {{ note: Int = 0 name: Text seen by Staff changed by Staff keep 90 days }}
purpose W {{ reason "Needed for testing" uses Sign.name who Staff }}
screen In for W {{ form Sign list Sign {{ text name text note button "Note" {{ note = 1 }} button "Log" {{ {inside} }} }} }}"#
        )
    };
    assert_eq!(codes(&app("log(note)")), Vec::<&str>::new());
    assert_eq!(codes(&app("log(name)")), ["P001"]);
    assert_eq!(
        codes(&app("note = 2 if name == \"Bo\" { log(note) }")),
        ["P003"]
    );
}

/// A button can give a record away and write in it at the same time. Who sees it then is who gets it.
#[test]
fn a_record_that_is_given_away_does_not_take_somebody_elses_value_along() {
    let app = |step: &str| {
        format!(
            r#"app A roles Member, Board
data Team {{ name: public Text leader: Person seen by leader, Board changed by leader, Board keep until removed "A team stays until the board ends it" }}
data Secret {{ note: Text owner: Person = me seen by owner, Board changed by owner, Board keep 30 days }}
data Box {{ label: public Text copy: personal Text = "" own: personal Text = "" owner: Person = me next: Person
  seen by owner, Board changed by owner, Board keep 30 days }}
data Shelf {{ label: public Text copy: personal Text = "" team: Team seen by team.leader, Board changed by team.leader, Board keep 30 days }}
purpose P {{ reason "Needed for testing" uses Team.leader, Secret.note, Secret.owner, Box.copy, Box.own, Box.owner, Box.next, Shelf.copy, Shelf.team who Board }}
screen S for P {{
  form Team form Secret form Box form Shelf
  list Team {{ text name button "Remove" {{ remove }} }}
  list Shelf {{ text label text copy }} list Box {{ text label text copy text own text next button "Own" asks own }}
  list Secret as s {{ list Box as b where owner == s.owner {{ button "B" {step} }}
    list Shelf as h where team.leader == s.owner {{ text label button "C" {{ copy = s.note }} }} }}
}}"#
        )
    };
    // Without a new owner it is the same person who sees both.
    assert_eq!(codes(&app("{ copy = s.note }")), Vec::<&str>::new());
    // What was in the same record goes with it anyway.
    let alone = |step: &str| {
        let list = format!("list Box as b {{ button \"D\" {step} }} list Secret as s");
        app("{ copy = s.note }").replace("list Secret as s", &list)
    };
    for step in [
        "asks owner { copy = own }",
        "{ owner = next copy = own }",
        "{ copy = own owner = next }",
    ] {
        assert_eq!(codes(&alone(step)), Vec::<&str>::new(), "{step}");
    }
    for step in [
        "asks owner { copy = s.note }",
        "{ owner = next copy = s.note }",
        "{ copy = s.note owner = next }",
        "{ if s.note == \"x\" { copy = \"y\" } owner = next }",
        "{ copy = s.note change Box where it == b { owner = b.next } }",
    ] {
        assert!(codes(&app(step)).contains(&"P018"), "{step}");
    }
    // The same through a link that leads to the owner.
    let linked = app("{ copy = s.note }").replace(
        "button \"C\" { copy = s.note }",
        "button \"C\" asks team { copy = s.note }",
    );
    assert!(codes(&linked).contains(&"P018"));
}

/// From the review: a record that is made while another one belongs to somebody else for a moment.
#[test]
fn a_new_record_belongs_to_who_the_owner_is_right_then() {
    let app = |step: &str| {
        format!(
            r#"app A roles Member, Board
data Secret {{ note: Text owner: Person = me next: Person = me seen by owner, Board changed by owner, Board keep 30 days }}
data Box {{ copy: personal Text owner: Person seen by owner, Board changed by owner, Board keep 30 days }}
data Audit {{ name: public Text owner: personal Text = "" seen by Board changed by Board keep 30 days }}
purpose P {{ reason "Needed for testing" uses Secret.note, Secret.owner, Secret.next, Box.copy, Box.owner, Audit.owner who Board }}
purpose Q {{ reason "Needed for testing" uses Box.copy, Box.owner, Secret.note, Secret.owner, Secret.next who Member }}
screen Own for Q {{ form Secret list Box where owner == me {{ text copy }} }}
screen S for P {{ form Audit list Audit {{ text owner }}
  list Secret {{ text note button "Go" {{ {step} }} }} }}"#
        )
    };
    let same = "add Box { copy = note owner = owner }";
    let there_and_back = format!("let first = owner owner = next {same} owner = first");
    assert_eq!(codes(&app(same)), Vec::<&str>::new());
    // Both the text and who owned it end up with the next one.
    assert_eq!(codes(&app(&there_and_back)), ["P018", "P018"]);
    // A field of other data that has the same name gives nothing away.
    let audit = format!("change Audit {{ owner = \"done\" }} {same}");
    assert_eq!(codes(&app(&audit)), Vec::<&str>::new());
}
