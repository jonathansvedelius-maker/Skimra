// The browser carries a short-lived ticket that only this server can read. An attempt takes no memory here,
// so nobody can push out the attempts of others.
import { createCipheriv, createDecipheriv, createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { AccountError, cleanName } from "./accounts.mjs";
import { word } from "./words.js";

const random = () => randomBytes(32).toString("base64url");
const hash = (text) => createHash("sha256").update(text).digest();
const text = (value) => typeof value === "string" && value.trim() && !/[\x00-\x1f\x7f]/.test(value);
const lifetime = 300;

function requireThat(ok) {
  if (!ok) throw new Error("Login failed.");
}

async function json(url, body) {
  const response = await fetch(url, { method: body ? "POST" : "GET", body, redirect: "error", signal: AbortSignal.timeout(4000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Login failed.");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    requireThat(size <= 256 * 1024);
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)));
}

function decode(part) {
  const bytes = Buffer.from(part, "base64url");
  requireThat(bytes.toString("base64url") === part);
  return JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes));
}

function verified(token, keys, issuer, client, nonce) {
  const parts = token.split(".");
  requireThat(parts.length === 3);
  const [head, body, signature] = parts;
  const { alg, kid, crit, b64 } = decode(head);
  requireThat(alg === "RS256" && text(kid) && crit === undefined && b64 === undefined);
  const matches = keys.filter((k) => k.kid === kid && k.kty === "RSA" && (k.use ?? "sig") === "sig" && (k.alg ?? alg) === alg);
  requireThat(matches.length === 1);
  const key = createPublicKey({ key: matches[0], format: "jwk" });
  const bits = key.asymmetricKeyDetails.modulusLength;
  requireThat(bits >= 2048 && bits <= 8192);
  const bytes = Buffer.from(signature, "base64url");
  requireThat(bytes.toString("base64url") === signature && verify("RSA-SHA256", Buffer.from(head + "." + body), key, bytes));
  const claims = decode(body);
  const { iss, sub, aud, azp, iat, exp, nbf } = claims;
  const now = Math.floor(Date.now() / 1000);
  requireThat(iss === issuer && claims.nonce === nonce && typeof sub === "string" && /^[\x21-\x7e]{1,255}$/.test(sub));
  requireThat(aud === client || (Array.isArray(aud) && aud.length === 1 && aud[0] === client));
  requireThat(azp === undefined || azp === client);
  requireThat(Number.isSafeInteger(iat) && iat >= now - lifetime && iat <= now + 30);
  requireThat(Number.isSafeInteger(exp) && exp > now && exp > iat);
  requireThat(nbf === undefined || (Number.isSafeInteger(nbf) && nbf <= now));
  return claims;
}

export function loginPolicy(db, openid) {
  // A session from a previous login policy cannot stand in for a new login.
  const policy = openid?.policy ?? "";
  const old = db.prepare("SELECT value FROM _settings WHERE name = 'login'").get()?.value ?? "";
  if (old !== policy) {
    db.exec("DELETE FROM _sessions");
    db.prepare("INSERT OR REPLACE INTO _settings VALUES ('login', ?)").run(policy);
  }
}

