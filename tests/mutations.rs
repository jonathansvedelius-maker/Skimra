//! Breaks every app in many small ways. The compiler must answer, never crash.
use std::fs;
use std::panic::catch_unwind;

use skimra::{codegen, compile};

/// The same numbers every time, so a failure can be repeated.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % sides as u64) as usize
    }
}

fn words(source: &str) -> Vec<String> {
    let mut words: Vec<String> = vec![];
    for c in source.chars() {
        let part = |c: char| c.is_alphanumeric() || c == '_';
        match words.last_mut() {
            Some(last) if part(c) && last.chars().all(part) => last.push(c),
            _ => words.push(c.to_string()),
        }
    }
    words
}

#[test]
fn broken_apps_get_an_answer() {
    let mut dice = Dice(20_261_228);
    let mut sources = vec![];
    for entry in fs::read_dir("apps").unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_some_and(|e| e == "skim") {
            sources.push(words(&fs::read_to_string(path).unwrap()));
        }
    }
    sources.sort();
    assert!(sources.len() > 100);
    let rounds = std::env::var("ROUNDS").map_or(4, |r| r.parse().unwrap());
    let mut accepted = vec![];
    for index in 0..sources.len() * rounds {
        let mut mutant = sources[index % sources.len()].clone();
        for _ in 0..=dice.roll(2) {
            let at = dice.roll(mutant.len());
            let other = &sources[dice.roll(sources.len())];
            let from = dice.roll(other.len());
            match dice.roll(4) {
                0 => drop(mutant.remove(at)),
                1 => mutant[at] = other[from].clone(),
                2 => mutant.insert(at, other[from].clone()),
                _ => {
                    let to = dice.roll(mutant.len());
                    mutant.swap(at, to);
                }
            }
        }
        let source = mutant.concat();
        match catch_unwind(|| compile(&source).map(|program| codegen::program(&program))) {
            Ok(Ok(code)) => accepted.push((source, code)),
            Ok(Err(found)) => assert!(!found.is_empty(), "No reason given:\n{source}"),
            Err(_) => panic!("The compiler crashed on:\n{source}"),
        }
    }
    // Node can check that the accepted ones became real JavaScript.
    if let Ok(folder) = std::env::var("ACCEPTED") {
        for (index, (source, code)) in accepted.iter().enumerate() {
            fs::write(format!("{folder}/{index}.skim"), source).unwrap();
            fs::write(format!("{folder}/{index}.js"), code).unwrap();
        }
    }
}
