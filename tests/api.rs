//! What an api may give, what it is called there, and what is said about it.
use skimra::{api, codegen, compile, contract, format, report, rights};

const APP: &str = r#"app Trips

roles Guest, Leader

data Trip {
  title: public Text
  starts: public Date
  meet: public optional Time
  level: public Choice("Easy", "Hard")
  full: Bool = false
  changed by Leader
}

data Signup {
  trip: Trip
  other: optional Trip
  name: Text
  phone: optional Text
  owner: Person = me
  helper: optional Person
  seen by owner, Leader
  changed by owner, Leader
  keep 90 days
}

purpose Mine {
  reason "Let people handle their own signup"
  uses Signup.name, Signup.phone, Signup.owner, Signup.trip, Signup.other, Signup.helper
  who Guest
}

purpose Lead {
  reason "Know who comes"
  uses Signup.name, Signup.phone, Signup.trip, Signup.other, Signup.helper
  who Leader
}

screen Plan for Lead {
  form Trip "Add"
  form Signup "Add"
  list Trip empty "None." {
    text title
    button "Full" { full = true }
  }
}

api Page for Mine {
  signups: list Signup where owner == me {
    name
    phone
    owner
    helper
    trip: trip.title
    level: trip.level
    meet: trip.meet
    other: other.title
    otherLevel: other.level
    soon: trip.starts < today + 7
    next: trip.starts + 1
    today
    if not trip.full {
      cancel: button { remove }
    }
    correct: button asks name, trip, other
  }
  number: count(Trip where not full)
}
"#;

fn codes(source: &str) -> Vec<&'static str> {
    compile(source).map_or_else(|d| d.iter().map(|d| d.code).collect(), |_| vec![])
}

/// The app with another line instead of `name` in the list.
fn with(line: &str) -> String {
    APP.replacen(
        "    name\n    phone\n",
        &format!("    name\n    phone\n    {line}\n"),
        1,
    )
}

/// An app for everybody, with this in an api.
fn open(body: &str) -> String {
    format!(
        "app A\ndata P {{ a: public Text list: public Text text: public Text n: public Int }}\nscreen S {{ form P \"Add\" list P {{ text a text it.list text it.text text n }} }}\napi O {{ {body} }}"
    )
}

#[test]
fn an_api_is_accepted_and_described() {
    let program = compile(APP).unwrap_or_else(|d| panic!("{d:?}"));
    let schema = api::schema(&program);
    assert_eq!((schema.app.as_str(), schema.roles.len()), ("Trips", 2));
    let [page] = &schema.apis[..] else {
        panic!("one api")
    };
    assert_eq!((page.name.as_str(), page.anyone), ("Page", false));
    assert_eq!(page.who, ["Guest"]);
    assert_eq!(
        page.reason.as_deref(),
        Some("Let people handle their own signup")
    );
    let json = schema.json();
    for part in [
        r#"{"name":"name","missing":false,"kind":"value","type":"Text","optional":false}"#,
        r#"{"name":"phone","missing":false,"kind":"value","type":"Text","optional":true}"#,
        r#"{"name":"owner","missing":false,"kind":"value","type":"Text","optional":false}"#,
        r#"{"name":"helper","missing":false,"kind":"value","type":"Text","optional":true}"#,
        r#"{"name":"trip","missing":false,"kind":"value","type":"Text","optional":false}"#,
        r#"{"name":"level","missing":false,"kind":"value","type":"Choice","choices":["Easy","Hard"],"optional":false}"#,
        r#"{"name":"meet","missing":false,"kind":"value","type":"Time","optional":true}"#,
        // What an optional link leads to can be missing, whatever it is.
        r#"{"name":"other","missing":false,"kind":"value","type":"Text","optional":true}"#,
        r#"{"name":"otherLevel","missing":false,"kind":"value","type":"Choice","choices":["Easy","Hard"],"optional":true}"#,
        r#"{"name":"soon","missing":false,"kind":"value","type":"Bool","optional":false}"#,
        r#"{"name":"next","missing":false,"kind":"value","type":"Date","optional":true}"#,
        r#"{"name":"today","missing":false,"kind":"value","type":"Date","optional":false}"#,
        r#"{"name":"cancel","missing":true,"kind":"button","path":"signups.cancel","asks":[],"removes":true}"#,
        r#"{"name":"correct","missing":false,"kind":"button","path":"signups.correct","asks":[{"name":"name","label":null,"type":"Text","optional":false},{"name":"trip","label":null,"type":"Record","optional":false},{"name":"other","label":null,"type":"Record","optional":true}],"removes":false}"#,
        r#"{"name":"number","missing":false,"kind":"value","type":"Int","optional":false}"#,
    ] {
        assert!(json.contains(part), "{part}\n{json}");
    }
}