export function openLogin(file, site, live) {
  function read(path) {
    const real = realpathSync.native(path);
    if (site) requireThat(!real.toLowerCase().startsWith(realpathSync.native(site).toLowerCase() + sep));
    return readFileSync(real, "utf8").trim();
  }
  function endpoint(value) {
    requireThat(text(value));
    const url = new URL(value);
    const local = !live && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    requireThat(url.protocol === "https:" || (local && url.protocol === "http:"));
    requireThat(!url.username && !url.password && !url.hash);
    return url;
  }

  const { label, issuer, client, secretFile, passwords, groups } = JSON.parse(read(file));
  requireThat(text(label) && label.length <= 64 && text(client) && typeof passwords === "boolean");
  requireThat(!endpoint(issuer).search && !/[?#]/.test(issuer));
  const secret = read(resolve(dirname(file), secretFile));
  requireThat(text(secret));
  if (groups !== undefined) {
    requireThat(groups && typeof groups === "object" && !Array.isArray(groups) && Object.keys(groups).length);
    requireThat(Object.entries(groups).every(([id, role]) => text(id) && text(role)));
  }

  const ticketKey = randomBytes(32);
  function seal(attempt) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", ticketKey, iv);
    return Buffer.concat([iv, cipher.update(JSON.stringify(attempt)), cipher.final(), cipher.getAuthTag()]).toString("base64url");
  }
  function unseal(ticket) {
    const bytes = Buffer.from(ticket ?? "", "base64url");
    requireThat(bytes.length > 28 && bytes.length < 2048);
    const decipher = createDecipheriv("aes-256-gcm", ticketKey, bytes.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(bytes.subarray(-16));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString());
  }

  // Tickets that came back. The issuer takes a code once too, so forgetting the oldest lets nobody in.
  const spent = new Map();
  function spend(state, until) {
    requireThat(!spent.has(state));
    for (const [old, end] of spent) {
      if (end > Date.now() && spent.size < 10_000) break;
      spent.delete(old);
    }
    spent.set(state, until);
  }

  // Read once for everybody who logs in at the same time, and kept for a while.
  let found = null;
  function discovery() {
    if (found && found.until > Date.now()) return found.info;
    const info = json(issuer.replace(/\/$/, "") + "/.well-known/openid-configuration").then((data) => {
      requireThat(data.issuer === issuer);
      return { url: endpoint(data.authorization_endpoint).href, token: endpoint(data.token_endpoint), keys: endpoint(data.jwks_uri) };
    });
    const mine = (found = { info, until: Date.now() + lifetime * 1000 });
    info.catch(() => found === mine && (found = null));
    return info;
  }

  let active = 0;
  async function limited(work) {
    requireThat(active < 16);
    active++;
    try {
      return await work();
    } finally {
      active--;
    }
  }

  async function begin(origin, code) {
    requireThat(!code || (typeof code === "string" && /^[\w-]{43}$/.test(code)));
    const url = new URL((await discovery()).url);
    const state = random(), nonce = random(), verifier = random();
    const redirect = origin + "/openid/callback";
    const params = {
      client_id: client, redirect_uri: redirect, response_type: "code", scope: "openid profile email",
      state, nonce, code_challenge_method: "S256", code_challenge: hash(verifier).toString("base64url"),
    };
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    return { ticket: seal({ state, nonce, verifier, redirect, code, until: Date.now() + lifetime * 1000 }), url: url.href };
  }

  async function finish(ticket, query) {
    const { state, nonce, verifier, redirect, code, until } = unseal(ticket);
    requireThat(until > Date.now());
    spend(state, until);
    requireThat(!query.has("error"));
    requireThat(query.getAll("state").length === 1 && query.get("state") === state);
    requireThat(query.getAll("code").length === 1 && text(query.get("code")));
    requireThat(!query.has("iss") || query.get("iss") === issuer);
    const { token, keys } = await discovery();
    const body = new URLSearchParams({
      client_id: client, client_secret: secret, grant_type: "authorization_code",
      code: query.get("code"), redirect_uri: redirect, code_verifier: verifier,
    });
    const result = await json(token, body);
    requireThat(typeof result.id_token === "string");
    const claims = verified(result.id_token, (await json(keys)).keys, issuer, client, nonce);
    return { claims, code };
  }

  // What the log of permissions says when a group at the other service decided.
  const SERVICE = "the login service";

  // Inside the same write transaction as checking the link. A refusal after losing a
  // group must commit the sign-out, so it returns null instead of throwing.
  function admit(db, accounts, roles, { claims, code }) {
    const identity = hash(JSON.stringify([issuer, claims.sub]));
    const known = db.prepare("SELECT name FROM _openid JOIN _people ON person = id WHERE identity = ?").get(identity);
    let role;
    if (groups) {
      const ids = claims.groups;
      const complete = Array.isArray(ids) && ids.every(text) && !claims.hasgroups && !claims._claim_names?.groups;
      const found = new Set(complete ? ids.filter((id) => Object.hasOwn(groups, id)).map((id) => groups[id]) : []);
      if (found.size !== 1) {
        if (known) accounts.forget(known.name);
        return null;
      }
      [role] = found;
    }
    let name = known?.name;
    if (code) {
      name = accounts.invited(code);
      requireThat(name && !known);
    } else if (!known) {
      requireThat(groups);
      const raw = claims.preferred_username ?? claims.email ?? claims.sub;
      requireThat(text(raw));
      name = cleanName(raw);
      accounts.add(name, role, SERVICE);
    }
    const user = db.prepare("SELECT id, role_now(role, ends, after) AS role FROM _people JOIN _users USING(name) WHERE name = ?").get(name);
    requireThat(user && roles.includes(role ?? user.role));
    if (!known) {
      db.prepare("INSERT INTO _openid VALUES (?, ?)").run(user.id, identity);
      db.prepare("UPDATE _users SET used = 1 WHERE name = ?").run(name);
      accounts.forget(name);
    }
    if (role && role !== user.role) {
      accounts.forget(name);
      accounts.setRole(name, role, SERVICE);
    }
    return accounts.session(name);
  }

  async function handle(request, response, input, { origin, cookieName, cookie, protect }, accept) {
    const name = cookieName + "-login";
    const headers = { ...protect, "cache-control": "no-store" };
    if (request.method === "POST" && request.url === "/openid") {
      try {
        const { ticket, url } = await begin(origin, input.code);
        const temporary = name + "=" + ticket + "; HttpOnly; SameSite=Lax; Path=/; Max-Age=300" + (live ? "; Secure" : "");
        response.writeHead(200, { ...headers, "content-type": "application/json", "set-cookie": temporary });
        return response.end(JSON.stringify({ url }));
      } catch {
        throw new AccountError(403, "Could not log in. Try again.");
      }
    }
    if (request.method === "GET" && request.url.startsWith("/openid/callback?")) {
      const ticket = request.headers.cookie?.split(/; */).find((part) => part.startsWith(name + "="))?.slice(name.length + 1);
      const home = site ? "/skimra/" : "/";
      const denied = () => response.writeHead(303, { ...headers, location: home + "#login-failed" }).end();
      try {
        const login = await limited(() => finish(ticket, new URL(request.url, origin).searchParams));
        const made = accept(login);
        if (made) return response.writeHead(303, { ...headers, location: home, "set-cookie": cookie(made) }).end();
      } catch {
        // Never repeat an issuer response, a code or a claim in a page or a log.
        return denied();
      }
      return denied();
    }
    throw new AccountError(404, "The page does not exist.");
  }

  return {
    options: { label, passwords, automatic: !!groups },
    handle,
    admit,
    check(app) {
      if (app.space || !app.roles.length) throw new Error("--login needs an app with accounts.");
      for (const [id, role] of Object.entries(groups ?? {})) {
        if (!app.roles.includes(role)) throw new Error("Unknown role in --login groups.");
        console.log(word(app.language, "Group {id} can log in as {role}.", { id, role }));
      }
    },
    policy: hash(JSON.stringify([issuer, client, passwords, groups])).toString("hex"),
  };
}
