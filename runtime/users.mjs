// The command line for accounts: skimra user <file> ...
import { DatabaseSync } from "node:sqlite";
import { AccountError, openAccounts } from "./accounts.mjs";

const [, , databasePath, port, roleList, command = "list", ...words] = process.argv;
// `--days 7` can stand anywhere after the command.
const at = words.indexOf("--days");
const limited = at < 0 ? [] : words.splice(at, 2);
const days = limited.length ? (/^\d{1,5}$/.test(limited[1] ?? "") ? Number(limited[1]) : 0) : undefined;
const [name, role, ...rest] = words;
const roles = roleList.split(",");

let address = `http://localhost:${port}`;

function link(code) {
  console.log("Send this link to the user. It works once, for 24 hours, and lets them set up their account:");
  console.log(`${address}/#setup=${code}`);
}

function knownRole() {
  if (!roles.includes(role)) throw new AccountError(400, `The role must be one of: ${roles.join(", ")}.`);
  return role;
}

const two = (n) => String(n).padStart(2, "0");
const time = (at) => {
  const day = new Date(at);
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())} ${two(day.getHours())}:${two(day.getMinutes())}`;
};
const said = {
  added: ({ name, role, ends }) => `${name} was added as ${role}${ends ? ` until ${time(ends)}` : ""}`,
  role: ({ name, role, was, ends }) => `${name} went from ${was || "no role"} to ${role}${ends ? ` until ${time(ends)}` : ""}`,
  ended: ({ name, role, was }) => `${name} was ${was} until now, and ${role ? `is ${role} again` : "is no longer let in"}`,
  opened: ({ name, role, ends, purpose }) => `${name} opened ${purpose} as ${role} until ${time(ends)}`,
  link: ({ name, role }) => `${name}, ${role || "with no role"}, got a new link to log in with`,
  removed: ({ name, was }) => `${name} was removed, and had ${was ? `been ${was}` : "no role"}`,
};

let db;
try {
  const wanted = { list: 0, log: 0, add: 2, role: 2, reset: 1, remove: 1 }[command];
  const given = [name, role, ...rest].filter((word) => word !== undefined).length;
  if (wanted === undefined || given !== wanted || (limited.length && wanted !== 2)) {
    throw new AccountError(400, "Use list, log, add <name> <role>, role <name> <role>, both also with --days <days>, reset <name> or remove <name>.");
  }
  db = new DatabaseSync(databasePath, { timeout: 5000 });
  const accounts = openAccounts(db);
  // The change and what the log says about it are stored together.
  db.exec("BEGIN IMMEDIATE");
  address = accounts.address() ?? address;
  if (command === "list") {
    const users = accounts.list();
    if (!users.length) console.log("No users yet.");
    for (const user of users) {
      const note = !user.role ? "  (is no longer let in)" : roles.includes(user.role) ? "" : "  (the role no longer exists)";
      const then = user.ends ? `  until ${time(user.ends)}, then ${user.after ?? "not let in"}` : "";
      console.log(`${user.name}  ${user.role || "-"}${then}${user.ready ? "" : "  (has no way in yet)"}${note}`);
    }
  } else if (command === "log") {
    const all = accounts.given();
    if (!all.length) console.log("Nobody has been given or has opened anything in the last 90 days.");
    for (const one of all) console.log(`${time(one.at)}  ${said[one.what](one)}${["ended", "opened"].includes(one.what) ? "" : `, by ${one.by ?? "whoever runs the app"}`}`);
  } else if (command === "add") {
    link(accounts.add(name, knownRole(), undefined, days));
  } else if (command === "role") {
    const after = accounts.setRole(name, knownRole(), undefined, days);
    console.log(!days ? "The role is changed." : `The role is changed. After ${days} days ${after ? `they are ${after} again` : "they are no longer let in"}.`);
  } else if (command === "reset") {
    link(accounts.reset(name));
  } else {
    accounts.remove(name);
    console.log("The user is removed.");
  }
  db.exec("COMMIT");
} catch (error) {
  if (db?.isTransaction) db.exec("ROLLBACK");
  console.error(error instanceof AccountError ? error.message : `The database cannot be used: ${error.message}`);
  process.exitCode = 1;
}
