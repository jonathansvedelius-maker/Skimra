//! Decides which fields are protected. Protection does not depend on a known name:
//! the lists here only make the contract clearer and catch fields with a default value.
use std::collections::HashSet;

use crate::ast::{Base, Data, Element, ExprKind, Mark, Tree};
use crate::diag::Diag;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Ordinary,
    /// May belong to the special categories in GDPR article 9.
    Sensitive,
}

const ORDINARY: [&str; 38] = [
    "namn",
    "fornamn",
    "efternamn",
    "kundnamn",
    "patientnamn",
    "personnamn",
    "anvandarnamn",
    "kontaktperson",
    "personnummer",
    "personnr",
    "pnr",
    "samordningsnummer",
    "fodelsedatum",
    "fodelsedag",
    "epost",
    "epostadress",
    "mejl",
    "mejladress",
    "mail",
    "mailadress",
    "telefon",
    "telefonnummer",
    "telefonnr",
    "mobil",
    "mobilnummer",
    "adress",
    "gatuadress",
    "hemadress",
    "bostadsadress",
    "ipadress",
    "kontonummer",
    "name",
    "firstname",
    "lastname",
    "email",
    "phone",
    "address",
    "ssn",
];
const SENSITIVE: [&str; 16] = [
    "diagnos",
    "sjukdom",
    "sjukdomar",
    "medicin",
    "mediciner",
    "medicinering",
    "allergi",
    "allergier",
    "halsa",
    "journal",
    "journaltext",
    "funktionsnedsattning",
    "etnicitet",
    "religion",
    "facktillhorighet",
    "diagnosis",
];

pub fn kind(name: &str) -> Option<Kind> {
    let mut plain = String::new();
    let mut words = vec![String::new()];
    for c in name.chars() {
        // Splits patientName and patient_name into words.
        if c == '_' || (c.is_uppercase() && !plain.is_empty()) {
            words.push(String::new());
        }
        for lower in c.to_lowercase() {
            let letter = match lower {
                'å' | 'ä' => 'a',
                'ö' => 'o',
                '_' => continue,
                other => other,
            };
            plain.push(letter);
            if let Some(word) = words.last_mut() {
                word.push(letter);
            }
        }
    }
    words.push(plain);
    let hit = |list: &[&str]| words.iter().any(|w| list.contains(&w.as_str()));
    if hit(&SENSITIVE) {
        Some(Kind::Sensitive)
    } else if hit(&ORDINARY) {
        Some(Kind::Ordinary)
    } else {
        None
    }
}

/// Fields that a button asks for. People type in those too, even when they start with a value.
fn asked(elements: &[Element], data: Option<&str>, found: &mut HashSet<(String, String)>) {
    for element in elements {
        match element {
            Element::Named(_, inner) => asked(std::slice::from_ref(inner), data, found),
            Element::List(list) => asked(&list.body, Some(&list.data.text), found),
            Element::If(branch) => {
                asked(&branch.then, data, found);
                asked(branch.other.as_deref().unwrap_or_default(), data, found);
            }
            Element::Button { asks, .. } => {
                let Some(data) = data else { continue };
                found.extend(asks.iter().map(|a| (data.to_string(), a.text.clone())));
            }
            _ => {}
        }
    }
}

/// What someone types in is unknown, and unknown counts as protected until the code says `public`.
pub fn apply(tree: &mut Tree) -> Vec<Diag> {
    let mut diags = vec![];
    let mut typed = HashSet::new();
    for screen in &tree.screens {
        asked(&screen.body, None, &mut typed);
    }
    let fields = tree.data.iter_mut().flat_map(|d| {
        let (data, owned) = (d.name.text.clone(), d.seen.is_some());
        let fields = d.fields.iter_mut();
        fields.map(move |f| (data.clone(), owned, f))
    });
    for (data, owned, field) in fields {
        // A field filled with `me` says which person did something.
        let person = field
            .default
            .as_ref()
            .is_some_and(|d| matches!(&d.kind, ExprKind::Name(n) if n == "me"));
        let guarded = person
            || field.ty.base == Base::Person
            || field.default.is_none()
            || typed.contains(&(data, field.name.text.clone()))
            || kind(&field.name.text).is_some();
        match field.mark {
            Mark::Personal => field.ty.personal = true,
            // With `seen by`, everything that is not public is for those it names.
            Mark::Public if !guarded && !owned => diags.push(Diag::new(
                "S015",
                field.name.span,
                format!(
                    "{} is already open, so public is not needed.",
                    field.name.text
                ),
                "Remove public.",
            )),
            Mark::Public => {}
            Mark::None => field.ty.personal = guarded,
        }
    }
    lines(tree);
    diags
}

/// Whether a record has a place follows from who came before and how many places there are. When everybody
/// may see all of that, they may see the answer too. But not when nothing in a record that is only for some is
/// open, since the answer would tell that the record is there.
fn lines(tree: &mut Tree) {
    let open: Vec<_> = tree
        .data
        .iter()
        .map(|d| {
            let mut behind = d.behind(&tree.data).into_iter();
            let there = |d: &Data| {
                d.seen.is_none() || d.fields.iter().any(|f| !f.made && f.mark == Mark::Public)
            };
            behind.all(|(_, f)| f.mark == Mark::Public) && there(d)
        })
        .collect();
    for (data, open) in tree.data.iter_mut().zip(open) {
        for field in data.fields.iter_mut().filter(|f| f.made && open) {
            field.mark = Mark::Public;
        }
    }
}
