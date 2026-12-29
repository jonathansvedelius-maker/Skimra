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

try {
  const wanted = { list: 0, add: 2, role: 2, reset: 1, remove: 1 }[command];
  const given = [name, role, ...rest].filter((word) => word !== undefined).length;
  if (wanted === undefined || given !== wanted) {
    throw new AccountError(400, "Use list, add <name> <role>, role <name> <role>, reset <name> or remove <name>.");
  }
  const accounts = openAccounts(new DatabaseSync(databasePath, { timeout: 5000 }));
  address = accounts.address() ?? address;
  if (command === "list") {
    const users = accounts.list();
    if (!users.length) console.log("No users yet.");
    for (const user of users) {
      const note = roles.includes(user.role) ? "" : "  (the role no longer exists)";
      console.log(`${user.name}  ${user.role}${user.ready ? "" : "  (has no way in yet)"}${note}`);
    }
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
} catch (error) {
  console.error(error instanceof AccountError ? error.message : `The database cannot be used: ${error.message}`);
  process.exitCode = 1;
}
