import type { SubmitEvent } from "react";
import { type SkimraClient, useSending } from "./skimra";

export function Login({ client, onSignedIn }: { client: SkimraClient; onSignedIn: () => void }) {
  const { busy, error, setError, run } = useSending("Det gick inte att logga in just nu.");

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const typed = new FormData(event.currentTarget);
    const name = String(typed.get("name")).trim();
    const password = String(typed.get("password"));
    if (!name || !password) return setError({ message: "Fyll i både namn och lösenord." });
    void run("login", () => client.login(name, password), onSignedIn);
  }

  const wrong = error && { "aria-invalid": true, "aria-describedby": "login-error" };
  return (
    <section className="card login-card" aria-labelledby="login-heading">
      <h2 id="login-heading">Logga in</h2>
      <p className="lead">Logga in för att anmäla dig till kurser eller se dina grupper.</p>
      {error && <div id="login-error" className="banner banner-error" role="alert">{error.message}</div>}
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="login-name">Namn</label>
          <input id="login-name" name="name" autoComplete="username" required {...wrong} />
        </div>
        <div className="field">
          <label htmlFor="login-password">Lösenord</label>
          <input id="login-password" name="password" type="password" autoComplete="current-password" required {...wrong} />
        </div>
        <button className="btn-primary" type="submit" disabled={!!busy}>{busy ? "Loggar in…" : "Logga in"}</button>
      </form>
    </section>
  );
}