#[test]
fn only_what_the_apis_say_is_in_their_fingerprint() {
    let print = |source: &str| {
        let program = compile(source).unwrap_or_else(|d| panic!("{d:?}"));
        api::schema(&program).contract
    };
    let first = print(APP);
    assert_eq!(first.len(), 16);
    assert_eq!(
        first,
        print(&APP.replace("    text title\n", "    text title\n    text starts\n"))
    );
    assert_ne!(first, print(&APP.replace("    level: trip.level\n", "")));
    assert_ne!(first, print(&APP.replace("soon:", "nearly:")));
    let js = codegen::program(&compile(APP).unwrap());
    assert!(js.contains(&format!("contract: \"{first}\"")));
    let bare = "app A\ndata P { a: public Text }\nscreen S { form P \"Add\" list P { text a } }";
    assert!(!codegen::program(&compile(bare).unwrap()).contains("contract:"));
}

#[test]
fn the_protection_is_the_same_as_on_a_screen() {
    // Not in the purpose.
    assert_eq!(
        codes(&APP.replacen(
            "Signup.name, Signup.phone, Signup.owner",
            "Signup.name, Signup.owner",
            1
        )),
        ["P006"]
    );
    // Everybody's.
    let all = APP.replace("list Signup where owner == me {", "list Signup {");
    assert!(codes(&all).iter().all(|c| ["P016", "P017"].contains(c)) && !codes(&all).is_empty());
    // Counting is telling.
    assert!(
        codes(&with("others: count(Signup where phone == \"1\")"))
            .iter()
            .any(|c| c.starts_with('P'))
    );
    // For anyone.
    let out = format!(
        "{APP}\napi Out who anyone {{ trips: list Trip {{ title full }} names: list Signup {{ name }} }}"
    );
    assert!(codes(&out).contains(&"P006"));
    let press = format!(
        "{APP}\napi Out who anyone {{ trips: list Trip {{ title gone: button {{ remove }} }} }}"
    );
    assert!(codes(&press).contains(&"E029"));
    // What only an api asks for is typed in all the same, and so protected.
    let typed = "app A\ndata P { a: public Text b: Text = \"\" }\nscreen S { form P \"Add\" list P { text a text b } }\napi O { ps: list P { a change: button asks b } }";
    assert!(codes(typed).contains(&"P006"), "{:?}", codes(typed));
    // Choosing a person would give everybody who has an account.
    assert_eq!(codes(&with("give: button asks helper")), ["P019"]);
    // A role that sees the api and not the button.
    assert_eq!(
        codes(&with("gone: button who Leader { remove }")),
        ["E027", "S035"]
    );
    // A form belongs outside lists.
    assert!(codes(&with("add: form Signup")).contains(&"E060"));
}

#[test]
fn what_belongs_to_a_screen_is_stopped() {
    for body in [
        "text \"Hello\"",
        "heading \"Hello\"",
        "warning \"Hello\"",
        "print \"Print\"",
        "open S \"Go\"",
        "export P { a }",
        "list P { a }",
        "form P",
        "ps: list P { a button { remove } }",
        "ps: list P search a { a }",
        "ps: list P empty \"None.\" { a }",
        "add: form P \"Add\"",
        "ps: list P { a gone: button \"Remove\" { remove } }",
        "ps: list P { a phone }",
        "ps: list P { a history a }",
        "ps: list P { a map a }",
        "ps: list P { a gone: button \"{a}\" { remove } }",
    ] {
        assert_eq!(codes(&open(body))[..1], ["E160"], "{body}");
    }
    let titled = open("ps: list P { a }").replace("api O {", "api O \"Title\" {");
    assert_eq!(codes(&titled), ["E160"]);
}

#[test]
fn names_are_used_once_at_each_level() {
    for body in [
        "a: 1 a: 2",
        "n: count(P) if count(P) > 1 { n: 1 }",
        "if count(P) > 1 { n: 1 } else { n: 2 }",
        "ps: list P { a a: n }",
        "ps: list P { id: n }",
        "more: count(P)",
    ] {
        assert_eq!(codes(&open(body)), ["E161"], "{body}");
    }
    assert!(codes(&open("a: count(P) ps: list P { a ps: n }")).is_empty());
    // Screens and apis are one set of names.
    assert_eq!(
        codes(&open("n: count(P)").replace("api O", "api S")),
        ["E021"]
    );
}

#[test]
fn words_are_still_names_of_fields() {
    let body =
        "ps: list P { a list text n } qs: list P { list: it.list text: text form: a button: n }";
    assert!(codes(&open(body)).is_empty(), "{:?}", compile(&open(body)));
    // An app that has a field called api, and a record and a screen that say it.
    let api = "app A\ndata P { api: public Text }\nscreen S { form P \"Add\" list P { text api text \"{api} api\" } }";
    assert!(codes(api).is_empty(), "{:?}", codes(api));
}

