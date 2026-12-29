import { useEffect, useState } from "react";
import { Leader } from "./Leader";
import { Login } from "./Login";
import { Participant } from "./Participant";
import { SkimraClient, type SkimraUser } from "./skimra";

export function App() {
  const [outdated, setOutdated] = useState(false);
  const [client] = useState(() => new SkimraClient({ onContractMismatch: () => setOutdated(true) }));
  /** Undefined until the server has said who this is, and null for nobody. */
  const [user, setUser] = useState<SkimraUser | null>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState({ text: "" });
  const [asked, setAsked] = useState(0);

  const askAgain = () => {
    setError("");
    setUser(undefined);
    setAsked((n) => n + 1);
  };

  useEffect(() => {
    const stop = new AbortController();
    client.me({ signal: stop.signal }).then(
      (me) => stop.signal.aborted || setUser(me.user),
      () => stop.signal.aborted || setError("Kunde inte nå servern."),
    );
    return () => stop.abort();
  }, [client, asked]);

  useEffect(() => {
    if (!notice.text) return;
    const timer = setTimeout(() => setNotice({ text: "" }), 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  const announce = (text: string) => setNotice({ text });

  async function logout() {
    setError("");
    try {
      await client.logout();
      setUser(null);
      announce("Du är utloggad.");
    } catch {
      setError("Det gick inte att logga ut.");
    }
  }

  function content() {
    // Nothing is drawn from a server of another version.
    if (outdated) return null;
    if (user === undefined) {
      if (error) return <button type="button" onClick={askAgain}>Försök igen</button>;
      return <div className="loading-box" aria-busy="true" role="status">Laddar kurser…</div>;
    }
    if (user === null) {
      const signedIn = () => {
        announce("");
        askAgain();
      };
      return <Login client={client} onSignedIn={signedIn} />;
    }
    switch (user.role) {
      case "Participant":
        return <Participant client={client} announce={announce} onSignedOut={askAgain} />;
      case "Leader":
        return <Leader client={client} announce={announce} onSignedOut={askAgain} />;
      case "Office":
        return (
          <section className="card">
            <h2>Ingen vy för den här rollen</h2>
            <p className="lead">Den här exempelsidan är byggd för deltagare och kursledare.</p>
          </section>
        );
    }
  }

  return (
    <>
      <a className="skip-link" href="#main-content">Hoppa till innehållet</a>
      <header className="topbar">
        <div className="topbar-inner">
          <h1 className="brand-title">Kurser</h1>
          {user && (
            <div className="user-bar">
              <span className="user-pill">
                <strong>{user.name}</strong>
                <span className="user-role">{user.label}</span>
              </span>
              <button type="button" className="btn-quiet" onClick={logout}>Logga ut</button>
            </div>
          )}
        </div>
      </header>
      <main id="main-content" className="shell" tabIndex={-1}>
        <div role="status">{notice.text && <div className="banner banner-ok">{notice.text}</div>}</div>
        {outdated && (
          <div className="banner banner-warn" role="alert">
            <strong>Sidan behöver laddas om</strong>
            Servern har en annan version av kursernas gränssnitt än den här sidan byggdes för. Ladda om webbläsaren eller bygg om sidan.
          </div>
        )}
        {error && <div className="banner banner-error" role="alert">{error}</div>}
        {content()}
      </main>
    </>
  );
}
