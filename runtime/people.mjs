// The page People: whoever has a role with `invites` lets others in. The page decides nothing, all of it is
// tested here again.
import { AccountError, cleanName } from "./accounts.mjs";

// The roles that somebody may let in.
export function invitable(app, user) {
  const all = app?.invites ?? {};
  if (!user || !Object.hasOwn(all, user.role)) return [];
  // Whoever has the role for some days may not give it, or another that lets people in, to a new account for ever.
  return user.ends ? all[user.role].filter((role) => role !== user.role && !Object.hasOwn(all, role)) : all[user.role];
}

// The accounts that they may see and change: those with such a role, also when it ends, and never their own.
export const reachable = (accounts, roles, user) =>
  accounts.list().filter((account) => roles.includes(account.role) && (!account.after || roles.includes(account.after)) && account.name !== user.name);

// Adds, changes or removes an account. Returns the code of a new setup link, when there is one.
export function changePeople(db, accounts, app, token, input, beforeAdding) {
  db.exec("BEGIN IMMEDIATE");
  try {
    // Who asks is read in the same step as the change. Whoever was removed a moment ago removes nobody, and
    // nobody changes their own account, so somebody who can invite is always left.
    const user = accounts.who(token);
    const roles = invitable(app, user);
    if (!roles.length) throw new AccountError(403, "You cannot use this.");
    const code = change(accounts, roles, user, input, beforeAdding);
    db.exec("COMMIT");
    return code;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function change(accounts, roles, user, input, beforeAdding) {
  const refused = new AccountError(403, "You cannot change this account.");
  if (input.do === "add") {
    if (!roles.includes(input.role)) throw refused;
    beforeAdding();
    return accounts.add(input.name, input.role, user.name);
  }
  const name = cleanName(input.name);
  // An account that they may not see gets the same answer as one that does not exist.
  const account = reachable(accounts, roles, user).find((one) => one.name === name);
  if (!account) throw refused;
  if (input.do === "link") {
    // Otherwise they could get in as somebody and see what is only that person's.
    if (account.used) throw new AccountError(403, "They have already been in. Only whoever runs the app can give them a new link.");
    return accounts.reset(name, user.name);
  }
  if (input.do === "remove") return void accounts.remove(name, user.name);
  if (input.do !== "role" || !roles.includes(input.role)) throw refused;
  // Only whoever runs the app decides for how long, so an end stays.
  accounts.setRole(name, input.role, user.name, undefined, true);
  // A link that was not used would now lead to the new role, in the hands of whoever kept it.
  accounts.signOut(name);
}
