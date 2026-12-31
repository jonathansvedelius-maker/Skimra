//! What an app gives to a page of its own, for whoever writes that page. docs/api.md is the agreement.
use std::collections::HashMap;

use crate::ast::Base;
use crate::diag::quote;
use crate::ir;

/// Everything in all the apis of an app.
#[derive(Debug, Clone, Default)]
pub struct Schema {
    pub app: String,
    /// A fingerprint of the rest, so that a page can tell that it was built for something else.
    pub contract: String,
    pub roles: Vec<String>,
    pub apis: Vec<Api>,
    pub space: Option<Space>,
}

/// What a page needs to start a space: what the front page asks for.
#[derive(Debug, Clone)]
pub struct Space {
    /// How many days it is kept after its last change.
    pub days: i64,
    pub fields: Vec<Field>,
}

#[derive(Debug, Clone)]
pub struct Api {
    pub name: String,
    /// Can be read without logging in.
    pub anyone: bool,
    pub who: Vec<String>,
    /// Why the data is used, for people to read.
    pub reason: Option<String>,
    /// The purpose that has to be opened first, and for how many hours it then is.
    pub opens: Option<(String, u32)>,
    pub body: Vec<Entry>,
}

#[derive(Debug, Clone)]
pub struct Entry {
    pub name: String,
    /// It stands in an `if`, or only some roles have it.
    pub missing: bool,
    pub kind: Kind,
}

#[derive(Debug, Clone)]
pub enum Kind {
    Value {
        ty: Type,
        optional: bool,
    },
    List(Vec<Entry>),
    /// `path` is what `do` holds: the names on the way, with dots.
    Button {
        path: String,
        asks: Vec<Field>,
        removes: bool,
    },
    Form {
        path: String,
        fields: Vec<Field>,
    },
}

#[derive(Debug, Clone)]
pub enum Type {
    Text,
    Int,
    Decimal(u8),
    Bool,
    Date,
    Time,
    Image,
    File,
    Choice(Vec<String>),
    Choices(Vec<String>),
    /// Only in a field that is filled in: the number of a record or a person, as a text.
    Record,
}

/// Something that is filled in.
#[derive(Debug, Clone)]
pub struct Field {
    pub name: String,
    pub label: Option<String>,
    pub ty: Type,
    pub optional: bool,
}

/// Everything that the apis of a checked app give, and what can be done through them.
pub fn schema(program: &ir::Program) -> Schema {
    let purposes = &program.contract.purposes;
    let reasons: HashMap<_, _> = purposes
        .iter()
        .flat_map(|p| p.screens.iter().map(move |s| (s, &p.reason)))
        .collect();
    let opens = |api: &ir::Screen| {
        let purpose = purposes
            .iter()
            .find(|p| Some(&p.name) == api.purpose.as_ref())?;
        Some((purpose.name.clone(), purpose.open?))
    };
    let apis = program.screens.iter().filter(|s| s.api).map(|api| Api {
        name: api.name.clone(),
        anyone: api.anyone,
        who: if api.anyone { vec![] } else { api.who.clone() },
        reason: reasons.get(&api.name).map(|r| r.to_string()),
        opens: opens(api),
        body: entries(program, &api.body, None, "", false),
    });
    let mut schema = Schema {
        app: program.app.clone(),
        contract: String::new(),
        roles: program.roles.clone(),
        apis: apis.collect(),
        space: program.space.as_ref().map(|space| {
            let data = program.data.iter().find(|d| d.name == space.data);
            Space {
                days: space.days,
                fields: data.map_or(vec![], |d| d.sent().map(field).collect()),
            }
        }),
    };
    schema.contract = fingerprint(&schema.json());
    schema
}

/// `data` is the list around, and `way` the names on the way there.
fn entries(
    program: &ir::Program,
    nodes: &[ir::Node],
    data: Option<&ir::Data>,
    way: &str,
    missing: bool,
) -> Vec<Entry> {
    let find = |name: &str| program.data.iter().find(|d| d.name == name);
    let mut found = vec![];
    for node in nodes {
        let (name, inner) = match node {
            ir::Node::If(_, then, other) => {
                for side in [then, other] {
                    found.extend(entries(program, side, data, way, true));
                }
                continue;
            }
            ir::Node::Named(name, inner) => (name, &**inner),
            _ => continue,
        };
        let path = if way.is_empty() {
            name.clone()
        } else {
            format!("{way}.{name}")
        };
        let mut some = false;
        let kind = match inner {
            ir::Node::File(image, _, _, _, optional) => Kind::Value {
                ty: if *image { Type::Image } else { Type::File },
                optional: *optional,
            },
            ir::Node::Value(_, ty, empty, linked) => Kind::Value {
                ty: ty.clone(),
                optional: *empty || *linked,
            },
            ir::Node::List { data, body, .. } => {
                Kind::List(entries(program, body, find(data), &path, false))
            }
            ir::Node::Form { data, .. } => Kind::Form {
                path,
                fields: find(data).map_or(vec![], |d| d.sent().map(field).collect()),
            },
            ir::Node::Button(_, id, asks) => {
                let action = &program.actions[*id];
                some = !action.who.is_empty();
                let asked = asks
                    .iter()
                    .filter_map(|name| data?.fields.iter().find(|f| f.name == *name));
                Kind::Button {
                    path,
                    asks: asked.map(field).collect(),
                    removes: action.removes,
                }
            }
            _ => continue,
        };
        found.push(Entry {
            name: name.clone(),
            missing: missing || some,
            kind,
        });
    }
    found
}

