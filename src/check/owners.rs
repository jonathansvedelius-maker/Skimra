//! Whose record it is, and what the code has to say before somebody may see or change it.
//!
//! The data says who: `seen by owner, team.leader, Board`. Everything in it that is not `public`, of every
//! record, is then only for them. A screen shows it when all its roles are named, or when a condition around it
//! makes the record the person's own, like `owner == me`. What the code cannot show is stopped.
//!
//! A `Term` is a record with a number of its own here, and the fields that lead on from it. Conditions say that
//! two terms are the same, and `me` is a term too. So a record is the person's own when one of the paths in
//! `seen by` leads from it to `me`. runtime/owners.mjs keeps the same rule once more when the app runs.
use super::*;

pub(super) type Term = (usize, Vec<String>);

/// Whoever uses the app. Records are numbered from 1.
const ME: usize = 0;
/// Longer paths, more cases and more names for one thing are not followed, and then nothing is proven.
const MAX_PATH: usize = 6;
const MAX_CASES: usize = 16;
const MAX_NAMES: usize = 64;

/// Terms that are the same.
type Facts = Vec<(Term, Term)>;

/// Data, a field in it or nothing for the record itself, and the record.
type Need = (String, String, Option<Term>);

/// Something that decides what a button does, and who may see it.
#[derive(Clone)]
pub(super) struct Heard {
    data: String,
    field: String,
    record: Option<Term>,
    audience: ir::Audience,
    /// What was sure when it was read.
    sure: Facts,
}

/// A value on its way into a record, and who will see it there. None is everybody. Who that is can only be told
/// when the whole button is read, since it can give the record to somebody else before or after.
struct Gift {
    span: Span,
    target: String,
    /// Whoever has a receipt for the record reads it too.
    receipt: bool,
    to: Option<ir::Audience>,
    record: Option<Term>,
    /// What a new record is made of, which stays true whatever else the button moves.
    given: Facts,
    sure: Facts,
}

#[derive(Default)]
pub(super) struct Owners {
    /// Some data says whose the records are, so all data has to.
    pub(super) active: bool,
    pub(super) seen: HashMap<String, ir::Audience>,
    changed: HashMap<String, ir::Audience>,
    records: usize,
    /// The record that `it` means.
    item: usize,
    /// What the conditions around say. Each one has several cases when it holds an `or`.
    known: Vec<Vec<Facts>>,
    /// Links and people that the button has given a new value, so that they lead somewhere else now.
    moved: BTreeSet<String>,
    /// Looking at a choice, which shows records. Rules only answer yes or no.
    showing: bool,
    /// Comparing with `me`, which only tells people about themselves.
    naming: bool,
    needs: BTreeSet<Need>,
    /// What the name of a record needs, and the number the record had there.
    shown: HashMap<String, (usize, BTreeSet<Need>)>,
    choices: HashMap<FieldId, BTreeSet<Need>>,
    /// For each function: the numbers of its parameters, what it needs, and its calls to others.
    params: Vec<Vec<usize>>,
    func_needs: Vec<BTreeSet<Need>>,
    /// What it reads that it has made sure is the person's own. The answer still tells it.
    func_heard: Vec<BTreeSet<Need>>,
    calls: Vec<(usize, usize, Vec<Option<Term>>)>,
    /// The fields that lead to those who may change each data.
    along: HashMap<String, BTreeSet<FieldId>>,
    /// Which of `condition_reads` were only compared with `me`.
    named: Vec<usize>,
    /// Records that something has been said about. One report for each is enough.
    stopped: HashSet<Term>,
    pub(super) heard: Vec<Heard>,
    gifts: Vec<Gift>,
}

impl Heard {
    fn what(&self) -> String {
        match self.field.as_str() {
            "" => format!("Which {} there are", self.data),
            field => format!("{}.{field}", self.data),
        }
    }
}

/// All names for some terms that hold when the button is done. What was said about a field that it moves is old.
fn later(terms: &BTreeSet<Term>, sure: &Facts, old: impl Fn(&Term) -> bool) -> BTreeSet<Term> {
    let still = sure.iter().filter(|(a, b)| !old(a) && !old(b));
    let still = still.cloned().collect();
    let terms = terms.iter().filter(|t| !old(t));
    terms.flat_map(|t| names(t.clone(), &still)).collect()
}

impl Heard {
    fn paths(&self) -> impl Iterator<Item = Term> {
        let record = self.record.iter();
        record.flat_map(|r| self.audience.people.iter().map(|p| longer(r, p)))
    }

