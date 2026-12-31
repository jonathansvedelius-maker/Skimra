//! Changes that once came under the wrong heading, were told as something else, or were not told at all. Whoever
//! approves a change reads nothing but the report, so each of these let somebody do more without a question.
use skimra::{compile, report, rights};

fn told(old: &str, new: &str) -> String {
    let read = |s: &str| compile(s).unwrap_or_else(|d| panic!("{d:?}\n{s}"));
    let (old, new) = (read(old), read(new));
    let (a, b) = (rights::facts(&old).unwrap(), rights::facts(&new).unwrap());
    let (changes, notes) = report::review(&old, &new, &a, &b);
    report::compared(&old, &new, &changes, &notes)
}

/// `screen` is what stands on a screen for people with the role Nurse.
fn clinic(screen: &str) -> String {
    let source = r#"app Clinic
roles Nurse, Boss
data Visit {
  note: Text
  ward: public Text
  due: optional Date
  fee: public Decimal(2)
  slots: public Int
  open: public Bool
  paid: public Bool
  group: public Choice("a'b", "a\"b")
  owner: Person = me
  reviewer: Person
  seen by Nurse, Boss
  changed by Nurse, Boss
  keep 90 days
}
data Pair { first: public Visit second: public Visit keep 90 days }
purpose Care {
  reason "Know how the visits went"
  uses Visit.note, Visit.due, Visit.owner, Visit.reviewer
  who Nurse, Boss
}
screen Every for Care {
  form Visit
  form Pair
  list Visit { text "{note} {ward} {due} {fee} {slots} {open} {paid} {group} {owner} {reviewer}" }
  list Pair { text "{first.ward} {second.ward}" }
}
screen Desk for Care { SCREEN }
"#;
    source.replace("SCREEN", screen)
}

fn desk(old: &str, new: &str) -> String {
    told(&clinic(old), &clinic(new))
}

fn says(said: &str, lines: &[&str]) {
    for line in lines {
        assert!(said.contains(line), "{line}\n--- is not in\n{said}");
    }
}

/// Visits with an owner and nothing that leads to them.
fn small(screen: &str) -> String {
    format!(
        r#"app Clinic
roles Nurse
data Visit {{ note: Text owner: Person = me seen by Nurse changed by Nurse keep 90 days }}
purpose Care {{ reason "Know how the visits went" uses Visit.note, Visit.owner who Nurse }}
screen Desk for Care {{ form Visit {screen} }}
"#
    )
}

const MINE: &str = "list Visit where owner == me";

#[test]
fn one_record_and_all_of_them_are_not_the_same() {
    let own = small(&format!(
        "{MINE} {{ text note button \"Drop\" {{ remove }} }}"
    ));
    let all = own.replace("remove", "remove Visit");
    says(
        &told(&own, &all),
        &[
            "MORE Nurse on \"Desk\"\n  Can remove Visit. Applies to all, also other people's, when the person logged in is \"Owner\" on the current row in Visit. Before: only their own.",
        ],
    );
    let sv = |s: &str| s.replacen("roles", "language \"sv\"\nroles", 1);
    says(
        &told(&sv(&own), &sv(&all)),
        &[
            "MER Nurse på \"Desk\"\n  Kan ta bort Visit. Gäller alla, även andras, när den inloggade är \"Owner\" på den aktuella raden i Visit. Förut: bara sina egna.",
        ],
    );
    let own = own.replace("remove", "note = \"-\"");
    let all = own.replace("note = \"-\"", "change Visit { note = \"-\" }");
    says(
        &told(&own, &all),
        &[
            "MORE ",
            "Can set \"Note\" to \"-\". Applies to all Visit, also other people's",
        ],
    );
}

#[test]
fn a_list_in_a_list_is_about_other_records() {
    let own = format!("{MINE} {{ text note list Visit where open {{ text ward }} }}");
    let inner = format!("{MINE} {{ text ward list Visit where open {{ text note }} }}");
    let said = desk(&own, &inner);
    says(
        &said,
        &[
            r#"Can see "Note". Applies only to Visit where "Open" is ticked, when the person logged in is "Owner" on the current row in Visit. Before: only their own Visit."#,
        ],
    );
    assert!(
        !said.contains("LESS") || said.find("Can see \"Note\"") < said.find("LESS"),
        "{said}"
    );
}