#[test]
fn values_are_single_and_screens_do_not_lead_to_an_api() {
    assert_eq!(codes(&open("ps: list P as p { a itself: p }")), ["E051"]);
    assert_eq!(codes(&open("n: missing")), ["E054"]);
    let lead = open("n: count(P)").replace("form P \"Add\"", "form P \"Add\" open O \"Data\"");
    assert_eq!(codes(&lead), ["E075"]);
    assert_eq!(
        codes("app A\ndata P { a: public Text }\napi O { }"),
        ["S010", "S030"]
    );
}

#[test]
fn a_space_can_have_an_api_under_the_same_rules_as_its_screens() {
    let app = |api: &str| {
        format!(
            "app A\nroles Boss, Guest\nspace Cup who anyone as Boss keep 30 days\ndata Cup {{ name: public Text }}\ndata P {{ name: Text owner: optional Text }}\npurpose Use {{ reason \"Keep the list of people\" uses P.name, P.owner who Boss }}\nscreen S for Use {{ form P \"Add\" list P {{ text name text owner button \"Delete\" {{ remove }} }} }}\nscreen Look who Guest {{ list Cup {{ text name }} }}\n{api}"
        )
    };
    assert!(codes(&app("api O for Use { cups: list Cup { name end: button { remove } } add: form P ps: list P { name owner } }")).is_empty());
    assert!(codes(&app("api O who anyone { cups: list Cup { name } }")).is_empty());
    // What a space does not have for a screen, it does not have for an api either.
    assert_eq!(codes(&app("api O who Guest { add: form Cup }")), ["E072"]);
    assert_eq!(codes(&app("api O who Guest { n: me }")), ["E058"]);
    assert_eq!(
        codes(&app("api O who Guest { ps: list P { name } }")),
        ["P006"]
    );
}

#[test]
fn an_app_needs_no_screen() {
    assert!(
        codes("app A\ndata P { a: public Text }\napi O { ps: list P { a } add: form P }")
            .is_empty()
    );
}

#[test]
fn the_contract_and_the_comparison_say_where_it_goes() {
    let program = compile(APP).unwrap();
    let said = contract::render(&program);
    assert!(
        said.contains("  api Page\n    gives data to a page of your own\n    who        Guest\n"),
        "{said}"
    );
    assert!(said.contains("    given in   Page\n"), "{said}");
    assert!(
        contract::json(&program)
            .contains(r#""apis":[{"name":"Page","anyone":false,"who":["Guest"],"canSend":[]}]"#)
    );

    // The same name, the same fields and the same people: only that it is no screen of Skimra's any more.
    let screen = "app A\nroles Boss, Clerk\ndata P { a: Text seen by Boss, Clerk changed by Boss keep 90 days }\npurpose W { reason \"Needed for work\" uses P.a who Boss, Clerk }\nscreen Q for W { form P \"Add\" }\nscreen S for W { list P { text a } }";
    let given = screen.replace(
        "screen S for W { list P { text a } }",
        "api S for W { ps: list P { a } }",
    );
    let told = |before: &str, after: &str| {
        let (before, after) = (compile(before).unwrap(), compile(after).unwrap());
        let (old, new) = (
            rights::facts(&before).unwrap(),
            rights::facts(&after).unwrap(),
        );
        let (changes, notes) = report::review(&before, &after, &old, &new);
        report::compared(&before, &after, &changes, &notes)
    };
    let said = told(screen, &given);
    assert!(
        said.contains("MORE Boss and Clerk through \"S\" to a page of your own"),
        "{said}"
    );
    assert!(said.contains("Can see \"A\". Applies to all P."), "{said}");
    assert!(
        told(&given, screen).contains("LESS Boss and Clerk through \"S\" to a page of your own")
    );
    let sv = |s: &str| s.replacen("app A\n", "app A\nlanguage \"sv\"\n", 1);
    let said = told(&sv(screen), &sv(&given));
    assert!(
        said.contains("MER Boss och Clerk genom \"S\" till en egen sida"),
        "{said}"
    );
    assert!(contract::render(&compile(&sv(&given)).unwrap()).contains("till en egen sida"));
}

#[test]
fn the_layout_is_kept_when_it_is_formatted_again() {
    let once = format::format(APP).unwrap();
    assert_eq!(once, APP);
    let tight = open("add: form P ps: list P { a if n > 1 { gone: button { remove } } }");
    let once = format::format(&tight).unwrap();
    assert!(
        once.contains("\napi O {\n  add: form P\n  ps: list P {\n    a\n    if n > 1 { gone: button { remove } }\n"),
        "{once}"
    );
    assert_eq!(format::format(&once).unwrap(), once);
}