    /// The people who may see it, before the button and after it.
    fn readers(&self, old: impl Fn(&Term) -> bool + Copy) -> BTreeSet<Term> {
        let own = self.paths();
        own.flat_map(|t| later(&BTreeSet::from([t]), &self.sure, old))
            .collect()
    }

    /// Whether one of these is whoever may see this very record, also when somebody else may from now on.
    fn sees_still(&self, terms: &BTreeSet<Term>, old: impl Fn(&Term) -> bool) -> bool {
        self.record.as_ref().is_some_and(|r| !old(r)) && self.paths().any(|t| terms.contains(&t))
    }
}

impl Owners {
    pub(super) fn new(funcs: usize) -> Self {
        Owners {
            params: vec![vec![]; funcs],
            func_needs: vec![BTreeSet::new(); funcs],
            func_heard: vec![BTreeSet::new(); funcs],
            ..Owners::default()
        }
    }

    pub(super) fn audiences(&self, data: &str) -> (Option<ir::Audience>, Option<ir::Audience>) {
        // Without changed by nobody may, so the server is told that too.
        let changed = self
            .active
            .then(|| self.changed.get(data).cloned().unwrap_or_default());
        (self.seen.get(data).cloned(), changed)
    }

    pub(super) fn gifts(&self) -> usize {
        self.gifts.len()
    }

    /// Those from this place on are part of a new record, which nobody has a receipt for.
    pub(super) fn added(&mut self, from: usize) {
        for gift in &mut self.gifts[from..] {
            gift.receipt = false;
        }
    }

    pub(super) fn current(&self) -> usize {
        self.item
    }

    pub(super) fn record(&mut self) -> usize {
        self.records += 1;
        self.records
    }
}

pub(super) fn is_me(expr: &Expr) -> bool {
    matches!(&expr.kind, ExprKind::Name(name) if name == "me")
}

fn longer(term: &Term, path: &[String]) -> Term {
    (term.0, [&term.1, path].concat())
}

/// Every name for the same thing.
fn names(start: Term, facts: &Facts) -> BTreeSet<Term> {
    let mut found = BTreeSet::from([start.clone()]);
    let mut next = vec![start];
    while let Some(term) = next.pop() {
        for (left, right) in facts {
            for (from, to) in [(left, right), (right, left)] {
                if term.0 != from.0 || !term.1.starts_with(&from.1) {
                    continue;
                }
                let other = longer(to, &term.1[from.1.len()..]);
                let room = found.len() < MAX_NAMES && other.1.len() <= MAX_PATH;
                if room && found.insert(other.clone()) {
                    next.push(other);
                }
            }
        }
    }
    found
}

fn words(audience: &ir::Audience) -> String {
    let people = audience.people.iter().map(|p| p.join("."));
    let mut all: Vec<_> = people.chain(audience.roles.iter().cloned()).collect();
    match all.pop() {
        Some(last) if !all.is_empty() => format!("{} and {last}", all.join(", ")),
        last => last.unwrap_or("nobody".into()),
    }
}

impl<'a> Checker<'a> {
    /// Reads `seen by` and `changed by` in all data.
    pub(super) fn owned(&mut self) {
        let tree = self.tree;
        let person = |f: &&Field| f.ty.base == Base::Person;
        let says = |d: &&Data| d.seen.is_some() || d.changed.is_some();
        let first = tree.data.iter().find_map(|d| {
            let person = d.fields.iter().find(person).map(|f| f.ty_span);
            person.or(says(&d).then_some(d.name.span))
        });
        let Some(first) = first else {
            return;
        };
        if tree.roles.is_empty() || tree.space.is_some() {
            self.error(
                "E090",
                first,
                "People have no accounts here, so no record can belong to one.",
                "Use a Text that the person fills in, or add roles in an app without space.",
            );
            return;
        }
        self.owners.active = true;
        for data in &tree.data {
            let name = &data.name;
            let seen = data.seen.as_ref().map(|p| self.audience(data, p));
            let changed = data.changed.as_ref().map(|p| self.audience(data, p));
            self.leading(data);
            let mut fields = data.fields.iter().filter(|f| !f.made);
            if seen.is_none() && data.fields.iter().any(|f| f.ty.personal) {
                self.error(
                    "E091",
                    name.span,
                    format!("{} does not say who may see each record.", name.text),
                    "Add seen by, with roles and fields that are a Person, for example seen by owner, Board.",
                );
            }
            if seen.is_some() && fields.all(|f| f.mark == Mark::Public) {
                self.error(
                    "E094",
                    name.span,
                    format!(
                        "Everything in {} is public, so seen by hides nothing.",
                        name.text
                    ),
                    "Remove seen by, or remove public from what only some may see.",
                );
            }
            if let (Some(seen), Some(changed)) = (&seen, &changed) {
                let role = changed.roles.iter().find(|r| !seen.roles.contains(r));
                let person = changed.people.iter().find(|p| !seen.people.contains(p));
                let blind = role.cloned().or(person.map(|p| p.join(".")));
                if let Some(blind) = blind {
                    self.error(
                        "E093",
                        name.span,
                        format!("{blind} may change a {} but not see it.", name.text),
                        "Add it to seen by too, or remove it from changed by.",
                    );
                }
            }
            if let Some(seen) = seen {
                self.owners.seen.insert(name.text.clone(), seen);
            }
            if let Some(changed) = changed {
                self.owners.changed.insert(name.text.clone(), changed);
            }
        }
    }

