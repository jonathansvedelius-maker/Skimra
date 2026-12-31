use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::process::{Command, ExitCode};

use skimra::{
    api, codegen, compile, compile_earlier, contract, diag, diff, format, ir, lsp, report, rights,
    typescript,
};

mod dev;

const HELP: &str = "Skimra 0.1

  skimra new <file>                            create a small starter app
  skimra dev <file> [--port 4000] [--no-open]  run the app and update when the file is saved
  skimra run <file> --address https://<name> [--port 4000] [--cloudflare]
             [--cert <file> --key <file>] [--backups <folder>] [--accept <fingerprint>]
                                               run a finished app for others, with a daily backup
  For dev and run:
    --connect <file>                           connect receivers to HTTPS addresses
    --forms-per-hour <n>                       from people without an account, to an app or
                                               a space: 100, and at most 10000
    --site <folder>                            serve your page at / and Skimra at /skimra
    --login <file>                             use OpenID Connect for accounts
    --tokens                                   allow bearer tokens for accounts (no spaces)
  skimra sent <file> [(retry | remove) <id>, retry all]   inspect or manage outgoing messages
  skimra backup <file> [<folder>]              save a copy of the database, also while the app runs
  skimra restore <file> <copy>                 go back to a copy. Stop the app first
  skimra import <file> <Data> <table.csv> [--try] [--map <file>] [--space <id>]
                                               import a CSV table, tested against every rule
  skimra check <file> [--json]                 check without running
  skimra test <file> [<steps.json>] [--json]   run the steps against an empty database of its own
  skimra fmt [--check] <file>                  format a file, or check that it is formatted
  skimra contract <file> [--json] [--from <old file>|git] [--accept <fingerprint>]
                                               show rights or compare with a file or HEAD
  skimra diff <file> [--from <old file>] [--only \"screen Open\"]
                                               show how much changed, against git without --from
  skimra user <file> list | log | add <name> <role> | role <name> <role> | reset <name> | remove <name>
                                               manage who can log in. add and role take --days <days>
  skimra person <file> <name>                  write all that is stored about somebody to a file
  skimra spaces <file> list [<copy>] | code <id> [<role>] | remove <id> | restore <id> <copy>
                                               for an app with space: see, give a new code, remove or bring back
  skimra js <file>                             show the JavaScript the compiler creates
  skimra api <file> [--ts] [--check <file>]    show the API as JSON or TypeScript, or check a file
  skimra lsp                                   start the language server over stdin and stdout";

const STARTER: &str = r#"app Tasks

data Task {
  title: public Text
  contact: Text
  done: Bool = false
  keep 365 days
}

purpose FollowUp {
  reason "Reach the person who asked for the task"
  uses Task.contact
}

screen Open for FollowUp {
  heading "Open tasks"
  form Task "Add task"
  list Task where not done empty "No open tasks yet." {
    text title
    text contact
    button "Mark done" { done = true }
  }
}

screen Done {
  heading "Done tasks"
  list Task where done empty "Nothing is done yet." {
    text title
    button "Reopen" { done = false }
    button "Delete" { remove }
  }
}
"#;

fn main() -> ExitCode {
    // Deeply nested code is parsed recursively and Windows gives the main thread only 1 MB.
    let worker = std::thread::Builder::new().stack_size(64 << 20).spawn(run);
    match worker.map(|w| w.join()) {
        Ok(Ok(Ok(()))) => ExitCode::SUCCESS,
        Ok(Ok(Err(message))) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
        _ => ExitCode::FAILURE,
    }
}

struct Args {
    file: String,
    flags: Vec<String>,
}

impl Args {
    fn flag(&mut self, name: &str) -> bool {
        let hit = self.flags.iter().position(|f| f == name);
        hit.map(|i| self.flags.remove(i)).is_some()
    }

    fn values(&mut self, name: &str) -> Result<Vec<String>, String> {
        let mut found = vec![];
        while let Some(i) = self.flags.iter().position(|f| f == name) {
            if i + 1 >= self.flags.len() {
                return Err(format!("{name} needs a value."));
            }
            found.push(self.flags.remove(i + 1));
            self.flags.remove(i);
        }
        Ok(found)
    }

    fn web(&mut self) -> Result<dev::Web, String> {
        let site = self.values("--site")?.pop();
        if let Some(folder) = &site
            && !Path::new(folder).join("index.html").is_file()
        {
            return Err("--site needs a folder with index.html.".into());
        }
        let forms = self
            .values("--forms-per-hour")?
            .pop()
            .map(|n| match n.parse() {
                Ok(n) if (100..=10_000).contains(&n) => Ok(n),
                _ => Err("--forms-per-hour needs a number from 100 to 10000."),
            })
            .transpose()?;
        Ok(dev::Web {
            forms,
            site,
            login: self.values("--login")?.pop(),
            connect: self.values("--connect")?.pop(),
            tokens: self.flag("--tokens"),
        })
    }

    fn port(&mut self) -> Result<u16, String> {
        let port = self.values("--port")?.pop().unwrap_or("4000".into());
        port.parse()
            .map_err(|_| "The port must be a number from 0 to 65535.".into())
    }

    fn done(&self) -> Result<(), String> {
        self.flags
            .first()
            .map_or(Ok(()), |f| Err(format!("Unknown option: {f}\n\n{HELP}")))
    }
}

fn read(file: &str) -> Result<String, String> {
    fs::read_to_string(file).map_err(|e| format!("Cannot read {file}: {e}"))
}

fn checked(file: &str, source: &str) -> Result<ir::Program, String> {
    compile(source).map_err(|diags| rendered(file, source, &diags))
}

fn rendered(file: &str, source: &str, diags: &[diag::Diag]) -> String {
    let text: Vec<_> = diags.iter().map(|d| d.render(file, source)).collect();
    text.join("\n")
}

fn run() -> Result<(), String> {
    let mut words = std::env::args().skip(1);
    let command = words.next().unwrap_or_default();
    if ["", "help", "--help", "-h"].contains(&command.as_str()) {
        println!("{HELP}");
        return Ok(());
    }
    if command == "lsp" {
        if let Some(extra) = words.next() {
            return Err(format!("Unknown option: {extra}\n\n{HELP}"));
        }
        return lsp::run();
    }
    if command == "fmt" {
        let mut check = false;
        let mut file: Option<String> = None;
        for arg in words {
            if arg == "--check" {
                check = true;
            } else if arg.starts_with("--") {
                return Err(format!("Unknown option: {arg}\n\n{HELP}"));
            } else if file.is_none() {
                file = Some(arg);
            } else {
                return Err(format!("Unexpected argument: {arg}\n\n{HELP}"));
            }
        }
        let file = file.ok_or(HELP)?;
        return fmt_file(&file, check);
    }
    let mut args = Args {
        file: words.next().ok_or(HELP)?,
        flags: words.collect(),
    };
    let file = args.file.clone();
    match command.as_str() {
        "new" => {
            args.done()?;
            create_new(Path::new(&file))
        }
        "dev" => {
            let port = args.port()?;
            let open = !args.flag("--no-open");
            let web = args.web()?;
            args.done()?;
            dev::run(Path::new(&file), port, open, &web)
        }
        "run" => {
            let port = args.port()?;
            let web = args.web()?;
            let mut one = |name: &str| args.values(name).map(|mut v| v.pop());
            let address = one("--address")?
                .ok_or("Say where people reach the app: --address https://<name>")?;
            let certificate = match (one("--cert")?, one("--key")?) {
                (Some(cert), Some(key)) => Some((cert, key)),
                (None, None) => None,
                _ => return Err("Give both --cert and --key.".into()),
            };
            let accept = one("--accept")?;
            let live = dev::Live {
                web,
                address: address.trim_end_matches('/').to_lowercase(),
                backups: one("--backups")?,
                certificate,
                cloudflare: args.flag("--cloudflare"),
            };
            args.done()?;
            reachable(&live)?;
            let source = read(&file)?;
            let program = checked(&file, &source)?;
            if program.roles.is_empty() {
                return Err("The app has no roles, so everyone who finds it could change everything. Add roles first.".into());
            }
            live.web.check(program.space.is_some())?;
            approved(Path::new(&file), &source, &program, accept)?;
            dev::live(Path::new(&file), port, &live, &codegen::program(&program))
        }
        "sent" => dev::sent(Path::new(&file), &args.flags),
        kind @ ("backup" | "restore") => {
            let words = std::mem::take(&mut args.flags);
            match (kind, words.as_slice()) {
                ("backup", []) => dev::backup(kind, Path::new(&file), ""),
                (_, [word]) if !word.starts_with("--") => dev::backup(kind, Path::new(&file), word),
                _ => Err(HELP.into()),
            }
        }
        "import" => import_data(args),
        "check" => {
            let json = args.flag("--json");
            args.done()?;
            let source = read(&file)?;
            if json {
                let diags = compile(&source).err().unwrap_or_default();
                println!("{}", diag::json_list(&diags, &source));
                return if diags.is_empty() {
                    Ok(())
                } else {
                    Err(format!("{} errors", diags.len()))
                };
            }
            checked(&file, &source)?;
            println!("{file} is accepted.");
            Ok(())
        }
        "test" => {
            let json = args.flag("--json");
            let steps = match args.flags.as_slice() {
                [] => Path::new(&file).with_extension("json"),
                [steps] if !steps.starts_with("--") => steps.into(),
                _ => return Err(HELP.into()),
            };
            let source = read(&file)?;
            if let Err(diags) = compile(&source)
                && json
            {
                let list = diag::json_list(&diags, &source);
                println!(r#"{{"ok":false,"diagnostics":{list}}}"#);
                return Err(format!("{} errors", diags.len()));
            }
            checked(&file, &source)?;
            dev::test(Path::new(&file), &source, &steps, json)
        }
        "contract" => rights_of(args),
        "spaces" => {
            let port = args.port()?;
            let program = checked(&file, &read(&file)?)?;
            let Some(space) = &program.space else {
                return Err("The app has no space, so there is nothing to list.".into());
            };
            let shown = program
                .data
                .iter()
                .find(|d| d.name == space.data)
                .and_then(|d| d.fields.first())
                .ok_or("The space data has no fields.")?;
            let kind = [&space.data, &shown.name, &space.role].map(String::as_str);
            dev::spaces(Path::new(&file), port, kind, &program.roles, &args.flags)
        }
        "user" => {
            let port = args.port()?;
            let program = checked(&file, &read(&file)?)?;
            if program.roles.is_empty() {
                return Err("The app has no roles, so it has no login. Add roles first.".into());
            }
            if program.space.is_some() {
                return Err(
                    "People come in with a code here, so there are no users. See skimra spaces."
                        .into(),
                );
            }
            dev::user(Path::new(&file), port, &program.roles, &args.flags)
        }
        "person" => {
            let words = std::mem::take(&mut args.flags);
            let [name] = words.as_slice() else {
                return Err(HELP.into());
            };
            let program = checked(&file, &read(&file)?)?;
            if program.roles.is_empty() || program.space.is_some() {
                return Err("The app has no accounts, so nothing is stored by name.".into());
            }
            dev::person(Path::new(&file), name, &schema(&program))
        }
        "js" => {
            args.done()?;
            print!("{}", codegen::program(&checked(&file, &read(&file)?)?));
            Ok(())
        }
        "api" => api_of(args),
        "diff" => {
            let from = args.values("--from")?.pop();
            let only = args.values("--only")?;
            args.done()?;
            let old = match from {
                Some(old) => read(&old)?,
                None => committed(&file)?,
            };
            changes(&file, &old, &read(&file)?, &only)
        }
        _ => Err(format!("Unknown command: {command}\n\n{HELP}")),
    }
}

fn import_data(mut args: Args) -> Result<(), String> {
    let dry = args.flag("--try");
    let mut map = args.values("--map")?;
    let mut space = args.values("--space")?;
    if map.len() > 1 {
        return Err("Use --map at most once.".into());
    }
    if space.len() > 1 {
        return Err("Use --space at most once.".into());
    }
    if let Some(flag) = args.flags.iter().find(|f| f.starts_with("--")) {
        return Err(format!("Unknown option: {flag}\n\n{HELP}"));
    }
    let [data, csv] = args.flags.as_slice() else {
        return Err(
            "Use: skimra import <app.skim> <Data> <table.csv> [--try] [--map names.json] [--space <id>]"
                .into(),
        );
    };
    let source = read(&args.file)?;
    let program = checked(&args.file, &source)?;
    if !program.data.iter().any(|d| d.name == *data) {
        return Err(format!("There is no data called {data} in {}.", args.file));
    }
    if let Some(app_space) = &program.space {
        if space.is_empty() {
            return Err("The app has spaces. Name one with --space <id>.".into());
        }
        if app_space.data == *data {
            return Err(format!(
                "Cannot import into {data}, because each space has only one record of it."
            ));
        }
    } else if !space.is_empty() {
        return Err("The app has no space, so --space cannot be used.".into());
    }
    // The import changes the database to fit the app, so it may not be the first to use a version nobody has read.
    let kept = Path::new(&args.file).with_extension("approved");
    if !dry && fs::read_to_string(&kept).is_ok_and(|old| old != source) {
        return Err(format!(
            "{} has changed since it ran last. Start it with skimra run first, which says what has to be approved, and import then.",
            args.file
        ));
    }
    let map_path = map.pop();
    let space_id = space.pop();
    dev::import(
        Path::new(&args.file),
        &codegen::program(&program),
        data,
        Path::new(csv),
        dry,
        map_path.as_deref().map(Path::new),
        space_id.as_deref(),
    )
}

/// The names of the data and fields as people know them, and who may see the records, for `skimra person`.
fn schema(program: &ir::Program) -> String {
    let data = program.data.iter().map(|data| {
        let fields = data.fields.iter().map(|field| {
            let label = field.label.as_deref().map_or("null".into(), diag::quote);
            let target = match &field.base {
                skimra::ast::Base::Record(name) => diag::quote(name),
                _ => "null".into(),
            };
            format!(
                r#"{{"name":{},"label":{label},"target":{target}}}"#,
                diag::quote(&field.name)
            )
        });
        let fields = fields.collect::<Vec<_>>().join(",");
        let texts = |all: &[String]| {
            let all: Vec<_> = all.iter().map(|text| diag::quote(text)).collect();
            format!("[{}]", all.join(","))
        };
        let seen = data.seen.as_ref().map_or("null".into(), |seen| {
            let people: Vec<_> = seen.people.iter().map(|path| texts(path)).collect();
            format!(
                r#"{{"roles":{},"people":[{}]}}"#,
                texts(&seen.roles),
                people.join(",")
            )
        });
        format!(
            r#"{{"name":{},"seen":{seen},"fields":[{fields}]}}"#,
            diag::quote(&data.name)
        )
    });
    format!("[{}]", data.collect::<Vec<_>>().join(","))
}

fn api_of(mut args: Args) -> Result<(), String> {
    let mut check = args.values("--check")?;
    let ts = args.flag("--ts") || check.iter().any(|file| file.ends_with(".ts"));
    args.done()?;
    if check.len() > 1 {
        return Err("Use --check at most once.".into());
    }
    let source = read(&args.file)?;
    let program = checked(&args.file, &source)?;
    let schema = api::schema(&program);
    let output = if ts {
        typescript::module(&schema)
    } else {
        format!("{}\n", schema.json())
    };
    let Some(target) = check.pop() else {
        print!("{output}");
        return Ok(());
    };
    let existing = read(&target)?;
    if existing.replace("\r\n", "\n") == output {
        Ok(())
    } else {
        let how = if ts { " --ts" } else { "" };
        Err(format!(
            "{target} does not match the current API. Run skimra api {}{how} to update it.",
            args.file
        ))
    }
}

fn fmt_file(file: &str, check: bool) -> Result<(), String> {
    let source = read(file)?;
    checked(file, &source)?;
    let formatted = format::format(&source).map_err(|d| d.render(file, &source))?;
    if check {
        if formatted == source {
            return Ok(());
        }
        return Err(format!("{file} is not formatted. Run skimra fmt {file}."));
    }
    if formatted != source {
        replace_safely(Path::new(file), &formatted)?;
    }
    Ok(())
}

fn replace_safely(path: &Path, content: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("skimra");
    let pid = std::process::id();
    let mut attempt = 0u32;
    let (tmp_path, mut tmp_file) = loop {
        let candidate = parent.join(format!(".{name}.skimra-fmt-{pid}-{attempt}.tmp"));
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => break (candidate, file),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists && attempt < 1000 => attempt += 1,
            Err(e) => {
                return Err(format!(
                    "Cannot create temporary file beside {}: {e}",
                    path.display()
                ));
            }
        }
    };
    let write_res = tmp_file
        .write_all(content.as_bytes())
        .and_then(|()| tmp_file.sync_all());
    drop(tmp_file);
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Cannot write {}: {e}", path.display()));
    }
    if let Err(e) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Cannot replace {}: {e}", path.display()));
    }
    Ok(())
}

