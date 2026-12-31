use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

use skimra::api::{Api, Entry, Field, Kind, Schema, Type};
use skimra::typescript;

static COUNTER: AtomicUsize = AtomicUsize::new(0);

fn bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_skimra"))
}

fn temp_dir(label: &str) -> PathBuf {
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "skimra-typescript-{label}-{}-{n}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn sample_schema() -> Schema {
    Schema {
        space: None,
        app: "Courses".into(),
        contract: "c0ffee123456".into(),
        roles: vec!["Participant".into(), "Leader".into(), "Office".into()],
        apis: vec![
            Api {
                name: "Open".into(),
                anyone: false,
                who: vec!["Participant".into()],
                reason: Some("Låta deltagare anmäla sig och följa sin egen anmälan".into()),
                opens: None,
                body: vec![
                    Entry {
                        name: "add".into(),
                        missing: false,
                        kind: Kind::Form {
                            path: "add".into(),
                            fields: vec![
                                Field {
                                    name: "course".into(),
                                    label: Some("Kurs".into()),
                                    ty: Type::Record,
                                    optional: false,
                                },
                                Field {
                                    name: "wish".into(),
                                    label: Some("Önskemål".into()),
                                    ty: Type::Text,
                                    optional: true,
                                },
                            ],
                        },
                    },
                    Entry {
                        name: "courses".into(),
                        missing: false,
                        kind: Kind::List(vec![
                            Entry {
                                name: "name".into(),
                                missing: false,
                                kind: Kind::Value {
                                    ty: Type::Text,
                                    optional: false,
                                },
                            },
                            Entry {
                                name: "starts".into(),
                                missing: false,
                                kind: Kind::Value {
                                    ty: Type::Date,
                                    optional: false,
                                },
                            },
                            Entry {
                                name: "seats".into(),
                                missing: false,
                                kind: Kind::Value {
                                    ty: Type::Int,
                                    optional: false,
                                },
                            },
                            Entry {
                                name: "taken".into(),
                                missing: false,
                                kind: Kind::Value {
                                    ty: Type::Int,
                                    optional: false,
                                },
                            },
                            Entry {
                                name: "waiting".into(),
                                missing: true,
                                kind: Kind::Value {
                                    ty: Type::Int,
                                    optional: false,
                                },
                            },
                        ]),
                    },
                ],
            },
            Api {
                name: "Mine".into(),
                anyone: false,
                who: vec!["Participant".into()],
                reason: Some("Låta deltagare anmäla sig och följa sin egen anmälan".into()),
                opens: None,
                body: vec![Entry {
                    name: "entries".into(),
                    missing: false,
                    kind: Kind::List(vec![
                        Entry {
                            name: "course".into(),
                            missing: false,
                            kind: Kind::Value {
                                ty: Type::Text,
                                optional: false,
                            },
                        },
                        Entry {
                            name: "starts".into(),
                            missing: false,
                            kind: Kind::Value {
                                ty: Type::Date,
                                optional: false,
                            },
                        },
                        Entry {
                            name: "courseStatus".into(),
                            missing: false,
                            kind: Kind::Value {
                                ty: Type::Choice(vec![
                                    "Öppen".into(),
                                    "Pågår".into(),
                                    "Avslutad".into(),
                                    "Inställd".into(),
                                ]),
                                optional: false,
                            },
                        },
                        Entry {
                            name: "wish".into(),
                            missing: false,
                            kind: Kind::Value {
                                ty: Type::Text,
                                optional: true,
                            },
                        },
                        Entry {
                            name: "status".into(),
                            missing: false,
                            kind: Kind::Value {
                                ty: Type::Choice(vec![
                                    "Anmäld".into(),
                                    "Genomförd".into(),
                                    "Utebliven".into(),
                                ]),
                                optional: false,
                            },
                        },
                        Entry {
                            name: "placed".into(),
                            missing: false,
                            kind: Kind::Value {
                                ty: Type::Bool,
                                optional: false,
                            },
                        },
                        Entry {
                            name: "waiting".into(),
                            missing: false,
                            kind: Kind::Value {
                                ty: Type::Int,
                                optional: false,
                            },
                        },
                        Entry {
                            name: "cancel".into(),
                            missing: true,
                            kind: Kind::Button {
                                path: "entries.cancel".into(),
                                asks: vec![],
                                removes: true,
                            },
                        },
                    ]),
                }],
            },
            Api {
                name: "Group".into(),
                anyone: false,
                who: vec!["Leader".into()],
                reason: Some("Låta ledaren veta vilka som kommer och notera närvaro".into()),
                opens: None,
                body: vec![Entry {
                    name: "courses".into(),
                    missing: false,
                    kind: Kind::List(vec![
                        Entry {
                            name: "name".into(),
                            missing: false,
                            kind: Kind::Value {
                                ty: Type::Text,
                                optional: false,
                            },
                        },
                        Entry {
                            name: "starts".into(),
                            missing: false,
                            kind: Kind::Value {
                                ty: Type::Date,
                                optional: false,
                            },
                        },
                        Entry {
                            name: "status".into(),
                            missing: false,
                            kind: Kind::Value {
                                ty: Type::Choice(vec![
                                    "Öppen".into(),
                                    "Pågår".into(),
                                    "Avslutad".into(),
                                    "Inställd".into(),
                                ]),
                                optional: false,
                            },
                        },
                        Entry {
                            name: "entries".into(),
                            missing: false,
                            kind: Kind::List(vec![
                                Entry {
                                    name: "owner".into(),
                                    missing: false,
                                    kind: Kind::Value {
                                        ty: Type::Text,
                                        optional: false,
                                    },
                                },
                                Entry {
                                    name: "wish".into(),
                                    missing: false,
                                    kind: Kind::Value {
                                        ty: Type::Text,
                                        optional: true,
                                    },
                                },
                                Entry {
                                    name: "status".into(),
                                    missing: false,
                                    kind: Kind::Value {
                                        ty: Type::Choice(vec![
                                            "Anmäld".into(),
                                            "Genomförd".into(),
                                            "Utebliven".into(),
                                        ]),
                                        optional: false,
                                    },
                                },
                                Entry {
                                    name: "absent".into(),
                                    missing: true,
                                    kind: Kind::Button {
                                        path: "courses.entries.absent".into(),
                                        asks: vec![],
                                        removes: false,
                                    },
                                },
                                Entry {
                                    name: "done".into(),
                                    missing: true,
                                    kind: Kind::Button {
                                        path: "courses.entries.done".into(),
                                        asks: vec![],
                                        removes: false,
                                    },
                                },
                            ]),
                        },
                    ]),
                }],
            },
        ],
    }
}

