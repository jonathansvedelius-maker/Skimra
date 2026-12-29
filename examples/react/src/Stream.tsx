import type { SkimraListenStatus } from "./skimra";

/** What to say about the connection, above what it gave. */
export function Stream({ loaded, error, status }: { loaded: boolean; error?: string; status: SkimraListenStatus }) {
  return (
    <>
      {error && <div className="banner banner-error" role="alert">{error}</div>}
      {loaded && status === "reconnecting" && <p className="conn-dot" role="status">Återansluter…</p>}
      {!loaded && !error && <div className="loading-box" aria-busy="true" role="status">Laddar kurser…</div>}
    </>
  );
}