fn create_new(path: &Path) -> Result<(), String> {
    let mut file = match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            return Err(format!(
                "{} already exists. Choose another name so nothing is overwritten.",
                path.display()
            ));
        }
        Err(e) => return Err(format!("Cannot create {}: {e}", path.display())),
    };
    file.write_all(STARTER.as_bytes())
        .and_then(|()| file.sync_all())
        .map_err(|e| format!("Cannot write {}: {e}", path.display()))?;
    println!(
        "Created {}. Run skimra dev {} to try it.",
        path.display(),
        path.display()
    );
    Ok(())
}

fn reachable(live: &dev::Live) -> Result<(), String> {
    let name = live.address.strip_prefix("https://").unwrap_or("");
    let allowed = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':');
    if name.is_empty() || !name.chars().all(allowed) || name.ends_with(":443") {
        return Err(
            "The address must look like https://app.example.com, with nothing after the name."
                .into(),
        );
    }
    if live.cloudflare && live.certificate.is_some() {
        return Err("Choose one: --cloudflare, or your own --cert and --key.".into());
    }
    Ok(())
}

fn committed(file: &str) -> Result<String, String> {
    let path = Path::new(file);
    let name = path.file_name().ok_or("Give a file.")?.to_string_lossy();
    let folder = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let output = Command::new("git")
        .arg("-C")
        .arg(folder)
        .arg("show")
        .arg(format!("HEAD:./{name}"))
        .output()
        .map_err(|e| format!("Cannot start git: {e}"))?;
    if !output.status.success() {
        return Err("No earlier version in git. Give one with --from <old file>.".into());
    }
    String::from_utf8(output.stdout).map_err(|_| "The earlier version is not UTF-8.".into())
}