#[test]
fn module_has_no_imports_and_emits_exact_types() {
    let ts = typescript::module(&sample_schema());

    assert!(
        !ts.lines().any(|l| l.trim_start().starts_with("import ")),
        "module must have no imports"
    );
    assert!(ts.contains(r#"export const APP = "Courses" as const;"#));
    assert!(ts.contains(r#"export const CONTRACT = "c0ffee123456" as const;"#));
    assert!(ts.contains(r#"export type SkimraRole = "Participant" | "Leader" | "Office";"#));

    // Choice union, optional values, missing entries, lists with id, buttons and forms.
    assert!(ts.contains(r#"courseStatus: "Öppen" | "Pågår" | "Avslutad" | "Inställd";"#));
    assert!(ts.contains(r#"status: "Anmäld" | "Genomförd" | "Utebliven";"#));
    assert!(ts.contains("wish: string | null;"));
    assert!(ts.contains("waiting?: number;"));
    assert!(ts.contains("placed: boolean;"));
    assert!(ts.contains("id: number;"));
    assert!(ts.contains("cancel?: SkimraButton<void, true>;"));
    assert!(ts.contains("absent?: SkimraButton<void, false>;"));
    assert!(ts.contains("done?: SkimraButton<void, false>;"));
    assert!(ts.contains(
        "add: SkimraForm<{\n      course: string;\n      wish?: string | null;\n    }>;"
    ));

    // Convenience aliases and runtime action paths.
    assert!(ts.contains(r#"export type Open = Apis["Open"];"#));
    assert!(ts.contains(r#"export type Mine = Apis["Mine"];"#));
    assert!(ts.contains(r#"export type Group = Apis["Group"];"#));
    assert!(ts.contains(r#"path: "entries.cancel", removes: true"#));
    assert!(ts.contains(r#"path: "courses.entries.done", removes: false"#));
    assert!(ts.contains(r#"path: "add", hasFields: true"#));
}

#[test]
fn module_supports_button_asks_and_all_field_types() {
    let schema = Schema {
        app: "Plan".into(),
        space: None,
        contract: "abc".into(),
        roles: vec!["Office".into()],
        apis: vec![Api {
            name: "Board".into(),
            anyone: false,
            who: vec!["Office".into()],
            reason: None,
            opens: None,
            body: vec![
                Entry {
                    name: "resize".into(),
                    missing: false,
                    kind: Kind::Button {
                        path: "resize".into(),
                        removes: false,
                        asks: vec![
                            Field {
                                name: "seats".into(),
                                label: Some("Seats".into()),
                                ty: Type::Int,
                                optional: false,
                            },
                            Field {
                                name: "at".into(),
                                label: None,
                                ty: Type::Time,
                                optional: true,
                            },
                            Field {
                                name: "active".into(),
                                label: None,
                                ty: Type::Bool,
                                optional: false,
                            },
                            Field {
                                name: "kind".into(),
                                label: None,
                                ty: Type::Choice(vec!["A".into(), "B".into()]),
                                optional: false,
                            },
                        ],
                    },
                },
                Entry {
                    name: "ping".into(),
                    missing: false,
                    kind: Kind::Form {
                        path: "ping".into(),
                        fields: vec![],
                    },
                },
            ],
        }],
    };
    let ts = typescript::module(&schema);
    assert!(ts.contains("resize: SkimraButton<{\n      seats: number;\n      at?: string | null;\n      active: boolean;\n      kind: \"A\" | \"B\";\n    }, false>;"));
    assert!(ts.contains("ping: SkimraForm<void>;"));
    assert!(ts.contains(r#"path: "ping", hasFields: false"#));
}

#[test]
fn module_handles_empty_schema() {
    let schema = Schema {
        app: "Empty".into(),
        space: None,
        contract: "000".into(),
        roles: vec![],
        apis: vec![],
    };
    let ts = typescript::module(&schema);
    assert!(ts.contains("export type SkimraRole = never;"));
    assert!(ts.contains("export interface Apis {\n}"));
    assert!(ts.contains("export type ApiName = keyof Apis;"));
    assert!(ts.contains("new Map([\n]);"));
}

#[test]
fn module_escapes_all_text_from_schema_against_injection() {
    let payload = "a\"; console.log(1); //\n</script>${evil}\r\t\\\u{2028}\u{2029}*/";
    let schema = Schema {
        app: payload.into(),
        space: None,
        contract: payload.into(),
        roles: vec![payload.into()],
        apis: vec![
            Api {
                name: payload.into(),
                anyone: true,
                who: vec![],
                reason: Some(payload.into()),
                opens: None,
                body: vec![
                    Entry {
                        name: payload.into(),
                        missing: false,
                        kind: Kind::Value {
                            ty: Type::Choice(vec![payload.into()]),
                            optional: false,
                        },
                    },
                    Entry {
                        name: "__proto__".into(),
                        missing: false,
                        kind: Kind::Button {
                            path: payload.into(),
                            asks: vec![Field {
                                name: payload.into(),
                                label: Some(payload.into()),
                                ty: Type::Choice(vec![payload.into()]),
                                optional: false,
                            }],
                            removes: false,
                        },
                    },
                ],
            },
            // Built-in / keyword names must not shadow globals with top-level `export type`.
            Api {
                name: "Error".into(),
                anyone: false,
                who: vec![],
                reason: None,
                opens: None,
                body: vec![],
            },
            Api {
                name: "SkimraClient".into(),
                anyone: false,
                who: vec![],
                reason: None,
                opens: None,
                body: vec![],
            },
        ],
    };

    let ts = typescript::module(&schema);
    assert!(
        !ts.contains("console.log(1); //\n"),
        "unescaped newline/code leaked"
    );
    assert!(!ts.contains("</script>"), "unescaped </script> leaked");
    assert!(!ts.contains('\u{2028}'), "raw U+2028 leaked");
    assert!(!ts.contains('\u{2029}'), "raw U+2029 leaked");
    assert!(ts.contains(r#"\u003c/script\u003e"#));
    assert!(ts.contains(r#"\u2028\u2029"#));
    assert!(ts.contains(r#""__proto__":"#));
    assert!(!ts.contains("export type Error ="));
    assert!(!ts.contains("export type SkimraClient ="));
}

#[test]
fn cli_api_prints_json_ts_and_checks_file() {
    let dir = temp_dir("cli");
    let skim = dir.join("app.skim");
    fs::write(
        &skim,
        r#"app Demo
roles Member

data Note {
  title: public Text
}

screen Start who Member {
  heading "Notes"
  list Note empty "None" {
    text title
  }
}
"#,
    )
    .expect("write skim");

    let json_out = Command::new(bin())
        .args(["api", skim.to_str().unwrap()])
        .output()
        .expect("run skimra api");
    assert!(
        json_out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&json_out.stderr)
    );
    let json = String::from_utf8(json_out.stdout).expect("utf8");
    assert!(json.contains(r#""app":"Demo""#));
    assert!(json.contains(r#""roles":["Member"]"#));

    let ts_out = Command::new(bin())
        .args(["api", skim.to_str().unwrap(), "--ts"])
        .output()
        .expect("run skimra api --ts");
    assert!(
        ts_out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&ts_out.stderr)
    );
    let ts = String::from_utf8(ts_out.stdout).expect("utf8");
    assert!(ts.contains(r#"export const APP = "Demo" as const;"#));
    assert!(ts.contains("export class SkimraClient"));

    // --check passes when file matches (including CRLF).
    let ts_file = dir.join("api.ts");
    fs::write(&ts_file, ts.replace('\n', "\r\n")).expect("write ts");
    let ok = Command::new(bin())
        .args([
            "api",
            skim.to_str().unwrap(),
            "--ts",
            "--check",
            ts_file.to_str().unwrap(),
        ])
        .output()
        .expect("check matching ts");
    assert!(
        ok.status.success(),
        "expected matching --check to succeed, stderr: {}",
        String::from_utf8_lossy(&ok.stderr)
    );

    // --check fails when file differs.
    fs::write(&ts_file, format!("{ts}\n// stale\n")).expect("write stale ts");
    let bad = Command::new(bin())
        .args([
            "api",
            skim.to_str().unwrap(),
            "--ts",
            "--check",
            ts_file.to_str().unwrap(),
        ])
        .output()
        .expect("check stale ts");
    assert!(!bad.status.success(), "expected stale --check to fail");
    assert!(
        String::from_utf8_lossy(&bad.stderr).contains("does not match"),
        "expected clear mismatch message"
    );

    // JSON --check passes when matching and fails when differing.
    let json_file = dir.join("api.json");
    fs::write(&json_file, &json).expect("write json");
    let json_ok = Command::new(bin())
        .args([
            "api",
            skim.to_str().unwrap(),
            "--check",
            json_file.to_str().unwrap(),
        ])
        .output()
        .expect("check matching json");
    assert!(json_ok.status.success());

    fs::write(&json_file, "{}\n").expect("write wrong json");
    let json_bad = Command::new(bin())
        .args([
            "api",
            skim.to_str().unwrap(),
            "--check",
            json_file.to_str().unwrap(),
        ])
        .output()
        .expect("check wrong json");
    assert!(!json_bad.status.success());

    let _ = fs::remove_dir_all(&dir);
}
