use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use skimra::diag::{json_list, quote};
use skimra::{codegen, compile};

const RUNTIME: &[(&str, &[u8])] = &[
    // Without it, a package.json above the app decides what kind of modules these are.
    ("package.json", br#"{ "type": "module" }"#),
    ("outbox.mjs", include_bytes!("../runtime/outbox.mjs")),
    ("site.mjs", include_bytes!("../runtime/site.mjs")),
    ("server.mjs", include_bytes!("../runtime/server.mjs")),
    ("openid.mjs", include_bytes!("../runtime/openid.mjs")),
    ("import.mjs", include_bytes!("../runtime/import.mjs")),
    ("accounts.mjs", include_bytes!("../runtime/accounts.mjs")),
    ("people.mjs", include_bytes!("../runtime/people.mjs")),
    ("owners.mjs", include_bytes!("../runtime/owners.mjs")),
    ("receipts.mjs", include_bytes!("../runtime/receipts.mjs")),
    ("steps.mjs", include_bytes!("../runtime/steps.mjs")),
    ("line.mjs", include_bytes!("../runtime/line.mjs")),
    ("keep.mjs", include_bytes!("../runtime/keep.mjs")),
    ("person.mjs", include_bytes!("../runtime/person.mjs")),
    ("backup.mjs", include_bytes!("../runtime/backup.mjs")),
    ("spaces.mjs", include_bytes!("../runtime/spaces.mjs")),
    ("users.mjs", include_bytes!("../runtime/users.mjs")),
    ("files.mjs", include_bytes!("../runtime/files.mjs")),
    ("secret.mjs", include_bytes!("../runtime/secret.mjs")),
    ("redact.mjs", include_bytes!("../runtime/redact.mjs")),
    ("client.js", include_bytes!("../runtime/client.js")),
    ("words.js", include_bytes!("../runtime/words.js")),
    ("aquilora.css", include_bytes!("../runtime/aquilora.css")),
    ("aquilora.svg", include_bytes!("../runtime/aquilora.svg")),
    ("geist-400.ttf", include_bytes!("../runtime/geist-400.ttf")),
    ("geist-500.ttf", include_bytes!("../runtime/geist-500.ttf")),
    ("geist-600.ttf", include_bytes!("../runtime/geist-600.ttf")),
    ("geist-OFL.txt", include_bytes!("../runtime/geist-OFL.txt")),
    ("skimra-LICENSE.txt", include_bytes!("../LICENSE")),
    ("skimra-NOTICE.txt", include_bytes!("../NOTICE")),
    ("style.css", include_bytes!("../runtime/style.css")),
    ("page.html", include_bytes!("../runtime/page.html")),
];
/// What `skimra test` runs. It is not among the files of an app, and there is little to write before
/// the script is there to remove its folder.
const TEST: [(&str, &[u8]); 3] = [
    (
        "trial-command.mjs",
        include_bytes!("../runtime/trial-command.mjs"),
    ),
    ("trial.mjs", include_bytes!("../runtime/trial.mjs")),
    (
        "trial-clock.mjs",
        include_bytes!("../runtime/trial-clock.mjs"),
    ),
];
const POLL: Duration = Duration::from_millis(5);
/// How long an editor gets to finish writing before an error is shown.
const SETTLE: Duration = Duration::from_millis(25);
/// A server that stops sooner than this would only stop again.
const STEADY: Duration = Duration::from_secs(10);
/// The longest wait before a server that keeps stopping is started again.
const LONGEST: Duration = Duration::from_secs(60);

fn install(file: &Path) -> Result<PathBuf, String> {
    let runtime = file.parent().unwrap_or(Path::new("")).join(".skimra");
    fs::create_dir_all(&runtime)
        .map_err(|e| format!("Cannot create {}: {e}", runtime.display()))?;
    for (name, content) in RUNTIME {
        place(&runtime.join(name), content).map_err(|e| format!("Cannot write {name}: {e}"))?;
    }
    Ok(runtime)
}

/// Manages accounts in the app's database. Works while the app is running.
pub fn user(file: &Path, port: u16, roles: &[String], words: &[String]) -> Result<(), String> {
    let status = Command::new("node")
        .arg(install(file)?.join("users.mjs"))
        .arg(file.with_extension("db"))
        .arg(port.to_string())
        .arg(roles.join(","))
        .args(words)
        .status()
        .map_err(|e| format!("Cannot start Node: {e}. Skimra requires Node 24."))?;
    if status.success() {
        Ok(())
    } else {
        Err("Nothing was changed.".into())
    }
}

/// Lists or removes the spaces of an app, or gives one a new code. `kind` is the data, its first field and the role.
pub fn spaces(
    file: &Path,
    port: u16,
    kind: [&str; 3],
    roles: &[String],
    words: &[String],
) -> Result<(), String> {
    let status = Command::new("node")
        .arg(install(file)?.join("spaces.mjs"))
        .arg("manage")
        .arg(file.with_extension("db"))
        .arg(port.to_string())
        .args(kind)
        .arg(roles.join(","))
        .args(words)
        .status()
        .map_err(|e| format!("Cannot start Node: {e}. Skimra requires Node 24."))?;
    if status.success() {
        Ok(())
    } else {
        Err("Nothing was changed.".into())
    }
}

/// Runs the steps against a server and a database that are only for this, in a temporary folder.
pub fn test(file: &Path, source: &str, steps: &Path, json: bool) -> Result<(), String> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let folder = std::env::temp_dir().join(format!("skimra-test-{}-{nanos}", std::process::id()));
    fs::create_dir(&folder).map_err(|e| format!("Cannot create {}: {e}", folder.display()))?;
    let passed = trial(&folder, file, source, steps, json);
    // The script removes the folder itself, since Ctrl+C also stops this process.
    // When the script is stopped by force, the server lets go of its files a moment later.
    for _ in 0..50 {
        if fs::remove_dir_all(&folder).is_ok() || !folder.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    match passed {
        Ok(true) => Ok(()),
        Ok(false) => Err("The test did not pass.".into()),
        Err(message) => Err(message),
    }
}

fn trial(
    folder: &Path,
    file: &Path,
    source: &str,
    steps: &Path,
    json: bool,
) -> Result<bool, String> {
    let app = folder.join("app.skim");
    fs::write(&app, source).map_err(|e| format!("Cannot write {}: {e}", app.display()))?;
    let binary = std::env::current_exe().map_err(|e| format!("Cannot find skimra: {e}"))?;
    for (name, content) in TEST {
        fs::write(folder.join(name), content).map_err(|e| format!("Cannot write {name}: {e}"))?;
    }
    let mut node = Command::new("node")
        .arg(folder.join("trial-command.mjs"))
        .args([&binary, folder, steps, file])
        .args(json.then_some("--json"))
        // A trial has a key of its own in its folder. The variable may lead to the one of a real app.
        .env_remove("SKIMRA_KEY")
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Cannot start Node: {e}. Skimra requires Node 24."))?;
    // wait() would close the pipe, which tells the script to stop.
    let _pipe = node.stdin.take();
    let status = node.wait().map_err(|e| format!("Node stopped: {e}"))?;
    Ok(status.success())
}

/// Writes what is stored about somebody to a file. `schema` says what the fields are called.
pub fn person(file: &Path, name: &str, schema: &str) -> Result<(), String> {
    let mut child = Command::new("node")
        .arg(install(file)?.join("person.mjs"))
        .arg(file.with_extension("db"))
        .arg(name)
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Cannot start Node: {e}. Skimra requires Node 24."))?;
    let written = child
        .stdin
        .take()
        .map(|mut pipe| pipe.write_all(schema.as_bytes()));
    let status = child.wait().map_err(|e| e.to_string())?;
    if status.success() && written.is_some_and(|w| w.is_ok()) {
        Ok(())
    } else {
        Err("Nothing was written.".into())
    }
}

/// Saves or restores a copy of the database.
pub fn backup(kind: &str, file: &Path, argument: &str) -> Result<(), String> {
    let status = Command::new("node")
        .arg(install(file)?.join("backup.mjs"))
        .arg(kind)
        .arg(file.with_extension("db"))
        .arg(argument)
        .status()
        .map_err(|e| format!("Cannot start Node: {e}. Skimra requires Node 24."))?;
    if status.success() {
        Ok(())
    } else {
        Err("Nothing was changed.".into())
    }
}

/// Imports a CSV table into a data declaration using the server's own rules and encryption.
pub fn import(
    file: &Path,
    code: &str,
    data: &str,
    csv: &Path,
    dry: bool,
    map: Option<&Path>,
    space: Option<&str>,
) -> Result<(), String> {
    let runtime = install(file)?;
    let text = |value: Option<&str>| value.map_or("null".into(), quote);
    let map_str = map.map(|p| p.to_string_lossy().into_owned());
    let csv_str = csv.to_string_lossy();
    let settings = format!(
        r#"{{"data":{},"csv":{},"dry":{dry},"map":{},"space":{}}}"#,
        quote(data),
        quote(&csv_str),
        text(map_str.as_deref()),
        text(space)
    );
    let mut child = Command::new("node")
        .arg(runtime.join("server.mjs"))
        .arg(file.with_extension("db"))
        .arg("0")
        .arg("import")
        .arg(settings)
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Cannot start Node: {e}. Skimra requires Node 24."))?;
    {
        let mut pipe = child
            .stdin
            .take()
            .ok_or("The importer does not accept data.")?;
        writeln!(pipe, "{{\"code\":{}}}", quote(code))
            .and_then(|()| pipe.flush())
            .map_err(|e| format!("Could not send app code to importer: {e}"))?;
    }
    let status = child
        .wait()
        .map_err(|e| format!("Could not wait for importer: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("Nothing was imported.".into())
    }
}

pub fn sent(file: &Path, words: &[String]) -> Result<(), String> {
    let status = Command::new("node")
        .arg(install(file)?.join("outbox.mjs"))
        .arg(file.with_extension("db"))
        .args(words)
        .status()
        .map_err(|e| format!("Cannot start Node: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("Cannot inspect or change the outgoing queue.".into())
    }
}

/// How an app is reached by others.
pub struct Web {
    pub connect: Option<String>,
    pub site: Option<String>,
    pub login: Option<String>,
    pub tokens: bool,
    /// Forms from people without an account, an hour to one app or space.
    pub forms: Option<u32>,
}

impl Web {
    fn json(&self) -> String {
        let site = self.site.as_deref().map_or("null".into(), quote);
        let connect = self.connect.as_deref().map_or("null".into(), quote);
        let login = self.login.as_deref().map_or("null".into(), quote);
        format!(
            r#"{{"site":{site},"login":{login},"connect":{connect},"tokens":{},"forms":{}}}"#,
            self.tokens,
            self.forms.map_or("null".into(), |n| n.to_string())
        )
    }

    pub fn check(&self, space: bool) -> Result<(), String> {
        if space && self.login.is_some() {
            return Err("--login cannot be used with an app with spaces.".into());
        }
        if space && self.tokens {
            return Err("--tokens cannot be used with an app with spaces.".into());
        }
        Ok(())
    }
}

pub struct Live {
    pub web: Web,
    pub address: String,
    pub cloudflare: bool,
    /// The files with the certificate and its key, when Skimra does the encryption itself.
    pub certificate: Option<(String, String)>,
    pub backups: Option<String>,
}

impl Live {
    fn json(&self) -> String {
        let text = |value: Option<&String>| value.map_or("null".into(), |v| quote(v));
        format!(
            "{{\"web\":{},\"address\":{},\"cloudflare\":{},\"cert\":{},\"key\":{},\"backups\":{}}}",
            self.web.json(),
            quote(&self.address),
            self.cloudflare,
            text(self.certificate.as_ref().map(|c| &c.0)),
            text(self.certificate.as_ref().map(|c| &c.1)),
            text(self.backups.as_ref())
        )
    }
}

/// Runs a finished app. The code is read once, and the server starts again if it stops by itself.
pub fn live(file: &Path, port: u16, live: &Live, code: &str) -> Result<(), String> {
    let runtime = install(file)?;
    let (mut ran, mut wait) = (false, Duration::ZERO);
    loop {
        let start = Instant::now();
        let mut child = Command::new("node")
            .arg(runtime.join("server.mjs"))
            .arg(file.with_extension("db"))
            .arg(port.to_string())
            .arg("quiet")
            .arg(live.json())
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Cannot start Node: {e}. Skimra requires Node 24."))?;
        let pipe = child.stdin.as_mut();
        let pipe = pipe.ok_or("The server does not accept data.")?;
        let sent = writeln!(pipe, "{{\"code\":{}}}", quote(code)).and_then(|()| pipe.flush());
        // wait() would close the pipe, which tells the server to stop.
        while matches!(child.try_wait(), Ok(None)) {
            sleep(SETTLE);
        }
        let lived = sent.map_or(Duration::ZERO, |()| start.elapsed());
        wait = again(ran, lived, wait).ok_or("The app could not start.")?;
        ran |= lived >= STEADY;
        eprintln!("The server stopped and is started again.");
        sleep(wait);
    }
}

/// How long to wait before starting a stopped server again, or None when it never ran. One that has
/// run is always started again, so that nobody can take the app down for good by stopping it twice.
fn again(ran: bool, lived: Duration, last: Duration) -> Option<Duration> {
    if lived >= STEADY {
        return Some(Duration::ZERO);
    }
    ran.then(|| (last * 2).clamp(Duration::from_secs(1), LONGEST))
}

pub fn run(file: &Path, port: u16, open: bool, web: &Web) -> Result<(), String> {
    let mut source =
        fs::read_to_string(file).map_err(|e| format!("Cannot read {}: {e}", file.display()))?;
    if (web.tokens || web.login.is_some())
        && let Ok(program) = compile(&source)
    {
        web.check(program.space.is_some())?;
    }
    let runtime = install(file)?;
    let mut child = Command::new("node")
        .arg(runtime.join("server.mjs"))
        .arg(file.with_extension("db"))
        .arg(port.to_string())
        .arg(if open { "open" } else { "quiet" })
        .arg(format!(r#"{{"web":{}}}"#, web.json()))
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Cannot start Node: {e}. Skimra requires Node 24."))?;
    let mut pipe = child
        .stdin
        .take()
        .ok_or("The server does not accept data.")?;

    send(&mut pipe, file, &source)?;
    let mut stamp = modified(file);
    loop {
        sleep(POLL);
        stopped(&mut child)?;
        let now = modified(file);
        if now.is_none() || now == stamp {
            continue;
        }
        let Ok(mut text) = fs::read_to_string(file) else {
            continue;
        };
        stamp = now;
        if compile(&text).is_err() {
            sleep(SETTLE);
            stamp = modified(file);
            match fs::read_to_string(file) {
                Ok(settled) => text = settled,
                Err(_) => continue,
            }
        }
        if text != source {
            source = text;
            send(&mut pipe, file, &source)?;
        }
    }
}

fn modified(file: &Path) -> Option<(SystemTime, u64)> {
    let meta = fs::metadata(file).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

fn stopped(child: &mut Child) -> Result<(), String> {
    match child.try_wait() {
        Ok(None) => Ok(()),
        _ => Err("The server stopped.".into()),
    }
}

fn send(pipe: &mut ChildStdin, file: &Path, source: &str) -> Result<(), String> {
    let start = Instant::now();
    let message = match compile(source) {
        Ok(program) => {
            let code = codegen::program(&program);
            println!(
                "Accepted in {:.2} ms",
                start.elapsed().as_secs_f64() * 1000.0
            );
            format!("{{\"code\":{}}}", quote(&code))
        }
        Err(diags) => {
            for diag in &diags {
                eprintln!("{}", diag.render(&file.display().to_string(), source));
            }
            format!("{{\"errors\":{}}}", json_list(&diags, source))
        }
    };
    writeln!(pipe, "{message}")
        .and_then(|()| pipe.flush())
        .map_err(|_| "The server stopped.".into())
}

/// Another app in the same folder can be reading the file, so it is replaced in one step.
fn place(path: &Path, content: &[u8]) -> std::io::Result<()> {
    if fs::read(path).is_ok_and(|now| now == content) {
        return Ok(());
    }
    let new = path.with_extension(format!("{}.new", std::process::id()));
    fs::write(&new, content)?;
    let placed = fs::rename(&new, path);
    if placed.is_err() {
        let _ = fs::remove_file(&new);
        // The other app may have put the same file there first.
        if fs::read(path).is_ok_and(|now| now == content) {
            return Ok(());
        }
    }
    placed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_that_has_run_is_started_again_however_often_it_stops() {
        let (short, long, none) = (Duration::from_secs(1), STEADY, Duration::ZERO);
        assert_eq!(again(false, short, none), None);
        assert_eq!(again(false, long, none), Some(none));
        assert_eq!(again(true, short, none), Some(Duration::from_secs(1)));
        assert_eq!(
            again(true, short, Duration::from_secs(8)),
            Some(Duration::from_secs(16))
        );
        assert_eq!(again(true, short, LONGEST), Some(LONGEST));
        assert_eq!(again(true, long, LONGEST), Some(none));
    }
}
