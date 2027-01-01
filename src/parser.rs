use crate::ast::*;
use crate::diag::{Diag, Span};
use crate::lexer::{MAX_DECIMALS, Part, Tok, Token, format_decimal};

type Res<T> = Result<T, Diag>;

const MAX_DEPTH: usize = 100;
const MAX_CHAIN: usize = 500;
/// The languages that runtime/words.js has texts for.
const LANGUAGES: [&str; 2] = ["en", "sv"];
const DESIGNS: [&str; 1] = ["aquilora"];
const RESERVED: [&str; 20] = [
    "true", "false", "not", "and", "or", "let", "if", "else", "return", "remove", "it", "log",
    "mask", "personal", "public", "me", "today", "now", "none", "anyone",
];
/// What a declaration starts with.
const DECLARATIONS: [&str; 11] = [
    "language", "theme", "roles", "space", "terms", "receiver", "purpose", "data", "fn", "screen",
    "api",
];
/// What starts something on a screen that an api does not have.
const SHOWS: [&str; 10] = [
    "heading", "text", "warning", "phone", "email", "map", "open", "print", "export", "history",
];
/// What `places` tells about each record.
const MADE: [&str; 2] = ["placed", "waiting"];

struct Parser<'a> {
    tokens: &'a [Token],
    pos: usize,
    depth: usize,
}