fn field(field: &ir::Field) -> Field {
    Field {
        name: field.name.clone(),
        label: field.label.clone(),
        ty: match field.base {
            Base::Int => Type::Int,
            Base::Decimal(n) => Type::Decimal(n),
            Base::Bool => Type::Bool,
            Base::Date => Type::Date,
            Base::Time => Type::Time,
            Base::Choices => Type::Choices(field.choices.clone()),
            Base::Image => Type::Image,
            Base::File => Type::File,
            Base::Record(_) | Base::Person => Type::Record,
            _ if !field.choices.is_empty() => Type::Choice(field.choices.clone()),
            _ => Type::Text,
        },
        optional: field.optional,
    }
}

/// FNV-1a. It only tells two versions apart and protects nothing, and it has to be the same in every build.
fn fingerprint(text: &str) -> String {
    let step = |hash: u64, byte: u8| (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
    let hash = text.bytes().fold(0xcbf2_9ce4_8422_2325, step);
    format!("{hash:016x}")
}

impl Schema {
    pub fn json(&self) -> String {
        // Only an app with space says it, so that the fingerprint of the others stays as it was.
        let space = self.space.as_ref().map_or(String::new(), |space| {
            let fields = array(&space.fields, Field::json);
            format!(r#","space":{{"days":{},"fields":{fields}}}"#, space.days)
        });
        format!(
            r#"{{"app":{},"contract":{},"roles":{},"apis":{}{space}}}"#,
            quote(&self.app),
            quote(&self.contract),
            array(&self.roles, |r| quote(r)),
            array(&self.apis, Api::json)
        )
    }
}

impl Api {
    fn json(&self) -> String {
        // Said only when it is there, so that the fingerprint of the others stays as it was.
        let opens = self.opens.as_ref().map_or(String::new(), |(name, hours)| {
            format!(r#""opens":{{"purpose":{},"hours":{hours}}},"#, quote(name))
        });
        format!(
            r#"{{"name":{},"anyone":{},"who":{},"reason":{},{opens}"body":{}}}"#,
            quote(&self.name),
            self.anyone,
            array(&self.who, |r| quote(r)),
            maybe(&self.reason),
            array(&self.body, Entry::json)
        )
    }
}

impl Entry {
    fn json(&self) -> String {
        let rest = match &self.kind {
            Kind::Value { ty, optional } => {
                format!(r#""kind":"value",{},"optional":{optional}"#, ty.json())
            }
            Kind::List(body) => format!(r#""kind":"list","body":{}"#, array(body, Entry::json)),
            Kind::Button {
                path,
                asks,
                removes,
            } => format!(
                r#""kind":"button","path":{},"asks":{},"removes":{removes}"#,
                quote(path),
                array(asks, Field::json)
            ),
            Kind::Form { path, fields } => format!(
                r#""kind":"form","path":{},"fields":{}"#,
                quote(path),
                array(fields, Field::json)
            ),
        };
        let (name, missing) = (quote(&self.name), self.missing);
        format!(r#"{{"name":{name},"missing":{missing},{rest}}}"#)
    }
}

impl Type {
    fn json(&self) -> String {
        let name = match self {
            Type::Text => "Text",
            Type::Int => "Int",
            Type::Decimal(n) => return format!(r#""type":"Decimal","decimals":{n}"#),
            Type::Bool => "Bool",
            Type::Date => "Date",
            Type::Time => "Time",
            Type::Image => "Image",
            Type::File => "File",
            Type::Record => "Record",
            Type::Choice(choices) => {
                return format!(
                    r#""type":"Choice","choices":{}"#,
                    array(choices, |c| quote(c))
                );
            }
            Type::Choices(choices) => {
                return format!(
                    r#""type":"Choices","choices":{}"#,
                    array(choices, |c| quote(c))
                );
            }
        };
        format!(r#""type":"{name}""#)
    }
}

impl Field {
    fn json(&self) -> String {
        format!(
            r#"{{"name":{},"label":{},{},"optional":{}}}"#,
            quote(&self.name),
            maybe(&self.label),
            self.ty.json(),
            self.optional
        )
    }
}

fn array<T>(items: &[T], json: impl Fn(&T) -> String) -> String {
    let items: Vec<_> = items.iter().map(json).collect();
    format!("[{}]", items.join(","))
}

fn maybe(text: &Option<String>) -> String {
    text.as_deref().map_or("null".into(), quote)
}