#[test]
fn a_value_is_more_than_what_can_be_worked_out_from_it() {
    let list = |shown: &str| format!("list Visit {{ {shown} }}");
    for part in [
        "text length(note)",
        "text note == \"\"",
        "text length(note) text note == \"\"",
    ] {
        let said = desk(&list(part), &list("text note"));
        says(
            &said,
            &["MORE Boss and Nurse on \"Desk\"\n  Can see \"Note\""],
        );
    }
    let said = desk(&list("text note == \"\""), &list("text length(note)"));
    says(
        &said,
        &[r#"Can see something worked out from "Note" (the length of "Note")"#],
    );
    let said = desk("text count(Pair) > 0", "text count(Pair)");
    says(&said, &["MORE ", "Can see the number of Pair"]);
    let press = |to: &str| list(&format!("text ward button \"Up\" {{ slots = {to} }}"));
    let said = desk(&press("slots + 1"), &press("slots + 9"));
    says(
        &said,
        &[r#"Can change "Slots" to what the code works out (("Slots" + 9))"#],
    );
}

#[test]
fn the_way_to_a_field_is_a_part_of_it() {
    let export = |columns: &str| format!("export Pair \"Report\" {{ {columns} }}");
    let said = desk(
        &export("first.note, second.ward"),
        &export("first.ward, second.note"),
    );
    says(
        &said,
        &[
            "MORE ",
            r#""Note" of "Second""#,
            "LESS ",
            r#"Can no longer download "Note" of "First" and "Ward" of "Second""#,
        ],
    );
}

#[test]
fn another_purpose_for_a_screen_is_told() {
    let both = clinic("list Visit { text note }").replace(
        "screen Every",
        "purpose Study { reason \"Research symptoms\" uses Visit.note who Nurse, Boss }\nscreen Lab for Study { list Visit { text note } }\nscreen Every",
    );
    let moved = both
        .replace("Desk for Care", "Desk for Study")
        .replace("Lab for Study", "Lab for Care");
    says(
        &told(&both, &moved),
        &[
            r#"CHANGED The reason for using data on "Desk": "Research symptoms". Before: "Know how the visits went"."#,
        ],
    );
}

#[test]
fn an_order_of_everybody_is_not_hidden_behind_ones_own() {
    let old = format!("list Visit {{ text ward }} {MINE} {{ text ward }}");
    let new = format!("list Visit by note {{ text ward }} {MINE} {{ text ward text note }}");
    says(
        &desk(&old, &new),
        &["Sees the order by \"Note\". Applies to all Visit, also other people's."],
    );
}

#[test]
fn only_the_owner_is_called_the_owner() {
    let export = |who: &str| format!("export Visit where {who} == me {{ note }}");
    let shown = "list Visit { text ward }";
    says(
        &desk(shown, &format!("{} {shown}", export("owner"))),
        &["Applies only to their own Visit."],
    );
    let said = desk(shown, &format!("{} {shown}", export("reviewer")));
    says(
        &said,
        &[r#"Applies only to Visit where the person logged in is "Reviewer"."#],
    );
}

#[test]
fn a_role_cannot_look_like_the_app_or_like_two_roles() {
    let named = |source: String| {
        source
            .replace("roles Nurse,", "roles app \"Nurse and Cook\",")
            .replace("who Nurse,", "who app,")
            .replace("by Nurse,", "by app,")
    };
    let export = "export Visit who app { note }";
    let (old, new) = (
        named(clinic("list Visit { text ward }")),
        named(clinic(&format!("{export} list Visit {{ text ward }}"))),
    );
    says(
        &told(&old, &new),
        &["MORE \"Nurse and Cook\" on \"Desk\"\n"],
    );
}

#[test]
fn conditions_say_what_the_app_does() {
    for (rule, said) in [
        ("fee * 2 > 10.00", r#"("Fee" * 2) is more than 10.00"#),
        ("fee > 0.50", r#""Fee" is more than 0.50"#),
        (r#"group == "a\"b""#, r#""Group" is "a\'b""#),
        (r#"group == "a'b""#, r#""Group" is "a'b""#),
        (
            "not (paid or not (open or slots > 1))",
            r#""Paid" is not ticked and ("Open" is ticked or "Slots" is more than 1)"#,
        ),
        (
            "today - due > 7",
            r#"the number of days from "Due" to today's date (0 when "Due" is empty) is more than 7"#,
        ),
        (
            "not (due < today)",
            r#""Due" is not before today's date or "Due" is empty"#,
        ),
    ] {
        let new = format!("list Visit where {rule} {{ text ward }}");
        says(
            &desk("list Visit { text ward }", &new),
            &[&format!(
                "Applies only to Visit where {said}. Before: all Visit"
            )],
        );
    }
    let zero = "list Pair where first.slots == 0 { text first.ward }";
    says(
        &desk("list Pair { text first.ward }", zero),
        &[r#"where "Slots" of "First" is 0."#],
    );
}

#[test]
fn a_new_record_is_not_a_change_of_others() {
    let button = "button \"Add\" { add Visit { note = \"Extra\" } }";
    let inside = small(&format!("{MINE} {{ text note {button} }}"));
    let outside = small(&format!("{button} {MINE} {{ text note }}"));
    let said = told(&inside, &outside);
    let before = "Before: only when the person logged in is \"Owner\" on the current row in Visit.";
    says(
        &said,
        &[
            // The form on the screen lets everybody add one.
            "Can add Visit, in one place more.",
            &format!("Adds Visit with \"Note\" set to \"Extra\". {before}"),
        ],
    );
    assert!(!said.contains("other people's"), "{said}");
}

#[test]
fn who_has_a_place_is_said_in_words() {
    let old = clinic("list Visit where placed { text ward }")
        .replace("  seen by", "  places 5\n  seen by");
    let said = told(&old, &old.replace("where placed", "where not placed"));
    says(
        &said,
        &[
            "Applies only to Visit where the record does not have a place. Before: only Visit where the record has a place.",
        ],
    );
}

/// A program where a vet sees pets. `more` is more fields, and `rest` what comes after the purpose.
fn pets(more: &str, rest: &str) -> String {
    format!(
        r#"app Pets
roles Vet, Manager
data Pet {{ name: Text {more} owner: Person = me seen by Vet changed by Vet keep 90 days }}
data Gate {{ label: public Text }}
purpose Treat {{ reason "Arrange animal care" uses Pet.name, Pet.owner who Vet }}
screen Admin who Manager {{ form Gate }}
screen Every for Treat {{ form Pet list Pet {{ text name text owner }} list Gate {{ text label }} }}
{rest}
"#
    )
}

fn office(more: &str, screen: &str) -> String {
    pets(more, &format!("screen Office for Treat {{ {screen} }}"))
}

#[test]
fn a_function_that_answers_differently_is_not_the_value() {
    let shown = |text: &str, function: &str| {
        pets(
            "ok: public Bool",
            &format!(
                "{function}\nscreen Office for Treat {{ list Pet {{ text ok text {text} }} }}"
            ),
        )
    };
    let function = "fn visible(v: personal Text, show: personal Bool) -> personal Text { if show { return v } return \"Hidden\" }";
    let said = told(
        &shown("visible(name, owner == me)", function),
        &shown("name", ""),
    );
    says(
        &said,
        &[
            "MORE Vet on \"Office\"\n  Can see \"Name\", in one place more. Applies to all Pet, also other people's.",
        ],
    );
}

#[test]
fn a_list_around_it_that_goes_away_is_told() {
    let old = office("", "list Gate { text label list Pet { text name } }");
    let new = office("", "list Gate { text label } list Pet { text name }");
    says(
        &told(&old, &new),
        &[
            "MORE ",
            "when there is at least one Gate. (line",
            "Applies to all Pet, also other people's. Before: all Pet, also other people's, when",
        ],
    );
    let said = told(&new, &old);
    assert!(!said.contains("MORE") && said.contains("LESS"), "{said}");
}

#[test]
fn what_can_be_filled_in_is_told() {
    let screen = "list Pet { text name if size != \"Low\" { button \"Drop\" { remove } } button \"Edit\" asks size }";
    let low = office("size: public Choice(\"Low\", \"Mid\")", screen);
    let high = low.replace("\"Mid\"", "\"Mid\", \"High\"");
    says(
        &told(&low, &high),
        &["MORE \"Size\" in Pet can now also be \"High\"."],
    );
    says(
        &told(&high, &low),
        &["LESS \"Size\" in Pet can no longer be \"High\"."],
    );
    let screen = "list Pet { text name if day < today { text \"Old\" } else { button \"Drop\" { remove } } button \"Edit\" asks day }";
    let must = office("day: public Date", screen);
    let may = must.replace("public Date", "public optional Date");
    says(
        &told(&must, &may),
        &["MORE \"Day\" in Pet can now be left empty."],
    );
    let number = office("size: public Int", "list Pet { text size }");
    says(
        &told(&number, &number.replace("public Int", "public Decimal(2)")),
        &["CHANGED \"Size\" in Pet holds another kind of value than before."],
    );
}

#[test]
fn the_order_in_a_button_is_told_when_it_matters() {
    for (what, sentence) in [
        ("remove", "Can remove Pet. Applies only to those where"),
        (
            "name = \"Lost\"",
            "Can set \"Name\" to \"Lost\". Applies only to Pet where",
        ),
    ] {
        let press = |body: &str| {
            office(
                "ok: public Bool",
                &format!("list Pet {{ text ok if not ok {{ button \"Close\" {{ {body} }} }} }}"),
            )
        };
        let said = told(
            &press(&format!("if ok {{ {what} }} ok = true")),
            &press(&format!("ok = true if ok {{ {what} }}")),
        );
        says(
            &said,
            &[&format!(
                "{sentence} \"Ok\" is not ticked and \"Ok\" after the change is ticked. Before: "
            )],
        );
    }
}

#[test]
fn a_button_that_does_something_else_is_never_silent() {
    let press = |body: &str| {
        office(
            "size: public Int step: public Int",
            &format!("list Pet {{ text size text step button \"Next\" {{ {body} }} }}"),
        )
    };
    // Each of the two writes was there before, and only the order of them is new.
    let said = told(
        &press("size = 1 step = 2 size = 3"),
        &press("size = 3 step = 2 size = 1"),
    );
    says(
        &said,
        &[
            "CHANGED The button \"Next\" on \"Office\" is not the same as before, and it cannot be shown that nobody",
        ],
    );
    // Another text on the same button is only how it looks.
    let old = press("size = 1");
    assert_eq!(told(&old, &old.replace("Next", "Go on")), "");
}

#[test]
fn typing_in_is_more_than_what_the_code_sets() {
    for body in ["name = tag", "name = name"] {
        let old = format!("list Pet {{ text name text tag button \"Revise\" {{ {body} }} }}");
        let new = "list Pet { text tag button \"Revise\" asks name }";
        let said = told(
            &office("tag: public Text", &old),
            &office("tag: public Text", new),
        );
        says(
            &said,
            &["MORE Vet on \"Office\"\n  Can change \"Name\". Applies to all Pet"],
        );
    }
}

#[test]
fn what_belongs_together_is_told() {
    for (kind, rows, said) in [
        (
            "export",
            "\"File\"",
            "Can download in the same file, so that it shows what belongs together: \"Name\" and \"Tag\".",
        ),
        (
            "list",
            "",
            "Can see which belong together of \"Name\" and \"Tag\".",
        ),
    ] {
        let text = if kind == "list" { "text " } else { "" };
        let apart = format!(
            "{kind} Pet by tag {rows} {{ {text}tag }} {kind} Pet by name {rows} {{ {text}name }}"
        );
        let both = if kind == "list" {
            "text tag text name"
        } else {
            "tag, name"
        };
        let one = format!("{kind} Pet by tag, name {rows} {{ {both} }}");
        let (apart, one) = (
            office("tag: public Text", &apart),
            office("tag: public Text", &one),
        );
        says(&told(&apart, &one), &["MORE ", said]);
        assert!(!told(&one, &apart).contains(said));
    }
}

#[test]
fn what_is_sorted_first_is_told() {
    let file = |order: &str| {
        office(
            "tag: public Text",
            &format!("export Pet by {order} \"File\" {{ tag }}"),
        )
    };
    says(
        &told(&file("tag, name"), &file("name, tag")),
        &["MORE Vet on \"Office\"\n  Sees the order by \"Name\". Applies to all Pet"],
    );
}

#[test]
fn one_press_on_all_is_told_also_without_an_owner() {
    let press = |body: &str| {
        office(
            "",
            &format!("list Pet {{ text name button \"Drop\" {{ {body} }} }}"),
        )
    };
    says(
        &told(&press("remove"), &press("remove Pet")),
        &[
            "MORE ",
            "Can remove Pet.",
            "One press does it to all of them.",
        ],
    );
    says(
        &told(&press("remove Pet"), &press("remove")),
        &[
            "LESS ",
            "One press does it to one of them, and before to all.",
        ],
    );
}

#[test]
fn two_purposes_with_the_same_words_are_two() {
    let screens = |a: &str, b: &str| {
        pets(
            "",
            &format!(
                "purpose Audit {{ reason \"Arrange animal care\" uses Pet.name who Vet }}\nscreen Lab for {a} {{ list Pet {{ text name }} }}\nscreen Office for {b} {{ list Pet {{ text name }} }}"
            ),
        )
    };
    says(
        &told(&screens("Audit", "Treat"), &screens("Treat", "Audit")),
        &[
            "CHANGED The reason for using data on \"Office\": \"Audit: Arrange animal care\". Before: \"Treat: Arrange animal care\".",
        ],
    );
}

#[test]
fn a_test_on_everybody_is_not_hidden_behind_ones_own() {
    let own = "list Pet where owner == me { text name }";
    let old = office("", &format!("{own} list Pet {{ text owner }}"));
    let test = "list Pet { text owner if name == \"Spot\" { text \"Special\" } }";
    says(
        &told(&old, &office("", &format!("{own} {test}"))),
        &["Sees what \"Name\" decides. Applies only to Pet where \"Name\" is \"Spot\"."],
    );
    let length = office(
        "",
        &format!("{own} list Pet by name {{ text owner text length(name) }}"),
    );
    says(
        &told(&old, &length),
        &["Sees the order by \"Name\". Applies to all Pet, also other people's."],
    );
}

#[test]
fn the_same_rights_are_not_told_as_more() {
    let both = |rule: &str| {
        office(
            "ok: public Bool sick: public Bool",
            &format!("list Pet where {rule} {{ text name text ok text sick }}"),
        )
    };
    assert_eq!(told(&both("ok and sick"), &both("sick and ok")), "");
    let old = office(
        "",
        "list Pet where owner == me { text name } list Pet { text name }",
    );
    let new = office("", "list Pet { text name } list Pet { text name }");
    // The first list is now the same as the second, which was there before.
    assert_eq!(told(&old, &new), "");
}

#[test]
fn which_have_to_be_unique_is_said_in_words() {
    let rule = |only: &str| {
        office(
            &format!("ok: public Bool unique name where {only} \"Already there\""),
            "list Pet { text name text ok }",
        )
        .replace(
            &format!("unique name where {only} \"Already there\" owner: Person = me"),
            &format!("owner: Person = me unique name where {only} \"Already there\""),
        )
    };
    says(
        &told(&rule("ok"), &rule("not ok")),
        &["the same \"Name\" (among those where \"Ok\" is not ticked)"],
    );
}

#[test]
fn a_day_counted_from_an_empty_one_is_said_to_be_empty() {
    let list = |rule: &str| {
        office(
            "day: public optional Date",
            &format!("list Pet {rule} {{ text name text day }}"),
        )
    };
    for (rule, said) in [
        (
            "where not (day + 5 < today)",
            "\"Day\" plus 5 days is not before today's date or \"Day\" is empty",
        ),
        (
            "where today - (day + 5) == 0",
            "to today's date (0 when \"Day\" is empty) is 0",
        ),
    ] {
        says(&told(&list(""), &list(rule)), &[said]);
    }
}

#[test]
fn a_changed_value_is_not_both_more_and_less() {
    let copy = |to: &str| {
        office(
            "ok: public Bool",
            &format!(
                "list Pet as first where owner == me {{ text name button \"Copy\" {{ change Pet as other where other.ok {{ name = {to} }} }} }}"
            ),
        )
    };
    let said = told(&copy("first.name"), &copy("first.name + \"!\""));
    says(
        &said,
        &["MORE ", "Can change \"Name\" to what the code works out"],
    );
    assert!(!said.contains("no longer change"), "{said}");
}

#[test]
fn what_comes_after_a_return_knows_why_it_is_reached() {
    let log = |body: &str| {
        pets(
            "ok: public Bool",
            &format!(
                "fn note(name: Text, stop: Bool) uses log {{ {body} log(\"Done\") }}\nscreen Office for Treat {{ list Pet {{ text ok button \"Note\" {{ note(\"x\", ok) ok = true }} }} }}"
            ),
        )
    };
    let said = told(
        &log("log(name) if stop { return }"),
        &log("log(name) if not stop { return }"),
    );
    assert!(said.contains("MORE") || said.contains("CHANGED"), "{said}");
}

/// An app with one kind of record, where `screen` is what stands on the screen.
fn desk_of(fields: &str, screen: &str) -> String {
    // Another screen uses everything, so that nothing is stopped for not being used.
    let names = fields.split(' ').filter_map(|f| f.strip_suffix(':'));
    let all: String = names.map(|name| format!(" text {name}")).collect();
    format!(
        "app A\ndata Pet {{ name: Text {fields} keep 90 days }}\ndata Gate {{ mark: public Text }}\npurpose Care {{ reason \"Animal care\" uses Pet.name }}\nscreen Desk for Care {{ {screen} }}\nscreen All for Care {{ form Pet form Gate list Pet {{ text name{all} }} list Gate {{ text mark }} }}\n"
    )
}

const LOOK: &str = "on \"Desk\" is not the same as before, and it cannot be shown that nobody gets to see or do more";

#[test]
fn a_choice_that_becomes_free_text_is_more() {
    let pet = |tag: &str| {
        desk_of(
            &format!("tag: public {tag}"),
            "list Pet { text name text tag if tag != \"A\" and tag != \"B\" { button \"Drop\" { remove } } button \"Edit\" asks tag }",
        )
    };
    let (closed, free) = (pet("Choice(\"A\", \"B\")"), pet("Text"));
    assert_eq!(
        told(&closed, &free),
        "MORE \"Tag\" in Pet can now be anything that somebody types in.\n"
    );
    assert_eq!(
        told(&free, &closed),
        "LESS \"Tag\" in Pet can now only be \"A\" or \"B\".\n"
    );
}

/// Every right was there before, on the same screen. What is new is which of them belong together, so there is
/// no right to tell about and still something more to see or do.
#[test]
fn what_changes_places_is_never_silent() {
    let ok = "ok: public Bool";
    let tag = "tag: public Text";
    for (fields, old, new) in [
        // Another button does the same, but only when Ok is ticked.
        (
            ok,
            "list Pet { text name if ok { button \"Drop\" { remove } } button \"Next\" { ok = true ok = false } if ok { button \"Keep\" { ok = false ok = true } } }",
            "list Pet { text name if ok { button \"Drop\" { remove } } button \"Next\" { ok = false ok = true } if ok { button \"Keep\" { ok = false ok = true } } }",
        ),
        // What was typed in was written over.
        (
            ok,
            "list Pet { text name if ok { button \"Edit\" asks name } button \"Save\" asks name { name = \"Hidden\" } }",
            "list Pet { text name if ok { button \"Edit\" asks name } button \"Save\" asks name }",
        ),
        // Something else on the same button is told, and does not explain this.
        (
            ok,
            "list Pet { text name text ok button \"Act\" { ok = true ok = false } if ok { button \"Drop\" { remove } } }",
            "list Pet { text name text ok button \"Act\" { ok = false ok = true name = name } if ok { button \"Drop\" { remove } } }",
        ),
        // Shown only when there is a gate, and then always.
        (
            "",
            "list Pet as p { list Gate { text mark text p.name } list Pet { text \"Row\" } }",
            "list Pet as p { list Gate { text mark } list Pet { text \"Row\" text p.name } }",
        ),
        (
            "",
            "let n = count(Pet where name != \"\") list Gate { text mark text \"Total {n}\" }",
            "let n = count(Pet where name != \"\") list Gate { text mark } text \"Total {n}\"",
        ),
        // The name moves to the row with the tag.
        (
            "tag: public Text ok: public Bool",
            "list Pet by tag { text tag if ok { text name } } list Pet by name { text \"Row\" if not ok { text name } }",
            "list Pet by tag { text tag if ok { text name } if not ok { text name } } list Pet by name { text \"Row\" }",
        ),
        (
            tag,
            "list Pet by tag { text tag } list Pet by name { text \"Row\" button \"Edit\" asks name }",
            "list Pet by tag { text tag button \"Edit\" asks name } list Pet by name { text \"Row\" }",
        ),
        (
            tag,
            "list Pet by name { text \"Row\" } export Pet by tag \"Tags\" { tag }",
            "list Pet by tag { text \"Row\" } export Pet by name \"Tags\" { tag }",
        ),
        (
            tag,
            "list Pet search name { text \"Row\" } list Pet { text tag }",
            "list Pet { text \"Row\" } list Pet search name { text tag }",
        ),
        // Nobody could tell where the name ended.
        (
            tag,
            "list Pet { text name + tag }",
            "list Pet { text name text tag }",
        ),
    ] {
        let said = told(&desk_of(fields, old), &desk_of(fields, new));
        assert!(said.contains(LOOK), "{old}\n{new}\n{said}");
    }
    let api = |given: &str| {
        desk_of(tag, "heading \"Pets\"")
            + &format!("api Records for Care {{ pets: list Pet {{ {given} }} }}\n")
    };
    says(
        &told(&api("title: name + tag"), &api("name tag")),
        &["CHANGED Something on \"Records\" is not the same as before"],
    );
}

/// Something that is there or not there tells whether its rule holds, but only if it could be told apart before.
#[test]
fn a_rule_that_starts_to_show_is_never_silent() {
    let tag = "tag: public Text ok: Bool";
    for (old, new) in [
        (
            "list Pet { text \"Row\" if ok { text name } else { text name } }",
            "list Pet { text \"Row\" if ok { text name } }",
        ),
        (
            "list Pet { text name if ok { text \"Yes\" } else { text \"Yes\" } }",
            "list Pet { text name if ok { text \"Yes\" } }",
        ),
        // Two values from different moments change places.
        (
            "list Pet { text name button \"Try\" { ok = false let first = ok ok = true let second = ok if first { remove } if second { ok = false } } }",
            "list Pet { text name button \"Try\" { ok = false let first = ok ok = true let second = ok if second { remove } if first { ok = false } } }",
        ),
        // Without an order the names stand as they were added, like the tags.
        (
            "export Pet by name \"Names\" { name } export Pet \"Tags\" { tag }",
            "export Pet \"Names\" { name } export Pet \"Tags\" { tag }",
        ),
    ] {
        let of = |screen: &str| {
            // Nobody may remove by something protected.
            let open = screen.contains("remove");
            let fields = tag.replace("ok: ", if open { "ok: public " } else { "ok: " });
            let uses = if open {
                "uses Pet.name"
            } else {
                "uses Pet.name, Pet.ok"
            };
            desk_of(&fields, screen).replace("uses Pet.name", uses)
        };
        let said = told(&of(old), &of(new));
        assert!(said.contains(LOOK), "{old}\n{new}\n{said}");
    }
    // Whose it is shows by itself, and before only together with a name.
    let spot = "if owner == me and name == \"Spot\" { text \"Special\" }";
    let said = told(
        &office("", &format!("list Pet {{ text name {spot} }}")),
        &office(
            "",
            &format!("list Pet {{ text name if owner == me {{ text \"Mine\" }} {spot} }}"),
        ),
    );
    says(
        &said,
        &["CHANGED Something on \"Office\" is not the same as before"],
    );
    // What showed it before still does.
    let of = |screen: &str| desk_of("tag: public Text ok: public Bool", screen);
    assert_eq!(
        told(
            &of("list Pet { text name if ok { text \"Yes\" } else { text \"No\" } }"),
            &of("list Pet { text name if ok { text \"It is\" } }"),
        ),
        ""
    );
}

/// A report that asks about everything is not read.
#[test]
fn what_gives_nobody_more_is_not_asked_about() {
    let tag = "tag: public Text ok: public Bool";
    let row = "text name text tag text ok";
    for (old, new) in [
        ("list Pet { text name }", "list Pet { text name text name }"),
        (
            "list Pet { text name }",
            "list Pet { text name } list Pet { text name }",
        ),
        (
            "list Pet { text name text tag }",
            "heading \"Pets\" list Pet { text \"{tag}: {name}\" }",
        ),
        (
            "list Pet { text \"{tag}: {name}\" }",
            "list Pet { text name text tag }",
        ),
        (
            "list Pet { text name text tag button \"Go\" { ok = true } }",
            "list Pet { button \"Go on\" { ok = true } text tag text name }",
        ),
    ] {
        assert_eq!(told(&desk_of(tag, old), &desk_of(tag, new)), "", "{new}");
    }
    let all = format!("list Pet by name {{ {row} button \"Go\" {{ ok = true }} }}");
    for new in [
        format!("list Pet by name {{ {row} }}"),
        "list Pet by name { text name }".into(),
        "heading \"Pets\"".into(),
    ] {
        let said = told(&desk_of(tag, &all), &desk_of(tag, &new));
        let less = |l: &str| l.starts_with("LESS") || l.starts_with("  ") || l.starts_with("Also");
        assert!(
            said.contains("LESS") && said.lines().all(less),
            "{new}\n{said}"
        );
    }
}

#[test]
fn whose_records_are_written_over_is_told() {
    let copy = |rule: &str, name: &str| {
        office(
            "ok: public Bool",
            &format!(
                "list Pet as first where owner == me {{ text ok text name button \"Copy\" {{ change Pet{rule} {{ name = {name} }} }} }}"
            ),
        )
    };
    let said = told(
        &copy(" as other where other.ok", "first.name"),
        &copy("", "first.name"),
    );
    says(&said, &["Applies to all Pet, also other people's"]);
}

#[test]
fn a_look_at_the_code_is_asked_for_in_swedish_too() {
    let app = |screen: &str| {
        desk_of("tag: public Text", screen).replace("app A", "app A language \"sv\"")
    };
    says(
        &told(
            &app("list Pet { text name + tag }"),
            &app("list Pet { text name text tag }"),
        ),
        &[
            "ÄNDRAT Något på \"Desk\" är inte som förut, och det går inte att visa att ingen får se eller göra mer. Någon som läser kod måste titta på det (rad 5).",
        ],
    );
}

/// What an `if` around it shows, and what an order, a search or a button does, when every right was there before.
/// Another screen has all of them already.
#[test]
fn a_known_right_in_another_place_is_never_silent() {
    let tag = "tag: public Text ok: Bool";
    let app = |screen: &str| {
        desk_of(tag, screen).replace("uses Pet.name", "uses Pet.name, Pet.ok")
            + "screen More for Care { list Pet search name by name { text name if ok { text \"Yes\" } } }\n"
    };
    for (old, new) in [
        (
            "list Pet { text tag }",
            "list Pet { text tag if ok { print \"Print\" } }",
        ),
        // The two look the same, whatever they are called in the code.
        (
            "list Pet { let both = tag + name if ok { text \"{tag}{name}\" } else { text both } }",
            "list Pet { let both = tag + name if ok { text \"{tag}{name}\" text \"Yes\" } else { text both } }",
        ),
        // Either both or none of them gave the same text.
        (
            "list Pet { text tag if ok { if name == \"Spot\" { text \"Same\" } else { text \"One\" } } else { if name == \"Spot\" { text \"Two\" } else { text \"Same\" } } }",
            "list Pet { text tag if ok { if name == \"Spot\" { text \"Both\" } else { text \"One\" } } else { if name == \"Spot\" { text \"Two\" } else { text \"Same\" } } }",
        ),
        (
            "list Pet { text tag if ok { list Gate { text mark } } else { list Gate { text mark } } }",
            "list Pet { text tag if ok { list Gate { text mark text \"Yes\" } } else { list Gate { text mark } } }",
        ),
        (
            "list Pet { text tag if ok { text \"Look\" } else { text \"Look\" } }",
            "list Pet { text tag if ok { warning \"Look\" } else { text \"Look\" } }",
        ),
        // Backwards as well, it tells which names are the same.
        (
            "export Pet by name \"One\" { tag } export Pet by name \"Two\" { tag }",
            "export Pet by name \"One\" { tag } export Pet by name down \"Two\" { tag }",
        ),
        // Now it is certain that the word is in the name.
        (
            "list Pet search name, tag { text tag }",
            "list Pet search name { text tag }",
        ),
        // How many there are tells it as well.
        (
            "list Pet { text tag if ok { text \"Yes\" } if not ok { text \"Yes\" } }",
            "list Pet { text tag if ok { text \"Yes\" } if ok { text \"Yes\" } if not ok { text \"Yes\" } }",
        ),
        (
            "list Pet { text tag if ok { list Gate empty \"None\" { text mark } } else { list Gate empty \"None\" { text mark } } }",
            "list Pet { text tag if ok { list Gate empty \"Nothing\" { text mark } } else { list Gate empty \"None\" { text mark } } }",
        ),
        (
            "text \"Pets\" if count(Pet where ok) > 0 { export Gate \"Marks\" { mark } } if count(Pet where ok) == 0 { export Gate \"Marks\" { mark } }",
            "text \"Pets\" if count(Pet where ok) > 0 { export Gate \"Marks\" { mark } }",
        ),
        (
            "list Pet { text tag if ok { text \"None\" } else { list Gate where mark == \"never\" empty \"None\" { text \"Other\" } } }",
            "list Pet { text tag if ok { text \"None\" text \"Yes\" } else { list Gate where mark == \"never\" empty \"None\" { text \"Other\" } } }",
        ),
    ] {
        let said = told(&app(old), &app(new));
        let asked =
            said.contains(LOOK) || said.contains("MORE") && said.contains("what \"Ok\" decides");
        assert!(asked, "{old}\n{new}\n{said}");
    }
    // A message that always came, and now only when Ok is ticked.
    let log = |other: &str| {
        desk_of(
            "tag: public Text ok: public Bool",
            &format!(
                "list Pet {{ text name button \"Go\" {{ if ok {{ log(\"Done\") }} {other} }} }}"
            ),
        )
    };
    says(&told(&log("else { log(\"Done\") }"), &log("")), &[LOOK]);
}

/// Something told about a part of the line does not hide the rest of it.
#[test]
fn one_thing_that_is_told_does_not_hide_another() {
    let app = |fields: &str, screen: &str| {
        desk_of(fields, screen).replace("text friend }", "text friend.name }")
            + "screen More for Care { list Pet search name by name { text name } }\n"
    };
    let tag = "tag: public Text ward: public Text";
    let list = "list Pet { text tag }";
    for (fields, new, line) in [
        (
            tag,
            "list Pet { text \"{tag} {mask(name)} {name}\" }",
            "Can see \"Name\", in one place more.",
        ),
        (
            "tag: public Text friend: public Pet",
            "list Pet { text \"{tag} {friend.name} {name}\" }",
            "\"Name\", in one place more.",
        ),
        (
            tag,
            "list Pet search ward, name { text tag }",
            "Can search in \"Name\", in one place more.",
        ),
        (
            tag,
            "list Pet by name { text tag }",
            "Sees the order by \"Name\", in one place more.",
        ),
        (
            tag,
            "list Pet { text \"{tag} {mask(name)} {lower(name + \"mask(\")}\" }",
            "Can see something worked out from \"Name\"",
        ),
        (
            tag,
            "list Pet as p { text tag list Gate { text mark text p.name } }",
            "Can see \"Name\". Applies to all Pet.",
        ),
    ] {
        says(&told(&app(fields, list), &app(fields, new)), &[line]);
    }
}

/// Each function doubles the text of the one before, so all of it can never be written out.
#[test]
fn a_program_that_is_too_large_to_compare_is_asked_about() {
    let mut functions = String::from("fn f0(a: Text) -> Text { return a }\n");
    for i in 1..=13 {
        let before = i - 1;
        functions += &format!(
            "fn f{i}(a: Text) -> Text {{ let b = f{before}(a) return f{before}(b) + b }}\n"
        );
    }
    let app = |label: &str| {
        desk_of(
            "tag: public Text",
            &format!("list Pet {{ text f13(tag) text \"{label}\" }}"),
        ) + &functions
    };
    let read = |s: &str| compile(s).unwrap_or_else(|d| panic!("{d:?}\n{s}"));
    let start = std::time::Instant::now();
    let (old, new) = (read(&app("Old")), read(&app("New")));
    // Either the rights are too many to compare, or the screen is.
    if let (Ok(a), Ok(b)) = (rights::facts(&old), rights::facts(&new)) {
        let (_, notes) = report::review(&old, &new, &a, &b);
        assert!(notes.iter().any(|n| n.kind == "CHANGED"));
    }
    assert!(start.elapsed().as_secs() < 20, "{:?}", start.elapsed());
}

/// Something that could stop the button is gone, so now it is done when it was not before.
#[test]
fn a_button_that_can_no_longer_be_stopped_is_told() {
    let clock = |first: &str| {
        desk_of(
            "start: public Time",
            &format!("list Pet {{ text name button \"Drop\" {{ {first} remove }} }}"),
        )
    };
    says(
        &told(&clock("log(\"After {start + 60}\")"), &clock("")),
        &[LOOK],
    );
    let said = told(&clock("log(\"Gone\")"), &clock(""));
    assert!(!said.contains(LOOK), "{said}");
    // Without a gate to choose nothing could be saved.
    let edit = |asks: &str| {
        desk_of(
            "tag: public Text gate: public Gate",
            &format!("list Pet {{ text name button \"Edit\" asks {asks} }}"),
        )
        .replace("text gate }", "text gate.mark }")
    };
    says(&told(&edit("tag, gate"), &edit("tag")), &[LOOK]);
}