/// Every declaration that cannot be read gives one error, so that all of them can be corrected at once.
pub fn parse(tokens: &[Token]) -> Result<Tree, Vec<Diag>> {
    let mut p = Parser {
        tokens,
        pos: 0,
        depth: 0,
    };
    let (app, label) = p.app().map_err(|d| vec![d])?;
    let mut tree = Tree {
        app,
        label,
        language: None,
        theme: Theme::default(),
        roles: vec![],
        role_labels: vec![],
        invites: vec![],
        space: None,
        terms: None,
        receivers: vec![],
        purposes: vec![],
        data: vec![],
        funcs: vec![],
        screens: vec![],
    };
    let mut theme = false;
    let mut errors: Vec<Diag> = vec![];
    while p.peek() != &Tok::End {
        let start = p.pos;
        if let Err(error) = declaration(&mut p, &mut tree, &mut theme) {
            // An unclosed declaration may fail inside the next one, which then fails in the same place.
            if errors.last().is_none_or(|last| last.span != error.span) {
                errors.push(error);
            }
            p.next_declaration(start);
        }
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    people(&mut tree);
    lines(&mut tree);
    Ok(tree)
}

fn declaration(p: &mut Parser, tree: &mut Tree, theme: &mut bool) -> Res<()> {
    let span = p.span();
    let Tok::Ident(word) = p.peek().clone() else {
        return Err(p.expected(
            "language, theme, roles, space, terms, receiver, purpose, data, fn, screen or api",
        ));
    };
    p.pos += 1;
    match word.as_str() {
        "data" => tree.data.push(p.data()?),
        "fn" => tree.funcs.push(p.func()?),
        "roles" if tree.roles.is_empty() => p.roles(tree)?,
        "language" if tree.language.is_none() => {
            let span = p.span();
            let language = p.text()?;
            if !LANGUAGES.contains(&language.as_str()) {
                return Err(Diag::new(
                    "E014",
                    span,
                    format!("Skimra has no texts in \"{language}\"."),
                    format!("Choose one of: {}.", LANGUAGES.join(", ")),
                ));
            }
            tree.language = Some(language);
        }
        "receiver" => {
            let name = p.name()?;
            let label = p.text()?;
            let fields = p.block(|p| {
                let field = p.name()?;
                p.sym(":")?;
                Ok((field, p.base()?.0))
            })?;
            tree.receivers.push(Receiver {
                name,
                label,
                fields,
            });
        }
        "purpose" => tree.purposes.push(p.purpose()?),
        "screen" | "api" => {
            let api = word == "api";
            let name = p.name()?;
            if api {
                p.no_text("An api")?;
            }
            let label = p.label()?;
            let purpose = if p.eat_word("for") {
                Some(p.name()?)
            } else {
                None
            };
            let mut who = vec![];
            let mut anyone = None;
            if p.eat_word("who") {
                let span = p.span();
                if p.eat_word("anyone") {
                    anyone = Some(span);
                } else {
                    who = p.names()?;
                }
            }
            let body = p.block(if api { Parser::entry } else { Parser::element })?;
            tree.screens.push(Screen {
                api,
                name,
                label,
                purpose,
                who,
                anyone,
                body,
            });
        }
        "theme" if !*theme => {
            *theme = true;
            tree.theme = p.theme()?;
        }
        "space" if tree.space.is_none() => tree.space = Some(p.space()?),
        "terms" if tree.terms.is_none() => tree.terms = Some(p.terms()?),
        "theme" | "roles" | "language" | "space" | "terms" => {
            return Err(Diag::new(
                "E011",
                span,
                format!("{word} is already declared."),
                "Keep everything in one place, so there is one place to read.",
            ));
        }
        _ => {
            p.pos -= 1;
            return Err(p.expected(
                "language, theme, roles, space, terms, receiver, purpose, data, fn, screen or api",
            ));
        }
    }
    Ok(())
}

/// Person is an account, unless the app has data with that name.
fn people(tree: &mut Tree) {
    if tree.data.iter().any(|d| d.name.text == "Person") {
        return;
    }
    let fields = tree.data.iter_mut().flat_map(|d| &mut d.fields);
    let params = tree.funcs.iter_mut().flat_map(|f| {
        let params = f.params.iter_mut().map(|p| &mut p.ty);
        params.chain([&mut f.result])
    });
    for ty in fields.map(|f| &mut f.ty).chain(params) {
        if ty.base == Base::Record("Person".into()) {
            ty.base = Base::Person;
        }
    }
}

/// With `places`, each record also says whether it has a place, and otherwise its number in line.
fn lines(tree: &mut Tree) {
    let labels = match tree.language.as_deref() {
        Some("sv") => ["Har plats", "Nummer i kön"],
        _ => ["Has a place", "Number in line"],
    };
    let bases = [
        (Base::Bool, ExprKind::Bool(false)),
        (Base::Int, ExprKind::Int(0)),
    ];
    for data in &mut tree.data {
        let Some(span) = data.places.as_ref().map(|p| p.span) else {
            continue;
        };
        for ((name, label), (base, kind)) in MADE.iter().zip(labels).zip(bases.clone()) {
            data.fields.push(Field {
                name: Name {
                    text: name.to_string(),
                    span,
                },
                mark: Mark::None,
                ty: Ty {
                    base,
                    personal: false,
                },
                ty_span: span,
                label: Some(label.into()),
                choices: vec![],
                optional: false,
                filter: None,
                default: Some(Expr { kind, span }),
                steps: None,
                made: true,
            });
        }
    }
}

/// Used here for `text "Hello"`, and by the check for a word alone that is no field.
pub fn not_in_api(word: &Name) -> Diag {
    let text = &word.text;
    let (message, hint) = match text.as_str() {
        "list" => (
            "A list in an api needs a name.",
            "Write trips: list Trip { ... }.",
        ),
        "form" => ("A form in an api needs a name.", "Write add: form Trip."),
        "button" => (
            "A button in an api needs a name.",
            "Write cancel: button { ... }.",
        ),
        "heading" | "text" | "warning" | "phone" | "email" | "map" => (
            "An api gives values and shows nothing.",
            "Give the value a name: title: trip.title. The page that uses the api shows it.",
        ),
        "export" => (
            "An api has no downloads.",
            "Put export on a screen, or give the values in a list.",
        ),
        "history" => (
            "An api cannot give the history of a field yet.",
            "Put history on a screen.",
        ),
        "search" => (
            "A list in an api cannot be searched.",
            "Choose the records with where, or put the search on a screen.",
        ),
        "empty" => (
            "A list in an api has no text for when it is empty.",
            "Remove empty and the text. The page that uses the api writes its own.",
        ),
        _ => (
            "An api gives data and has no pages.",
            "Put it on a screen. The page that uses the api has its own links and printing.",
        ),
    };
    Diag::new("E160", word.span, message, hint)
}

/// Whether a word alone in an api was meant as something on a screen.
pub fn shows(word: &str) -> bool {
    SHOWS.contains(&word) || ["list", "form", "button", "search", "empty"].contains(&word)
}

impl Parser<'_> {
    fn app(&mut self) -> Res<(Name, Option<String>)> {
        self.word("app")?;
        Ok((self.name()?, self.label()?))
    }

    /// Goes on after an error, at the next declaration after the one that started at `start`. Its word
    /// must stand first on a line, since a field can have the same name. Otherwise the rest is skipped:
    /// an error too few is better than one that is not there.
    fn next_declaration(&mut self, start: usize) {
        let starts = |t: &Token| {
            t.span.col == 1 && matches!(&t.tok, Tok::Ident(w) if DECLARATIONS.contains(&w.as_str()))
        };
        let rest = &self.tokens[start + 1..];
        self.pos = match rest.iter().position(starts) {
            Some(at) => start + 1 + at,
            None => self.tokens.len() - 1,
        };
    }

    fn peek(&self) -> &Tok {
        &self.tokens[self.pos].tok
    }

    fn span(&self) -> Span {
        self.tokens[self.pos].span
    }

    fn expected(&self, what: &str) -> Diag {
        let found = match self.peek() {
            Tok::End => "the end of the file".into(),
            Tok::Ident(s) => format!("\"{s}\""),
            Tok::Text(_) | Tok::Template(_) => "a text".into(),
            Tok::Date(d) | Tok::Time(d) => d.clone(),
            Tok::Int(n) => n.to_string(),
            Tok::Decimal(v, s) => format_decimal(*v, *s),
            Tok::Sym(s) => format!("\"{s}\""),
        };
        Diag::new(
            "E010",
            self.span(),
            format!("Found {found} but expected {what}."),
            format!("Write {what} here."),
        )
    }

    fn eat(&mut self, symbol: &str) -> bool {
        let hit = matches!(self.peek(), Tok::Sym(s) if *s == symbol);
        self.pos += usize::from(hit);
        hit
    }

    fn sym(&mut self, symbol: &str) -> Res<()> {
        if self.eat(symbol) {
            Ok(())
        } else {
            Err(self.expected(&format!("\"{symbol}\"")))
        }
    }

    fn is_word(&self, word: &str) -> bool {
        matches!(self.peek(), Tok::Ident(s) if s == word)
    }

    fn eat_word(&mut self, word: &str) -> bool {
        let hit = self.is_word(word);
        self.pos += usize::from(hit);
        hit
    }

    fn word(&mut self, word: &str) -> Res<()> {
        if self.eat_word(word) {
            Ok(())
        } else {
            Err(self.expected(&format!("\"{word}\"")))
        }
    }

    fn ident(&mut self, what: &str) -> Res<Name> {
        let Tok::Ident(text) = self.peek().clone() else {
            return Err(self.expected(what));
        };
        let span = self.span();
        self.pos += 1;
        Ok(Name { text, span })
    }

    fn name(&mut self) -> Res<Name> {
        let name = self.ident("a name")?;
        if RESERVED.contains(&name.text.as_str()) {
            return Err(Diag::new(
                "E012",
                name.span,
                format!("\"{}\" is reserved by the language.", name.text),
                "Choose another name.",
            ));
        }
        Ok(name)
    }

    /// `Member, Board invites Member, Board`. A name that is followed by `invites` is the next role,
    /// and not one more that is invited.
    fn roles(&mut self, tree: &mut Tree) -> Res<()> {
        loop {
            let role = self.name()?;
            tree.roles.push(role.clone());
            tree.role_labels.push(self.label()?);
            if !self.eat_word("invites") {
                if self.eat(",") {
                    continue;
                }
                return Ok(());
            }
            let mut invited = vec![self.name()?];
            let another = loop {
                if !self.eat(",") {
                    break false;
                }
                if self.inviter_next() {
                    break true;
                }
                invited.push(self.name()?);
            };
            tree.invites.push((role, invited));
            if !another {
                return Ok(());
            }
        }
    }

    fn inviter_next(&self) -> bool {
        let at = |i: usize| self.tokens.get(self.pos + i).map(|t| &t.tok);
        let after = 1 + usize::from(matches!(at(1), Some(Tok::Text(_))));
        matches!(at(after), Some(Tok::Ident(word)) if word == "invites")
    }

    fn names(&mut self) -> Res<Vec<Name>> {
        let mut names = vec![self.name()?];
        while self.eat(",") {
            names.push(self.name()?);
        }
        Ok(names)
    }

    fn text(&mut self) -> Res<String> {
        let Tok::Text(text) = self.peek().clone() else {
            return Err(self.expected("a text in quotes"));
        };
        self.pos += 1;
        Ok(text)
    }

    fn label(&mut self) -> Res<Option<String>> {
        if matches!(self.peek(), Tok::Text(_)) {
            Ok(Some(self.text()?))
        } else {
            Ok(None)
        }
    }

    fn nested<T>(&mut self, parse: impl FnOnce(&mut Self) -> Res<T>) -> Res<T> {
        if self.depth >= MAX_DEPTH {
            return Err(Diag::new(
                "E013",
                self.span(),
                "The code is nested too deeply.",
                "Move a part into its own function.",
            ));
        }
        self.depth += 1;
        let result = parse(self);
        self.depth -= 1;
        result
    }

    fn block<T>(&mut self, item: fn(&mut Self) -> Res<T>) -> Res<Vec<T>> {
        self.nested(|p| {
            p.sym("{")?;
            let mut items = vec![];
            while !p.eat("}") {
                items.push(item(p)?);
            }
            Ok(items)
        })
    }

    fn ty(&mut self) -> Res<(Ty, Span)> {
        let personal = self.eat_word("personal");
        let (base, span) = self.base()?;
        Ok((Ty { base, personal }, span))
    }

    fn base(&mut self) -> Res<(Base, Span)> {
        let name = self.ident("a type, for example Text")?;
        let base = match name.text.as_str() {
            "Text" => Base::Text,
            "Bool" => Base::Bool,
            "Int" => Base::Int,
            "Date" => Base::Date,
            "Time" => Base::Time,
            "Decimal" => {
                if !self.eat("(") {
                    return Err(Diag::new(
                        "E200",
                        name.span,
                        "Decimal needs the number of decimals, from 1 to 6.",
                        "Write for example Decimal(2).",
                    ));
                }
                let span = self.span();
                let n = match *self.peek() {
                    Tok::Int(n) if (1..=i64::from(MAX_DECIMALS)).contains(&n) => {
                        self.pos += 1;
                        n as u8
                    }
                    _ => {
                        return Err(Diag::new(
                            "E200",
                            span,
                            format!("Decimal needs a whole number from 1 to {MAX_DECIMALS}."),
                            "Write for example Decimal(2).",
                        ));
                    }
                };
                self.sym(")")?;
                Base::Decimal(n)
            }
            "Image" => Base::Image,
            "File" => Base::File,
            _ => Base::Record(name.text),
        };
        Ok((base, name.span))
    }

    fn terms(&mut self) -> Res<Terms> {
        let span = self.span();
        let title = self.text()?;
        let body = self.block(Parser::text)?;
        let empty = |text: &String| text.trim().is_empty();
        if empty(&title) || body.is_empty() || body.iter().any(empty) {
            return Err(Diag::new(
                "E016",
                span,
                "The terms say nothing.",
                "Write a title, and each paragraph as a text in quotes.",
            ));
        }
        Ok(Terms { title, body })
    }

    fn front_text(&mut self) -> Res<String> {
        let span = self.span();
        let text = self.text()?;
        if text.trim().is_empty() {
            return Err(Diag::new(
                "E016",
                span,
                "The front page has empty text.",
                "Write a few words in quotes.",
            ));
        }
        Ok(text)
    }

    fn front(&mut self) -> Res<Front> {
        let title = self.front_text()?;
        self.sym("{")?;
        self.word("text")?;
        let intro = self.front_text()?;
        self.word("create")?;
        let create = self.front_text()?;
        let mut questions = vec![];
        while self.eat_word("question") {
            questions.push((self.front_text()?, self.front_text()?));
        }
        self.sym("}")?;
        Ok(Front {
            title,
            intro,
            create,
            questions,
        })
    }

    fn space(&mut self) -> Res<Space> {
        let data = self.name()?;
        self.word("who")?;
        self.word("anyone")?;
        self.word("as")?;
        let role = self.name()?;
        self.word("keep")?;
        let days_span = self.span();
        let Tok::Int(days) = *self.peek() else {
            return Err(self.expected("the number of days"));
        };
        self.pos += 1;
        self.word("days")?;
        Ok(Space {
            data,
            role,
            days,
            days_span,
            front: if self.eat_word("front") {
                Some(self.front()?)
            } else {
                None
            },
        })
    }

    fn choices(&mut self, word: &str) -> Res<Vec<String>> {
        self.word(word)?;
        self.sym("(")?;
        let mut choices = vec![self.text()?];
        while self.eat(",") {
            choices.push(self.text()?);
        }
        self.sym(")")?;
        Ok(choices)
    }

    fn data(&mut self) -> Res<Data> {
        let name = self.name()?;
        let label = self.label()?;
        let alias = self.alias()?;
        let mut data = Data {
            name,
            label,
            alias,
            shown: None,
            fields: vec![],
            rules: vec![],
            places: None,
            seen: None,
            changed: None,
            receipt: None,
            keep: None,
            stays: None,
        };
        self.sym("{")?;
        while !self.eat("}") {
            // A field can still be called check, unique or shown.
            let next = self.tokens.get(self.pos + 1).map(|t| &t.tok);
            let field = matches!(next, Some(Tok::Sym(":") | Tok::Text(_)));
            if data.shown.is_none()
                && matches!(next, Some(Tok::Template(_)))
                && self.eat_word("shown")
            {
                data.shown = Some(self.expr()?);
            } else if !field && (self.is_word("check") || self.is_word("unique")) {
                data.rules.push(self.rule()?);
            } else if !field && data.places.is_none() && self.is_word("places") {
                data.places = Some(self.places()?);
            } else if matches!(next, Some(Tok::Ident(by)) if by == "by")
                && ((data.seen.is_none() && self.is_word("seen"))
                    || (data.changed.is_none() && self.is_word("changed")))
            {
                let seen = self.is_word("seen");
                self.pos += 2;
                let paths = Some(self.paths()?);
                if seen {
                    data.seen = paths;
                } else {
                    data.changed = paths;
                }
            } else if data.keep.is_none()
                && data.stays.is_none()
                && self.is_word("keep")
                && matches!(next, Some(Tok::Int(_)))
            {
                data.keep = Some(self.keep()?);
            } else if data.keep.is_none()
                && data.stays.is_none()
                && self.is_word("keep")
                && matches!(next, Some(Tok::Ident(until)) if until == "until")
            {
                data.stays = Some(self.stays()?);
            } else if self.is_word("keep") && matches!(next, Some(Tok::Int(_) | Tok::Ident(_))) {
                let twice = data.keep.is_some() || data.stays.is_some();
                return Err(Diag::new(
                    "E010",
                    self.span(),
                    match twice {
                        true => format!("{} already says how long it is kept.", data.name.text),
                        false => "This does not say how long it is kept.".into(),
                    },
                    "Write one of keep 90 days, keep 90 days after a Date in it, or keep until removed \"why\".",
                ));
            } else if data.receipt.is_none()
                && self.is_word("receipt")
                && matches!(next, Some(Tok::Ident(may)) if may == "may")
            {
                data.receipt = Some(self.receipt()?);
            } else {
                data.fields.push(self.field()?);
            }
        }
        Ok(data)
    }

    fn stays(&mut self) -> Res<Stays> {
        let span = self.span();
        self.pos += 2;
        self.word("removed")?;
        let why = self.text()?;
        Ok(Stays { span, why })
    }

    fn keep(&mut self) -> Res<Keep> {
        let span = self.span();
        self.word("keep")?;
        let days_span = self.span();
        let Tok::Int(days) = *self.peek() else {
            return Err(self.expected("the number of days"));
        };
        self.pos += 1;
        self.word("days")?;
        let after = if self.eat_word("after") {
            Some(self.name()?)
        } else {
            None
        };
        Ok(Keep {
            span,
            days,
            days_span,
            after,
        })
    }

    fn receipt(&mut self) -> Res<Receipt> {
        let span = self.span();
        self.pos += 2;
        let mut changes = vec![];
        let cancel = if self.eat_word("change") {
            changes = self.names()?;
            let more = self.eat_word("and");
            if more {
                self.word("cancel")?;
            }
            more
        } else if self.eat_word("cancel") {
            true
        } else if self.eat_word("see") {
            false
        } else {
            return Err(self.expected("see, change or cancel"));
        };
        Ok(Receipt {
            span,
            changes,
            cancel,
        })
    }

    /// Names with a comma between, some of them through links: `owner, team.leader, Board`.
    fn paths(&mut self) -> Res<Vec<Path>> {
        let mut paths = vec![];
        loop {
            let mut path = vec![self.name()?];
            while self.eat(".") {
                path.push(self.name()?);
            }
            paths.push(path);
            if !self.eat(",") {
                return Ok(paths);
            }
        }
    }

    fn alias(&mut self) -> Res<Option<Name>> {
        if self.eat_word("as") {
            Ok(Some(self.name()?))
        } else {
            Ok(None)
        }
    }

    fn rule(&mut self) -> Res<Rule> {
        let span = self.span();
        let kind = if self.eat_word("unique") {
            let names = self.names()?;
            let filter = if self.eat_word("where") {
                Some(self.expr()?)
            } else {
                None
            };
            RuleKind::Unique(names, filter)
        } else {
            self.word("check")?;
            RuleKind::Check(self.expr()?)
        };
        let message = self.text()?;
        Ok(Rule {
            span,
            kind,
            message,
        })
    }

    fn places(&mut self) -> Res<Places> {
        let span = self.span();
        self.word("places")?;
        Ok(Places {
            span,
            limit: self.expr()?,
            each: if self.eat_word("for") {
                self.word("each")?;
                self.names()?
            } else {
                vec![]
            },
            filter: if self.eat_word("where") {
                Some(self.expr()?)
            } else {
                None
            },
        })
    }

    fn value(&mut self) -> Res<Value> {
        let span = self.span();
        Ok((self.text()?, span))
    }

    fn steps(&mut self) -> Res<Option<Steps>> {
        let span = self.span();
        let next = self.tokens.get(self.pos + 1).map(|t| &t.tok);
        // The next field can still be called steps.
        if !matches!(next, Some(Tok::Sym("{"))) || !self.eat_word("steps") {
            return Ok(None);
        }
        let all = self.block(|p| {
            let from = p.value()?;
            p.word("to")?;
            let mut to = vec![p.value()?];
            while p.eat(",") {
                to.push(p.value()?);
            }
            Ok((from, to))
        })?;
        Ok(Some(Steps { span, all }))
    }

    fn field(&mut self) -> Res<Field> {
        let p = self;
        let name = p.name()?;
        let label = p.label()?;
        p.sym(":")?;
        let public = p.eat_word("public");
        let personal = p.eat_word("personal");
        let optional = p.eat_word("optional");
        if optional && (p.is_word("public") || p.is_word("personal")) {
            return Err(p.expected("the type, because public and personal come before optional"));
        }
        let start = p.span();
        let (base, ty_span, choices) = if p.is_word("Choice") {
            (Base::Text, start, p.choices("Choice")?)
        } else if p.is_word("Choices") {
            (Base::Choices, start, p.choices("Choices")?)
        } else {
            let (base, span) = p.base()?;
            (base, span, vec![])
        };
        let ty = Ty { base, personal };
        let mark = match (public, ty.personal) {
            (true, true) => {
                return Err(Diag::new(
                    "E015",
                    ty_span,
                    "The field is both public and personal.",
                    "Keep the one that is right.",
                ));
            }
            (true, false) => Mark::Public,
            (false, true) => Mark::Personal,
            (false, false) => Mark::None,
        };
        let filter = if p.eat_word("where") {
            Some(p.expr()?)
        } else {
            None
        };
        let default = if p.eat("=") { Some(p.expr()?) } else { None };
        let steps = p.steps()?;
        Ok(Field {
            name,
            mark,
            ty,
            ty_span,
            label,
            choices,
            optional,
            filter,
            default,
            steps,
            made: false,
        })
    }

    fn func(&mut self) -> Res<Func> {
        let name = self.name()?;
        if ["count", "sum", "least", "most", "average"].contains(&name.text.as_str()) {
            return Err(Diag::new(
                "E012",
                name.span,
                format!("The language already has a function called {}.", name.text),
                "Choose another name.",
            ));
        }
        self.sym("(")?;
        let mut params = vec![];
        while !self.eat(")") {
            if !params.is_empty() {
                self.sym(",")?;
            }
            let name = self.name()?;
            self.sym(":")?;
            let (ty, ty_span) = self.ty()?;
            params.push(Param { name, ty, ty_span });
        }
        let result = if self.eat("->") {
            self.ty()?.0
        } else {
            Ty {
                base: Base::Nothing,
                personal: false,
            }
        };
        let logs = self.eat_word("uses");
        if logs {
            self.word("log")?;
        }
        let body = self.block(Parser::stmt)?;
        Ok(Func {
            name,
            params,
            result,
            logs,
            body,
        })
    }

    fn purpose(&mut self) -> Res<Purpose> {
        let mut purpose = Purpose {
            name: self.name()?,
            reason: String::new(),
            basis: None,
            uses: vec![],
            to: vec![],
            who: vec![],
            open: None,
        };
        self.sym("{")?;
        while !self.eat("}") {
            if self.eat_word("reason") {
                purpose.reason = self.text()?;
            } else if self.eat_word("basis") {
                purpose.basis = Some(self.text()?);
            } else if self.eat_word("uses") {
                loop {
                    let data = self.name()?;
                    self.sym(".")?;
                    let mut field = self.name()?;
                    // Who took the steps of a field: Fault.status.person.
                    if self.eat(".") {
                        self.word("person")?;
                        field.text += ".person";
                    }
                    purpose.uses.push((data, field));
                    if !self.eat(",") {
                        break;
                    }
                }
            } else if self.eat_word("who") {
                purpose.who = self.names()?;
            } else if self.eat_word("open") {
                self.word("for")?;
                let span = self.span();
                let Tok::Int(hours) = *self.peek() else {
                    return Err(self.expected("the number of hours"));
                };
                self.pos += 1;
                self.word("hours")?;
                purpose.open = Some((hours, span));
            } else if self.eat_word("to") {
                purpose
                    .to
                    .push(self.ident("a destination, for example log")?);
            } else {
                return Err(self.expected("reason, basis, uses, who, open or to"));
            }
        }
        Ok(purpose)
    }

    fn theme(&mut self) -> Res<Theme> {
        let mut theme = Theme::default();
        self.sym("{")?;
        while !self.eat("}") {
            if self.eat_word("color") {
                let span = self.span();
                let color = self.text()?;
                let hex = color.strip_prefix('#').unwrap_or("");
                if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
                    return Err(Diag::new(
                        "E014",
                        span,
                        "The color cannot be read.",
                        "Write six hex digits, for example \"#0f766e\".",
                    ));
                }
                theme.color = Some(color);
            } else if self.eat_word("font") {
                if !["sans", "serif", "mono"].iter().any(|f| self.is_word(f)) {
                    return Err(self.expected("sans, serif or mono"));
                }
                theme.font = Some(self.ident("a font")?.text);
            } else if self.eat_word("density") {
                theme.compact = self.eat_word("compact");
                if !theme.compact && !self.eat_word("normal") {
                    return Err(self.expected("normal or compact"));
                }
            } else if self.eat_word("design") {
                if !DESIGNS.iter().any(|d| self.is_word(d)) {
                    return Err(self.expected(&DESIGNS.join(" or ")));
                }
                theme.design = Some(self.ident("a design")?.text);
            } else {
                return Err(self.expected("design, color, font or density"));
            }
        }
        Ok(theme)
    }

    fn if_<T>(&mut self, item: fn(&mut Self) -> Res<T>) -> Res<If<T>> {
        let span = self.span();
        self.word("if")?;
        let cond = self.expr()?;
        let then = self.block(item)?;
        let other = if !self.eat_word("else") {
            None
        } else if self.is_word("if") {
            Some(vec![self.nested(item)?])
        } else {
            Some(self.block(item)?)
        };
        Ok(If {
            span,
            cond,
            then,
            other,
        })
    }

    fn element(&mut self) -> Res<Element> {
        if self.is_word("if") {
            return Ok(Element::If(self.if_(Parser::element)?));
        }
        let span = self.span();
        if self.eat_word("heading") {
            Ok(Element::Heading(self.expr()?))
        } else if self.eat_word("text") {
            Ok(Element::Text(self.expr()?))
        } else if self.eat_word("warning") {
            Ok(Element::Warning(self.expr()?))
        } else if self.eat_word("phone") {
            Ok(Element::Link("phone", self.expr()?))
        } else if self.eat_word("email") {
            Ok(Element::Link("email", self.expr()?))
        } else if self.eat_word("map") {
            Ok(Element::Link("map", self.expr()?))
        } else if self.eat_word("image") {
            Ok(Element::File(true, self.expr()?))
        } else if self.eat_word("file") {
            Ok(Element::File(false, self.expr()?))
        } else if self.eat_word("open") {
            Ok(Element::Open(self.name()?, self.expr()?))
        } else if self.eat_word("print") {
            Ok(Element::Print(self.label()?, span))
        } else if self.eat_word("history") {
            let field = self.name()?;
            let person = self.eat_word("with");
            if person {
                self.word("person")?;
            }
            Ok(Element::History {
                span,
                field,
                person,
            })
        } else if self.eat_word("export") {
            let export = Export {
                span,
                data: self.name()?,
                alias: self.alias()?,
                filter: if self.eat_word("where") {
                    Some(self.expr()?)
                } else {
                    None
                },
                order: self.order()?,
                label: self.label()?,
                who: if self.eat_word("who") {
                    self.names()?
                } else {
                    vec![]
                },
                columns: {
                    self.sym("{")?;
                    self.paths()?
                },
            };
            self.sym("}")?;
            Ok(Element::Export(export))
        } else if self.eat_word("form") {
            let data = self.name()?;
            let label = self.label()?;
            Ok(Element::Form { data, label })
        } else if self.eat_word("button") {
            let label = self.expr()?;
            self.button(span, label)
        } else if self.eat_word("let") {
            self.let_()
        } else if self.eat_word("list") {
            self.list(false)
        } else {
            Err(self.expected(
                "heading, text, warning, phone, email, map, image, file, open, print, export, history, list, form, button, let or if",
            ))
        }
    }

    /// What follows the text of a button.
    fn button(&mut self, span: Span, label: Expr) -> Res<Element> {
        let asks = if self.eat_word("asks") {
            self.names()?
        } else {
            vec![]
        };
        let who = if self.eat_word("who") {
            self.names()?
        } else {
            vec![]
        };
        // A button that only asks needs no code.
        let body = if !asks.is_empty() && !matches!(self.peek(), Tok::Sym("{")) {
            vec![]
        } else {
            self.block(Parser::stmt)?
        };
        Ok(Element::Button {
            span,
            label,
            asks,
            who,
            body,
        })
    }

    fn let_(&mut self) -> Res<Element> {
        let name = self.name()?;
        self.sym("=")?;
        Ok(Element::Let(name, self.expr()?))
    }

    fn list(&mut self, api: bool) -> Res<Element> {
        let data = self.name()?;
        let alias = self.alias()?;
        let filter = if self.eat_word("where") {
            Some(self.expr()?)
        } else {
            None
        };
        self.not_here(api, "search")?;
        let search = if self.eat_word("search") {
            self.paths()?
        } else {
            vec![]
        };
        let order = self.order()?;
        self.not_here(api, "empty")?;
        let empty = if self.eat_word("empty") {
            Some(self.text()?)
        } else {
            None
        };
        let body = self.block(if api { Parser::entry } else { Parser::element })?;
        Ok(Element::List(List {
            data,
            alias,
            filter,
            search,
            order,
            empty,
            body,
        }))
    }

    fn not_here(&mut self, api: bool, word: &str) -> Res<()> {
        if api && self.is_word(word) {
            return Err(not_in_api(&self.ident(word)?));
        }
        Ok(())
    }

    /// Something that an api gives: `name: value`, or a field alone.
    fn entry(&mut self) -> Res<Element> {
        if self.is_word("if") {
            return Ok(Element::If(self.if_(Parser::entry)?));
        }
        if self.eat_word("let") {
            return self.let_();
        }
        let next = self.tokens.get(self.pos + 1).map(|t| &t.tok);
        let named = matches!(next, Some(Tok::Sym(":")));
        // These are values that need no other name.
        let known = ["me", "today", "now"].iter().any(|w| self.is_word(w));
        let name = if known && !named {
            self.ident("a name")?
        } else {
            self.name()?
        };
        if !self.eat(":") {
            self.on_a_screen(&name)?;
            let value = Expr {
                kind: ExprKind::Name(name.text.clone()),
                span: name.span,
            };
            return Ok(Element::Named(name, Box::new(Element::Text(value))));
        }
        let span = self.span();
        let next = self.tokens.get(self.pos + 1).map(|t| &t.tok);
        // Otherwise it is a field with that name.
        let opens = matches!(
            next,
            Some(Tok::Ident(_) | Tok::Sym("{") | Tok::Text(_) | Tok::Template(_))
        );
        let element = if opens && self.eat_word("image") {
            Element::File(true, self.expr()?)
        } else if opens && self.eat_word("file") {
            Element::File(false, self.expr()?)
        } else if opens && self.eat_word("list") {
            self.list(true)?
        } else if opens && self.eat_word("form") {
            let data = self.name()?;
            self.no_text("A form in an api")?;
            Element::Form { data, label: None }
        } else if opens && self.eat_word("button") {
            self.no_text("A button in an api")?;
            let kind = ExprKind::Text(name.text.clone());
            self.button(span, Expr { kind, span })?
        } else {
            Element::Text(self.expr()?)
        };
        Ok(Element::Named(name, Box::new(element)))
    }

    /// `text "Hello"` and `list Trip { }` in an api, where a field alone could also be called text.
    fn on_a_screen(&self, word: &Name) -> Res<()> {
        let named = ["list", "form", "button"].contains(&word.text.as_str());
        let known = named || SHOWS.contains(&word.text.as_str());
        let text = match self.peek() {
            Tok::Text(_) | Tok::Template(_) => true,
            Tok::Ident(next) => next.starts_with(char::is_uppercase),
            Tok::Sym(symbol) => named && *symbol == "{",
            _ => false,
        };
        if known && text {
            return Err(not_in_api(word));
        }
        Ok(())
    }

    /// The page that uses an api has its own texts.
    fn no_text(&self, what: &str) -> Res<()> {
        if !matches!(self.peek(), Tok::Text(_) | Tok::Template(_)) {
            return Ok(());
        }
        Err(Diag::new(
            "E160",
            self.span(),
            format!("{what} has no text."),
            "Remove the text. The page that uses the api writes its own.",
        ))
    }

    fn order(&mut self) -> Res<Vec<(Name, bool)>> {
        let mut order = vec![];
        if self.eat_word("by") {
            loop {
                let field = self.name()?;
                order.push((field, self.eat_word("down")));
                if !self.eat(",") {
                    break;
                }
            }
        }
        Ok(order)
    }

    fn stmt(&mut self) -> Res<Stmt> {
        let span = self.span();
        if self.is_word("if") {
            return Ok(Stmt::If(self.if_(Parser::stmt)?));
        }
        if self.eat_word("let") {
            let name = self.name()?;
            self.sym("=")?;
            return Ok(Stmt::Let(name, self.expr()?));
        }
        if self.eat_word("remove") {
            return Ok(if self.names_data() {
                Stmt::RemoveAll(self.many()?)
            } else {
                Stmt::Remove(span)
            });
        }
        let next = self.tokens.get(self.pos + 1).map(|t| &t.tok);
        if matches!(next, Some(Tok::Ident(_))) {
            if self.eat_word("change") {
                return Ok(Stmt::Change(self.many()?, self.block(Parser::stmt)?));
            }
            if self.eat_word("send") {
                let receiver = self.name()?;
                let values = self.block(|p| {
                    let name = p.name()?;
                    p.sym(":")?;
                    Ok((name, p.expr()?))
                })?;
                return Ok(Stmt::Send(receiver, values));
            }
            if self.eat_word("add") {
                let data = self.name()?;
                let values = self.block(|p| {
                    let name = p.name()?;
                    p.sym("=")?;
                    Ok((name, p.expr()?))
                })?;
                return Ok(Stmt::Add { span, data, values });
            }
        }
        if self.eat_word("return") {
            let value = if matches!(self.peek(), Tok::Sym("}")) {
                None
            } else {
                Some(self.expr()?)
            };
            return Ok(Stmt::Return(span, value));
        }
        let name = self.ident("a statement")?;
        if self.eat("=") {
            return Ok(Stmt::Assign(name, self.expr()?));
        }
        if !matches!(self.peek(), Tok::Sym("(")) {
            return Err(self.expected("\"=\" or \"(\""));
        }
        self.pos -= 1;
        let call = self.primary()?;
        if !matches!(call.kind, ExprKind::Call(..)) {
            return Err(Diag::new(
                "S013",
                name.span,
                "The result is not used.",
                "Remove the line.",
            ));
        }
        Ok(Stmt::Call(call))
    }

    /// After `remove`: the name of a data declaration, or the start of the next line.
    fn names_data(&self) -> bool {
        let Tok::Ident(word) = self.peek() else {
            return false;
        };
        let next = self.tokens.get(self.pos + 1).map(|t| &t.tok);
        !RESERVED.contains(&word.as_str())
            && !["add", "change", "send"].contains(&word.as_str())
            && !matches!(next, Some(Tok::Sym("=" | "(")))
    }

    fn many(&mut self) -> Res<Many> {
        let data = self.name()?;
        let alias = self.alias()?;
        let filter = if self.eat_word("where") {
            Some(self.expr()?)
        } else {
            None
        };
        Ok(Many {
            data,
            alias,
            filter,
        })
    }

    fn expr(&mut self) -> Res<Expr> {
        self.nested(|p| p.binary(0))
    }

    fn operator(&self) -> Option<(Op, u8)> {
        Some(match self.peek() {
            Tok::Ident(w) if w == "or" => (Op::Or, 1),
            Tok::Ident(w) if w == "and" => (Op::And, 2),
            Tok::Ident(w) if w == "has" => (Op::Has, 4),
            Tok::Sym("==") => (Op::Eq, 4),
            Tok::Sym("!=") => (Op::Ne, 4),
            Tok::Sym("<") => (Op::Lt, 4),
            Tok::Sym("<=") => (Op::Le, 4),
            Tok::Sym(">") => (Op::Gt, 4),
            Tok::Sym(">=") => (Op::Ge, 4),
            Tok::Sym("+") => (Op::Add, 5),
            Tok::Sym("-") => (Op::Sub, 5),
            Tok::Sym("*") => (Op::Mul, 6),
            Tok::Sym("/") => (Op::Div, 6),
            Tok::Sym("%") => (Op::Rem, 6),
            _ => return None,
        })
    }

    fn binary(&mut self, min: u8) -> Res<Expr> {
        // `not` binds weaker than comparisons: not a == b is not (a == b).
        let mut left = if self.is_word("not") && min <= 3 {
            let span = self.span();
            self.pos += 1;
            let inner = self.nested(|p| p.binary(3))?;
            Expr {
                kind: ExprKind::Not(Box::new(inner)),
                span,
            }
        } else {
            self.unary()?
        };
        let mut chain = 0;
        while let Some((op, power)) = self.operator() {
            if power < min {
                break;
            }
            chain += 1;
            if chain > MAX_CHAIN {
                return Err(Diag::new(
                    "E013",
                    self.span(),
                    "The expression is too long.",
                    "Split it with let.",
                ));
            }
            let span = self.span();
            self.pos += 1;
            let right = self.nested(|p| p.binary(power + 1))?;
            let kind = if matches!(op, Op::Div | Op::Rem) && self.eat_word("else") {
                let other = self.nested(|p| p.binary(power + 1))?;
                ExprKind::Share(op, Box::new(left), Box::new(right), Box::new(other))
            } else {
                ExprKind::Bin(op, Box::new(left), Box::new(right))
            };
            left = Expr { kind, span };
        }
        Ok(left)
    }

    fn unary(&mut self) -> Res<Expr> {
        let span = self.span();
        if self.eat("-") {
            let inner = self.nested(Parser::unary)?;
            return Ok(Expr {
                kind: ExprKind::Neg(Box::new(inner)),
                span,
            });
        }
        let mut expr = self.primary()?;
        while self.eat(".") {
            let field = self.ident("a field name")?;
            let span = field.span;
            expr = Expr {
                kind: ExprKind::Field(Box::new(expr), field),
                span,
            };
        }
        Ok(expr)
    }

    fn fold(&mut self, word: &str, span: Span) -> Res<Expr> {
        let kind = match word {
            "count" => FoldKind::Count,
            "sum" => FoldKind::Sum,
            "least" => FoldKind::Least,
            "most" => FoldKind::Most,
            "average" => FoldKind::Average,
            _ => unreachable!(),
        };
        let (data, value) = if kind != FoldKind::Count {
            let value = self.expr()?;
            let Some(data) = first_name(&value) else {
                return Err(Diag::new(
                    "E010",
                    value.span,
                    format!("{word} does not say what to read."),
                    format!("Write the name of the data first, for example {word}(Sale.amount)."),
                ));
            };
            (data, Some(Box::new(value)))
        } else {
            (self.name()?, None)
        };
        let filter = if self.eat_word("where") {
            Some(Box::new(self.expr()?))
        } else {
            None
        };
        self.sym(")")?;
        let other = if matches!(kind, FoldKind::Least | FoldKind::Most | FoldKind::Average) {
            if !self.eat_word("else") {
                return Err(Diag::new(
                    "E206",
                    span,
                    format!("{word} needs else for when there are no records."),
                    format!("Write for example {word}(Bid.amount) else 0."),
                ));
            }
            Some(Box::new(self.nested(Parser::unary)?))
        } else {
            None
        };
        Ok(Expr {
            kind: ExprKind::Fold {
                kind,
                data,
                value,
                filter,
                other,
            },
            span,
        })
    }

    fn primary(&mut self) -> Res<Expr> {
        let span = self.span();
        let kind = match self.peek().clone() {
            Tok::Text(t) => ExprKind::Text(t),
            Tok::Int(n) => ExprKind::Int(n),
            Tok::Decimal(v, s) => ExprKind::Decimal(v, s),
            Tok::Date(d) => ExprKind::Date(d),
            Tok::Time(t) => ExprKind::Time(t),
            Tok::Template(parts) => {
                let read = |part| match part {
                    Part::Text(text) => Ok(Expr {
                        kind: ExprKind::Text(text),
                        span,
                    }),
                    Part::Code(tokens) => {
                        let mut inner = Parser {
                            tokens: &tokens,
                            pos: 0,
                            depth: self.depth,
                        };
                        let value = inner.expr()?;
                        match inner.peek() {
                            Tok::End => Ok(value),
                            _ => Err(inner.expected("\"}\"")),
                        }
                    }
                };
                ExprKind::Join(parts.into_iter().map(read).collect::<Res<_>>()?)
            }
            Tok::Ident(w) if w == "true" || w == "false" => ExprKind::Bool(w == "true"),
            Tok::Ident(text) => {
                self.pos += 1;
                if !self.eat("(") {
                    return Ok(Expr {
                        kind: ExprKind::Name(text),
                        span,
                    });
                }
                if ["count", "sum", "least", "most", "average"].contains(&text.as_str()) {
                    return self.fold(&text, span);
                }
                let mut args = vec![];
                while !self.eat(")") {
                    if !args.is_empty() {
                        self.sym(",")?;
                    }
                    args.push(self.expr()?);
                }
                return Ok(Expr {
                    kind: ExprKind::Call(Name { text, span }, args),
                    span,
                });
            }
            Tok::Sym("(") => {
                self.pos += 1;
                let inner = self.expr()?;
                self.sym(")")?;
                return Ok(inner);
            }
            _ => return Err(self.expected("a value")),
        };
        self.pos += 1;
        Ok(Expr { kind, span })
    }
}

/// The leftmost name, which says what a sum is about.
fn first_name(expr: &Expr) -> Option<Name> {
    match &expr.kind {
        ExprKind::Name(text) => Some(Name {
            text: text.clone(),
            span: expr.span,
        }),
        ExprKind::Field(inner, _) | ExprKind::Neg(inner) => first_name(inner),
        ExprKind::Bin(_, left, right) | ExprKind::Share(_, left, right, _) => {
            first_name(left).or_else(|| first_name(right))
        }
        ExprKind::Call(_, args) => args.iter().find_map(first_name),
        _ => None,
    }
}