    fn audience(&mut self, data: &'a Data, paths: &'a [Path]) -> ir::Audience {
        let mut found = ir::Audience::default();
        for path in paths {
            let first = &path[0];
            let role = path.len() == 1 && self.tree.roles.iter().any(|r| r.text == first.text);
            let field = data.fields.iter().any(|f| f.name.text == first.text);
            let words = texts(path);
            let twice = found.people.contains(&words) || found.roles.contains(&first.text) && role;
            if twice || role && field {
                let why = if twice {
                    "is there twice"
                } else {
                    "is both a role and a field"
                };
                self.error(
                    "E092",
                    first.span,
                    format!("{} {why}.", words.join(".")),
                    "Name each role and each person once, with names of their own.",
                );
            } else if role {
                found.roles.push(first.text.clone());
            } else if self.leads_to_person(data, path) {
                found.people.push(words);
            }
        }
        found
    }

    fn leads_to_person(&mut self, data: &'a Data, path: &'a Path) -> bool {
        let mut at = Some(data);
        for (index, name) in path.iter().enumerate() {
            let field = at.and_then(|d| d.fields.iter().find(|f| f.name.text == name.text));
            let last = index + 1 == path.len();
            let next = match field.map(|f| &f.ty.base) {
                Some(Base::Person) if last => None,
                Some(Base::Record(to)) if !last => {
                    self.tree.data.iter().find(|d| d.name.text == *to)
                }
                _ => {
                    self.error(
                        "E092",
                        name.span,
                        format!("{} is neither a role nor a person here.", name.text),
                        "Write a role, a field that is a Person, or links that lead to one, like team.leader.",
                    );
                    return false;
                }
            };
            if let Some(from) = at {
                self.read
                    .insert((from.name.text.clone(), name.text.clone()));
            }
            at = next;
        }
        if path.len() >= MAX_PATH {
            self.error(
                "E092",
                path[0].span,
                "This way to a person is too long to check.".to_string(),
                "Use fewer links, or store the person in this data.",
            );
            return false;
        }
        true
    }

    fn leading(&mut self, data: &'a Data) {
        let mut found = BTreeSet::new();
        for path in data.changed.iter().flatten() {
            let mut at = Some(data);
            for name in path {
                let Some(from) = at else { break };
                let Some(field) = from.fields.iter().find(|f| f.name.text == name.text) else {
                    break;
                };
                found.insert((from.name.text.clone(), name.text.clone()));
                at = match &field.ty.base {
                    Base::Record(to) => self.tree.data.iter().find(|d| d.name.text == *to),
                    _ => None,
                };
            }
        }
        self.owners.along.insert(data.name.text.clone(), found);
    }

    /// `note` has just added what was read in a condition, from this place on.
    pub(super) fn noted(&mut self, from: usize) {
        // Those that are left from a condition that has ended.
        self.owners.named.retain(|index| *index < from);
        if self.owners.naming {
            self.owners.named.extend(from..self.condition_reads.len());
        }
    }

    /// The data says that whoever this leads to may change the record. So when such a person has done it, that
    /// they are the one tells nothing new: `list Member where team.leader == me`. Any other use does.
    pub(super) fn declared(&self, target: &str, source: &FieldId) -> bool {
        let mut reads = self.condition_reads.iter().enumerate();
        self.owners
            .along
            .get(target)
            .is_some_and(|a| a.contains(source))
            && reads.all(|(index, read)| read != source || self.owners.named.contains(&index))
    }

    /// Goes to a record of its own. `leave` goes back.
    pub(super) fn enter(&mut self, data: &'a Data) -> (Option<&'a Data>, usize) {
        let record = self.owners.record();
        let around = std::mem::replace(&mut self.owners.item, record);
        (self.item.replace(data), around)
    }

