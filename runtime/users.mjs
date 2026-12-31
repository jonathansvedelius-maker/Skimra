// The command line for accounts: skimra user <file> ...
import { DatabaseSync } from "node:sqlite";
import { AccountError, openAccounts } from "./accounts.mjs";

const [, , databasePath, port, roleList, command = "list", name, role, ...rest] = process.argv;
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
  added: ({ name, role }) => `${name} was added as ${role}`,
  role: ({ name, role, was }) => `${name} went from ${was} to ${role}`,
  link: ({ name, role }) => `${name}, ${role}, got a new link to log in with`,
  removed: ({ name, was }) => `${name} was removed, and had been ${was}`,
};

let db;
try {
  const wanted = { list: 0, log: 0, add: 2, role: 2, reset: 1, remove: 1 }[command];
  const given = [name, role, ...rest].filter((word) => word !== undefined).length;
  if (wanted === undefined || given !== wanted) {
    throw new AccountError(400, "Use list, log, add <name> <role>, role <name> <role>, reset <name> or remove <name>.");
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
      const note = roles.includes(user.role) ? "" : "  (the role no longer exists)";
      console.log(`${user.name}  ${user.role}${user.ready ? "" : "  (has no way in yet)"}${note}`);
    }
  } else if (command === "log") {
    const all = accounts.given();
    if (!all.length) console.log("Nobody has been given anything in the last 90 days.");
    for (const one of all) console.log(`${time(one.at)}  ${said[one.what](one)}, by ${one.by ?? "whoever runs the app"}`);
  } else if (command === "add") {
    link(accounts.add(name, knownRole()));
  } else if (command === "role") {
    accounts.setRole(name, knownRole());
    console.log("The role is changed.");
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