fn changes(file: &str, old: &str, new: &str, only: &[String]) -> Result<(), String> {
    let changes = diff::diff(old, new).map_err(|d| d.render(file, new))?;
    if changes.is_empty() {
        println!("Nothing has changed.");
    }
    let mut stop = vec![];
    for c in &changes {
        let note = if c.rewritten { "  rewritten" } else { "" };
        println!("{:<28} +{} -{}{note}", c.name, c.added, c.removed);
        if !only.is_empty() && !only.contains(&c.name) {
            stop.push(format!(
                "S050: {} changed but was not part of the task.",
                c.name
            ));
        }
        if c.rewritten {
            stop.push(format!(
                "S051: {} was almost entirely rewritten. Change only what is needed.",
                c.name
            ));
        }
    }
    if stop.is_empty() {
        Ok(())
    } else {
        Err(stop.join("\n"))
    }
}

/// Use Node's SHA-256, with a length prefix so the split between files is unambiguous.
fn fingerprint(old: &str, new: &str) -> Result<String, String> {
    use std::process::Stdio;
    let script = "const hash = require('node:crypto').createHash('sha256');
        process.stdin.on('data', chunk => hash.update(chunk));
        process.stdin.on('end', () => console.log(hash.digest('hex')));";
    let mut child = Command::new("node")
        .args(["-e", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Cannot start Node for the fingerprint: {e}"))?;
    let written = write!(
        child.stdin.take().expect("piped input"),
        "{}:{old}{new}",
        old.len()
    );
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    written.map_err(|e| e.to_string())?;
    let hash = String::from_utf8_lossy(&output.stdout);
    let hash = hash.trim();
    if !output.status.success() || hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("Cannot calculate a fingerprint.".into());
    }
    Ok(hash.into())
}

/// People only get to do more in a running app when somebody has read what changes. The version that
/// ran last is kept beside the app for that, so it does not depend on git or on who starts the app.
fn approved(
    file: &Path,
    source: &str,
    program: &ir::Program,
    accept: Option<String>,
) -> Result<(), String> {
    let kept = file.with_extension("approved");
    let old = match fs::read_to_string(&kept) {
        Ok(old) => old,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            println!(
                "This version is kept in {}. A later one that lets somebody do more has to be approved before it starts.",
                kept.display()
            );
            return replace_safely(&kept, source);
        }
        Err(e) => return Err(format!("Cannot read {}: {e}", kept.display())),
    };
    if old == source {
        return Ok(());
    }
    let told = match compile_earlier(&old) {
        Ok(earlier) => {
            let (before, now) = (rights::facts(&earlier)?, rights::facts(program)?);
            let (changes, notes) = report::review(&earlier, program, &before, &now);
            let review =
                notes.iter().any(|n| n.kind != "LESS") || changes.iter().any(|d| d.kind != "LESS");
            review.then(|| report::compared(&earlier, program, &changes, &notes))
        }
        // An older Skimra accepted it. What it allowed cannot be read any more.
        Err(_) => Some(format!(
            "The version that ran last is not accepted by this Skimra, so the two cannot be compared. Read all of skimra contract {}.\n",
            file.display()
        )),
    };
    if let Some(told) = told {
        let hash = fingerprint(&old, source)?;
        if accept.as_ref() != Some(&hash) {
            print!("{told}");
            return Err(format!(
                "The app was not started, because this version changes what people can do. When the person who is responsible has read the lines above, start it with --accept {hash}"
            ));
        }
    }
    replace_safely(&kept, source)
}

