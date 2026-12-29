use skimra::{compile, format, report, rights};

const CLUB: &str = r#"app Club
roles Member "Medlem", Board "Styrelse" invites Member, Board
data Note { title: public Text }
screen Notes who Member, Board {
  form Note "Add"
  list Note empty "None." { text title }
}
"#;

fn codes(source: &str) -> Vec<&'static str> {
    let errors = compile(source).err().unwrap_or_default();
    errors.iter().map(|d| d.code).collect()
}

fn let_in(source: &str) -> Vec<(String, Vec<String>)> {
    let program = compile(source).unwrap();
    let invites = program.invites.iter();
    invites.map(|i| (i.role.clone(), i.may.clone())).collect()
}

fn named(role: &str, may: &[&str]) -> (String, Vec<String>) {
    (role.into(), may.iter().map(|m| m.to_string()).collect())
}

fn told(old: &str, new: &str) -> String {
    let (old, new) = (compile(old).unwrap(), compile(new).unwrap());
    let (a, b) = (rights::facts(&old).unwrap(), rights::facts(&new).unwrap());
    let (changes, notes) = report::review(&old, &new, &a, &b);
    report::compared(&old, &new, &changes, &notes)
}

#[test]
fn each_inviting_role_names_those_it_lets_in() {
    assert_eq!(let_in(CLUB), [named("Board", &["Member", "Board"])]);
    // A name that is followed by invites is the next role, with or without a label.
    let two = CLUB.replace(
        "Board \"Styrelse\" invites Member, Board",
        "Leader invites Member, Board \"Styrelse\" invites Member, Leader, Board",
    );
    assert_eq!(
        let_in(&two),
        [
            named("Leader", &["Member"]),
            named("Board", &["Member", "Leader", "Board"])
        ]
    );
    assert_eq!(
        codes(&CLUB.replace(" invites Member, Board", "")),
        Vec::<&str>::new()
    );
    // Whoever invites has a page, also without a screen.
    assert_eq!(
        codes(&CLUB.replace("who Member, Board", "who Member")),
        Vec::<&str>::new()
    );
    assert_eq!(
        format::format(CLUB).unwrap().lines().nth(2),
        Some("roles Member \"Medlem\", Board \"Styrelse\" invites Member, Board")
    );
}

#[test]
fn what_cannot_be_invited_is_stopped() {
    let change = |from: &str, to: &str| codes(&CLUB.replace(from, to));
    assert_eq!(change("invites Member, Board", "invites Guest"), ["E190"]);
    assert_eq!(
        change("invites Member, Board", "invites Member, Member"),
        ["E021"]
    );
    assert!(change("invites Member, Board", "invites").contains(&"E010"));
    let space = CLUB.replace(
        "data Note { title: public Text }",
        "space Note who anyone as Board keep 30 days\ndata Note { title: public Text }",
    );
    let space = space.replace("form Note \"Add\"\n", "");
    assert_eq!(codes(&space), ["E191"]);
}

#[test]
fn letting_more_in_is_told_as_more() {
    let before = CLUB.replace("invites Member, Board", "invites Member");
    let said = told(&before, CLUB);
    assert!(
        said.starts_with("MORE Styrelse on \"People\"\n  Can let others in as Styrelse: see their accounts, add, change the role, remove, and give a new link to somebody who has not been in. Whoever has the link can log in as that person until it has been used."),
        "{said}"
    );
    assert!(
        said.contains("(line 2)") && said.lines().count() == 2,
        "{said}"
    );
    let said = told(CLUB, &before);
    assert!(said.starts_with("LESS Styrelse"), "{said}");
    let swedish = |source: &str| source.replace("app Club\n", "app Club\nlanguage \"sv\"\n");
    let none = CLUB.replace(" invites Member, Board", "");
    let said = told(&swedish(&none), &swedish(CLUB));
    for text in [
        "MER Styrelse på \"Personer\"",
        "Kan släppa in andra som Medlem: se deras konton, lägga till, byta roll, ta bort och ge en ny länk till den som inte har varit inne.",
        "tills den är använd. (rad 3)",
    ] {
        assert!(said.contains(text), "{said}");
    }
    let table = skimra::contract::render(&compile(CLUB).unwrap());
    assert!(
        table.contains(
            "  people page, line 2\n    who        Board\n    lets in    Member, Board\n"
        ),
        "{table}"
    );
}