    pub(super) fn leave(&mut self, (item, record): (Option<&'a Data>, usize)) {
        self.item = item;
        self.owners.item = record;
    }

    pub(super) fn here(&self) -> Option<Term> {
        self.item.map(|_| (self.owners.item, vec![]))
    }

    /// What an expression names, in the same order as `name` finds it.
    pub(super) fn term(&self, expr: &Expr) -> Option<Term> {
        match &expr.kind {
            ExprKind::Name(name) => {
                if self.row == Some(name) && self.item.is_some_and(|d| d.name.text == *name) {
                    return self.here();
                }
                if let Some(var) = self.vars.iter().find(|v| v.name == *name) {
                    return var.term.clone();
                }
                if name == "me" {
                    return Some((ME, vec![]));
                }
                if let Some(data) = self.item {
                    if name == "it" {
                        return self.here();
                    }
                    if data.fields.iter().any(|f| f.name.text == *name) {
                        return Some((self.owners.item, vec![name.clone()]));
                    }
                }
                let alias = self.aliases.iter().find(|a| a.name == *name)?;
                Some((alias.record, vec![]))
            }
            ExprKind::Field(record, field) => {
                let term = self.term(record)?;
                (term.1.len() < MAX_PATH).then(|| longer(&term, std::slice::from_ref(&field.text)))
            }
            _ => None,
        }
    }

    /// What is known when the condition holds, for each way that it can.
    fn cases(&self, cond: &Expr) -> Vec<Facts> {
        let nothing = vec![vec![]];
        let ExprKind::Bin(op, left, right) = &cond.kind else {
            return nothing;
        };
        let found = match op {
            Op::Eq => {
                let both = self.term(left).zip(self.term(right));
                vec![both.into_iter().collect()]
            }
            Op::And => {
                let (left, right) = (self.cases(left), self.cases(right));
                let pairs = left.iter().flat_map(|l| right.iter().map(move |r| (l, r)));
                pairs.map(|(l, r)| [l.as_slice(), r].concat()).collect()
            }
            Op::Or => [self.cases(left), self.cases(right)].concat(),
            _ => return nothing,
        };
        if found.len() > MAX_CASES {
            nothing
        } else {
            found
        }
    }

    /// Remembers a condition until `forget_to` is called with the answer.
    pub(super) fn learn(&mut self, cond: Option<&Expr>) -> usize {
        let before = self.owners.known.len();
        if let Some(cond) = cond.filter(|_| self.owners.active) {
            let cases = self.cases(cond);
            self.owners.known.push(cases);
        }
        before
    }

    pub(super) fn forget_to(&mut self, before: usize) {
        self.owners.known.truncate(before);
    }

    /// Asking whether a record is one's own is fine about any record, so the question itself counts as the answer
    /// while its two sides are read. Returns what `asked` needs.
    pub(super) fn ask(&mut self, expr: &Expr) -> (usize, bool) {
        let before = (self.owners.known.len(), self.owners.naming);
        if !self.owners.active {
            return before;
        }
        if let ExprKind::Bin(op @ (Op::Eq | Op::Ne | Op::And | Op::Or), left, right) = &expr.kind {
            let cases = if *op == Op::Ne {
                vec![self.term(left).zip(self.term(right)).into_iter().collect()]
            } else {
                self.cases(expr)
            };
            self.owners.known.push(cases);
            self.owners.naming |= matches!(op, Op::Eq | Op::Ne) && (is_me(left) || is_me(right));
        }
        before
    }

    pub(super) fn asked(&mut self, (known, naming): (usize, bool)) {
        self.forget_to(known);
        self.owners.naming = naming;
    }

    fn sure(&self) -> Facts {
        let sure = self.owners.known.iter().filter(|cases| cases.len() == 1);
        sure.flat_map(|cases| cases[0].iter().cloned()).collect()
    }

    /// Whether the conditions around make the person one of those that the paths lead to.
    fn own(&self, record: Option<&Term>, people: &[Vec<String>]) -> bool {
        // A link that was changed leads to a record that no condition has looked at.
        let Some(record) = record.filter(|r| !r.1.iter().any(|f| self.owners.moved.contains(f)))
        else {
            return false;
        };
        let me = (ME, vec![]);
        // What was said about where such a link leads is old. That the record itself was the person's own is not:
        // what a button could change at first it may go on with.
        let old = |t: &Term| t.1.iter().any(|f| self.owners.moved.contains(f));
        let holds = |(a, b): &&(Term, Term)| *a == me || *b == me || !(old(a) || old(b));
        let mine = |facts: &Facts| {
            let facts = &facts.iter().filter(holds).cloned().collect();
            let mut paths = people.iter();
            paths.any(|path| names(longer(record, path), facts).contains(&me))
        };
        let sure = self.sure();
        let mut several = self.owners.known.iter().filter(|cases| cases.len() > 1);
        mine(&sure)
            || several.any(|cases| cases.iter().all(|c| mine(&[sure.as_slice(), c].concat())))
    }

    /// A role on this screen that is not among these, if any.
    fn stranger(&self, roles: &[String]) -> Option<String> {
        if self.tree.screens[self.screen].anyone.is_some() {
            return Some("Someone without a login".into());
        }
        self.who.iter().find(|r| !roles.contains(r)).cloned()
    }

    fn stop(&mut self, code: &'static str, span: Span, message: String, who: &ir::Audience) {
        let why = &self.why;
        let message = format!("{message}{why}");
        let mut hint = format!("Only {} may.", words(who));
        if let Some(path) = who.people.first() {
            hint += &format!(" Add a condition like {} == me.", path.join("."));
        }
        if !who.roles.is_empty() {
            hint += " Or put it on a screen or a button for only those roles.";
        }
        if !self
            .diags
            .iter()
            .any(|d| d.message == message && d.span.line == span.line)
        {
            self.error(code, span, message, hint);
        }
    }

    /// Stops a field of a record that somebody on the screen may not see. Without a field it is about the record
    /// being there at all, which only shows when nothing in it is public.
    pub(super) fn see(&mut self, data: &str, field: &str, record: Option<Term>, span: Span) {
        for (data, field, record) in self.room(data, field, record.as_ref()) {
            self.see(&data, &field, record, span);
        }
        if !self.owners.seen.contains_key(data) {
            return;
        }
        let mut fields = self
            .tree
            .data
            .iter()
            .filter(|d| d.name.text == data)
            .flat_map(|d| &d.fields);
        let named = |f: &Field| field.is_empty() || f.name.text == field;
        if fields.any(|f| f.mark == Mark::Public && named(f)) {
            return;
        }
        self.closed(data, field, record, span);
    }

    /// What the number of places is read from in other records. Whether somebody has a place tells about it.
    fn room(&self, data: &str, field: &str, record: Option<&Term>) -> Vec<Need> {
        let all = &self.tree.data;
        let Some(from) = all.iter().find(|d| d.name.text == data) else {
            return vec![];
        };
        let made = from.fields.iter().any(|f| f.made && f.name.text == field);
        let Some(places) = from.places.as_ref().filter(|_| made) else {
            return vec![];
        };
        let path = texts(&places.limit.path().unwrap_or_default());
        let mut found = vec![];
        let mut at = Some(from);
        for (index, name) in path.iter().enumerate() {
            let Some(data) = at else { break };
            if index > 0 {
                let record = record.map(|r| longer(r, &path[..index]));
                found.push((data.name.text.clone(), name.clone(), record));
            }
            at = data.fields.iter().find_map(|f| match &f.ty.base {
                Base::Record(to) if f.name.text == *name => all.iter().find(|d| d.name.text == *to),
                _ => None,
            });
        }
        found
    }

    /// The same for something that is only for those who may see the record.
    pub(super) fn closed(&mut self, data: &str, field: &str, record: Option<Term>, span: Span) {
        let Some(seen) = self.owners.seen.get(data).cloned() else {
            return;
        };
        let own = self.own(record.as_ref(), &seen.people);
        let need = (data.to_string(), field.to_string(), record.clone());
        match self.place {
            // Whoever calls the function answers for it.
            Place::Func(index) if !own => {
                self.owners.func_needs[index].insert(need);
                return;
            }
            // So does the screen with the form.
            Place::Rule if self.owners.showing && !own => {
                self.owners.needs.insert(need);
                return;
            }
            Place::Func(index) => {
                if !self.owners.naming {
                    self.owners.func_heard[index].insert(need);
                }
                return;
            }
            Place::Rule => return,
            Place::Render | Place::Action => self.hear(need),
        }
        if own {
            return;
        }
        if let Some(role) = self.stranger(&seen.roles) {
            if record.is_some_and(|r| !self.owners.stopped.insert(r)) {
                return;
            }
            if field.is_empty() {
                let message = format!("{role} could see that somebody else has a {data}.");
                self.stop("P016", span, message, &seen);
            } else {
                let message = format!("{role} could see {field} in somebody else's {data}.");
                self.stop("P015", span, message, &seen);
            }
        }
    }

    /// Remembers that this decides what a button does. Asking whether something is one's own only tells people
    /// about themselves.
    fn hear(&mut self, (data, field, record): Need) {
        if self.owners.naming || self.place == Place::Render && !self.in_condition {
            return;
        }
        let Some(seen) = self.owners.seen.get(&data) else {
            return;
        };
        let audience = seen.clone();
        let sure = self.sure();
        self.owners.heard.push(Heard {
            data,
            field,
            record,
            audience,
            sure,
        });
    }

    /// The person sees the value that is there. What the button does then follows from what they answer.
    pub(super) fn see_asked(&mut self, data: &Data, field: &Field, span: Span) {
        let naming = std::mem::replace(&mut self.owners.naming, true);
        self.see(&data.name.text, &field.name.text, self.here(), span);
        self.owners.naming = naming;
    }

    pub(super) fn may_change(&mut self, data: &Data, record: Option<Term>, span: Span, what: &str) {
        if !self.owners.active || self.place != Place::Action {
            return;
        }
        let name = &data.name.text;
        let Some(changed) = self.owners.changed.get(name).cloned() else {
            self.error(
                "P017",
                span,
                format!("{name} does not say who may {what} a record."),
                format!("Add changed by to data {name}. Ask who it should be."),
            );
            return;
        };
        if self.own(record.as_ref(), &changed.people) {
            return;
        }
        if let Some(role) = self.stranger(&changed.roles) {
            let message = format!("{role} could {what} somebody else's {name}.");
            self.stop("P017", span, message, &changed);
        }
    }

    /// A refusal to remove tells whether another record points here.
    pub(super) fn points_here(&mut self, data: &str, field: &str, span: Span) {
        let other = (self.owners.record(), vec![]);
        let link = longer(&other, &[field.to_string()]);
        let before = self.owners.known.len();
        self.owners.known.push(vec![
            self.here().map(|here| (link, here)).into_iter().collect(),
        ]);
        // Nothing is stored when it is refused, so it decides nothing that others can see.
        let naming = std::mem::replace(&mut self.owners.naming, true);
        self.see(data, field, Some(other), span);
        self.owners.naming = naming;
        self.forget_to(before);
    }

    /// Whether the conditions around only let people at records that name themselves.
    fn alone(&self, data: &Data) -> bool {
        let people = data.fields.iter().filter(|f| f.ty.base == Base::Person);
        let paths: Vec<_> = people.map(|f| vec![f.name.text.clone()]).collect();
        self.own(self.here().as_ref(), &paths)
    }

    /// A button removes the record here. Counts only when its conditions can hold.
    pub(super) fn can_go(&mut self, data: &Data) {
        let name = &data.name.text;
        if self.impossible() {
            self.blocked.insert(name.clone());
            return;
        }
        self.removable.insert(name.clone());
        if !self.alone(data) {
            self.handled.insert(name.clone());
        }
    }

    /// A field has a new value, which matters most when it leads on.
    pub(super) fn moved(&mut self, data: &Data, field: &Field) {
        self.changes(&field.name.text);
        // Whoever gets the record can remove it instead of somebody who is gone.
        if field.ty.base == Base::Person && !self.alone(data) && !self.impossible() {
            self.handled.insert(data.name.text.clone());
        }
        if matches!(field.ty.base, Base::Record(_) | Base::Person) {
            self.owners.moved.insert(field.name.text.clone());
        }
    }

    /// A change runs once for each record, so what it moves last can matter when it starts again.
    pub(super) fn will_move(&mut self, data: &str, body: &[Stmt]) {
        for stmt in body {
            match stmt {
                Stmt::Assign(name, _) => {
                    self.changes(&name.text);
                    let changed = self.tree.data.iter().filter(|d| d.name.text == data);
                    let mut fields = changed.flat_map(|d| &d.fields);
                    let leads = |f: &&Field| matches!(f.ty.base, Base::Record(_) | Base::Person);
                    if fields.any(|f| leads(&f) && f.name.text == name.text) {
                        self.owners.moved.insert(name.text.clone());
                    }
                }
                Stmt::Change(many, body) => self.will_move(&many.data.text, body),
                Stmt::If(branch) => {
                    self.will_move(data, &branch.then);
                    self.will_move(data, branch.other.as_deref().unwrap_or_default());
                }
                _ => {}
            }
        }
    }

    /// Notes who will see a value that the button writes. `given` is what a new record is made of.
    pub(super) fn give(
        &mut self,
        data: &Data,
        field: &Field,
        record: Option<Term>,
        given: &[(String, Term)],
        span: Span,
    ) {
        if !self.owners.active {
            return;
        }
        let target = format!("{}.{}", data.name.text, field.name.text);
        let receipt = self.on_receipt(&data.name.text, &field.name.text);
        let open = field.mark == Mark::Public;
        self.gift((target, receipt), data, open, record, given, span);
    }

    /// That a record goes shows to everybody who sees that it is there.
    pub(super) fn goes(&mut self, data: &Data, span: Span) {
        if self.owners.active {
            let open = data.fields.iter().any(|f| f.mark == Mark::Public);
            let target = format!("the list of {}", data.name.text);
            let receipt = data.receipt.is_some();
            self.gift((target, receipt), data, open, self.here(), &[], span);
        }
    }

    fn gift(
        &mut self,
        (target, receipt): (String, bool),
        data: &Data,
        open: bool,
        record: Option<Term>,
        given: &[(String, Term)],
        span: Span,
    ) {
        let seen = self.owners.seen.get(&data.name.text);
        let to = seen.filter(|_| !open).cloned();
        // A link that has been moved already leads to somebody else than the one who sees the values.
        let old = |t: &Term| t.1.iter().any(|f| self.owners.moved.contains(f));
        let made = record.iter().flat_map(|r| {
            let given = given.iter().filter(|(_, t)| !old(t));
            given.map(move |(f, t)| (longer(r, std::slice::from_ref(f)), t.clone()))
        });
        let given = made.collect();
        let sure = self.sure();
        self.owners.gifts.push(Gift {
            span,
            target,
            receipt,
            to,
            record,
            given,
            sure,
        });
    }

    /// Stops a value from reaching more people through a record that they may see. Like `moves` it counts
    /// everything the button reads, which can stop too much but never too little.
    pub(super) fn shared(&mut self) {
        let moved = std::mem::take(&mut self.owners.moved);
        let tree = self.tree;
        let strangers = tree.screens.iter().any(|s| s.anyone.is_some());
        let me = (ME, vec![]);
        for gift in std::mem::take(&mut self.owners.gifts) {
            if let Some(heard) = self.owners.heard.first().filter(|_| gift.receipt) {
                let from = heard.what();
                self.told_by_receipt(gift.span, &from, &gift.target);
                continue;
            }
            let told = self.owners.heard.iter().find(|heard| match &gift.to {
                None => {
                    strangers
                        || tree
                            .roles
                            .iter()
                            .any(|r| !heard.audience.roles.contains(&r.text))
                }
                Some(to) => {
                    let old = |t: &Term| t.1.iter().any(|f| moved.contains(f));
                    let known = |path: &Vec<String>| {
                        let Some(record) = &gift.record else {
                            return false;
                        };
                        let exact = names(longer(record, path), &gift.given);
                        exact.contains(&me)
                            || heard.sees_still(&exact, old)
                            || !later(&exact, &gift.sure, old).is_disjoint(&heard.readers(old))
                            || later(&exact, &gift.sure, old).contains(&me)
                    };
                    let mut roles = to.roles.iter();
                    roles.any(|r| !heard.audience.roles.contains(r)) || !to.people.iter().all(known)
                }
            });
            if let Some(what) = told.map(Heard::what) {
                let message = format!(
                    "{what} decides what ends up in {}, which others than those who may see it can read.",
                    gift.target
                );
                self.error(
                    "P018",
                    gift.span,
                    message,
                    "Write it to a record that the same people see, or let something public decide.",
                );
            }
        }
    }

    /// Numbers for the parameters that are records.
    pub(super) fn param(&mut self, index: usize) {
        let record = self.owners.record();
        self.owners.params[index].push(record);
        if let Some(var) = self.vars.last_mut() {
            var.term = Some((record, vec![]));
        }
    }

    pub(super) fn calls(&mut self, index: usize, args: &[Expr], span: Span) {
        if !self.owners.active {
            return;
        }
        let args: Vec<_> = args.iter().map(|a| self.term(a)).collect();
        if let Place::Func(caller) = self.place {
            self.owners.calls.push((caller, index, args));
            return;
        }
        for (data, field, record) in self.passed(&self.owners.func_needs[index], index, &args) {
            self.see(&data, &field, record, span);
        }
        for need in self.passed(&self.owners.func_heard[index], index, &args) {
            self.hear(need);
        }
    }

    /// What a function needs, said about the values that it is called with.
    fn passed(&self, needs: &BTreeSet<Need>, index: usize, args: &[Option<Term>]) -> Vec<Need> {
        let params = &self.owners.params[index];
        let own = |term: &Term| {
            let place = params.iter().position(|p| *p == term.0)?;
            let given = args.get(place)?.as_ref()?;
            let found = longer(given, &term.1);
            (found.1.len() <= MAX_PATH).then_some(found)
        };
        let needs = needs
            .iter()
            .map(|(d, f, term)| (d.clone(), f.clone(), term.as_ref().and_then(own)));
        needs.collect()
    }

    /// A function needs what those it calls need. Runs when all functions have been read.
    pub(super) fn settle(&mut self) {
        for _ in 0..=self.tree.funcs.len() {
            let mut grown = false;
            for (caller, callee, args) in self.owners.calls.clone() {
                let needs = self.passed(&self.owners.func_needs[callee], callee, &args);
                let heard = self.passed(&self.owners.func_heard[callee], callee, &args);
                let owners = &mut self.owners;
                for (known, more) in [
                    (&mut owners.func_needs[caller], needs),
                    (&mut owners.func_heard[caller], heard),
                ] {
                    let before = known.len();
                    known.extend(more);
                    grown |= known.len() > before;
                }
            }
            if !grown {
                break;
            }
        }
    }

    /// Reads something that shows records to choose from, and returns what the person has to be allowed to see.
    pub(super) fn showing<T>(&mut self, work: impl FnOnce(&mut Self) -> T) -> (T, BTreeSet<Need>) {
        let before = std::mem::replace(&mut self.owners.showing, true);
        let done = work(self);
        self.owners.showing = before;
        (done, std::mem::take(&mut self.owners.needs))
    }

    pub(super) fn shown_needs(&mut self, data: &str, needs: BTreeSet<Need>) {
        let shown = (self.owners.item, needs);
        self.owners.shown.insert(data.to_string(), shown);
    }

    /// The name of the record that `it` means, in a list to choose from.
    pub(super) fn see_name(&mut self, target: &Data, first: &Field, span: Span) {
        let name = &target.name.text;
        let here = self.owners.item;
        self.see(name, "", self.here(), span);
        let Some((there, needs)) = self.owners.shown.get(name).cloned() else {
            return self.see(name, &first.name.text, self.here(), span);
        };
        for (data, field, term) in needs {
            let term = term.map(|(id, path)| (if id == there { here } else { id }, path));
            self.see(&data, &field, term, span);
        }
    }

    pub(super) fn choice_needs(&mut self, id: FieldId, needs: BTreeSet<Need>) {
        self.owners.choices.insert(id, needs);
    }

    /// The person is asked to choose a record, or another person.
    pub(super) fn choose(&mut self, data: &str, field: &Field, span: Span) {
        let id = (data.to_string(), field.name.text.clone());
        self.why = format!(" It shows where {} is chosen.", field.name.text);
        for (data, field, _) in self.owners.choices.get(&id).cloned().unwrap_or_default() {
            self.see(&data, &field, None, span);
        }
        self.why.clear();
        if field.ty.base != Base::Person || !self.owners.active {
            return;
        }
        let known = self.owners.seen.get(data).or(self.owners.changed.get(data));
        let known = known.cloned().unwrap_or_default();
        if let Some(role) = self.stranger(&known.roles) {
            self.error(
                "P019",
                span,
                format!(
                    "{role} would see everybody who has an account, to choose {}.",
                    field.name.text
                ),
                if self.owners.seen.contains_key(data) {
                    format!("Write = me, or let a role that sees every {data} choose.")
                } else {
                    format!("Write = me, or let one role choose, and name it in changed by in data {data}.")
                },
            );
        }
    }

    /// Whether `seen by` keeps this field from some people.
    pub(super) fn kept_from_some(&self, (data, field): &FieldId) -> bool {
        let all = self.tree.data.iter().filter(|d| d.name.text == *data);
        let mut fields = all.flat_map(|d| &d.fields);
        self.owners.seen.contains_key(data)
            && fields.any(|f| f.name.text == *field && f.mark != Mark::Public)
    }

    /// Whether nothing in it is public, so that not even the number of records is for everybody.
    pub(super) fn unseen(&self, data: &str) -> bool {
        let all = self.tree.data.iter().filter(|d| d.name.text == data);
        let mut fields = all.flat_map(|d| &d.fields);
        self.owners.seen.contains_key(data) && fields.all(|f| f.mark != Mark::Public)
    }

    /// Notes rules that answer from records the person may not see. They are part of the data, so whoever reads
    /// that knows. A double booking could not be stopped otherwise.
    pub(super) fn telling(&mut self, rule: &Reads) {
        let hidden = |id: &&FieldId| {
            self.kept_from_some(id) && (id.0 != rule.data || rule.watched.contains(&id.0))
        };
        let fields = rule.reads.iter().filter(hidden);
        let mut found: Vec<_> = fields.map(|(d, f)| format!("{d}.{f}")).collect();
        // Counting them tells that they are there.
        let counted = rule
            .watched
            .iter()
            .filter(|d| **d != rule.data && self.unseen(d));
        found.extend(counted.cloned());
        if !found.is_empty() {
            self.contract.telling.push((rule.line, found.join(", ")));
        }
    }
}