fn rights_of(mut args: Args) -> Result<(), String> {
    let json = args.flag("--json");
    let mut from = args.values("--from")?;
    let mut accept = args.values("--accept")?;
    args.done()?;
    if from.len() > 1 || accept.len() > 1 || (from.is_empty() && !accept.is_empty()) {
        return Err("Use one --from and at most one --accept with it.".into());
    }
    let source = read(&args.file)?;
    let program = checked(&args.file, &source)?;
    let facts = rights::facts(&program)?;
    let Some(file) = from.pop() else {
        if json {
            println!(
                "[{}]",
                facts
                    .iter()
                    .map(rights::Fact::json)
                    .collect::<Vec<_>>()
                    .join(",")
            );
        } else {
            print!("{}{}", contract::render(&program), rights::table(&facts));
        }
        return Ok(());
    };
    let old = if file == "git" {
        committed(&args.file)?
    } else {
        read(&file)?
    };
    let earlier = compile_earlier(&old).map_err(|diags| rendered(&file, &old, &diags))?;
    let previous = rights::facts(&earlier)?;
    let (changes, notes) = report::review(&earlier, &program, &previous, &facts);
    let review = notes.iter().any(|n| n.kind != "LESS") || changes.iter().any(|d| d.kind != "LESS");
    let hash = review.then(|| fingerprint(&old, &source)).transpose()?;
    if json {
        let items = changes
            .iter()
            .map(|d| {
                let before = d.before.map_or("null".into(), rights::Fact::json);
                format!(
                    r#"{{"kind":"{}","fact":{},"before":{before}}}"#,
                    d.kind,
                    d.fact.json()
                )
            })
            .collect::<Vec<_>>();
        let notes = notes.iter().map(|n| {
            let (kind, text) = (diag::quote(n.kind), diag::quote(&n.text));
            format!(r#"{{"kind":{kind},"text":{text}}}"#)
        });
        println!(
            r#"{{"changes":[{}],"notes":[{}],"fingerprint":{}}}"#,
            items.join(","),
            notes.collect::<Vec<_>>().join(","),
            hash.as_deref().map_or("null".into(), diag::quote)
        );
    } else {
        print!("{}", report::compared(&earlier, &program, &changes, &notes));
    }
    if accept.pop() != hash {
        return Err(hash.map_or("No change needs approval.".into(), |h| {
            format!("Review the change. To approve these two versions use --accept {h}")
        }));
    }
    Ok(())
}
