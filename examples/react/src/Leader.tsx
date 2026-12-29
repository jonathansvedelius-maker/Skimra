import { type SkimraButton, type SkimraClient, useSending, useSkimra } from "./skimra";
import { Stream } from "./Stream";

const APIS = ["MyGroups"] as const;
const COURSE = { Öppen: "ok", Pågår: "accent", Avslutad: "muted", Inställd: "danger" };
const ENTRY = { Anmäld: "ok", Genomförd: "accent", Utebliven: "warn" };

interface Props {
  client: SkimraClient;
  announce: (text: string) => void;
  onSignedOut: () => void;
}

export function Leader({ client, announce, onSignedOut }: Props) {
  const { data, error, status } = useSkimra(client, APIS, onSignedOut);
  const sending = useSending("Det gick inte att uppdatera deltagaren.");
  const mark = (id: number, button: SkimraButton<void, false>, said: string) =>
    sending.run(String(id), () => client.press(button), () => announce(said));

  return (
    <section className="stack" aria-labelledby="leader-heading">
      <h2 id="leader-heading">Kurser du leder</h2>
      <Stream loaded={!!data} error={error} status={status} />
      {sending.error && <div className="banner banner-error" role="alert">{sending.error.message}</div>}
      {data?.MyGroups.courses.items.length === 0 && <div className="card"><p className="empty">Du leder ingen kurs.</p></div>}
      {data?.MyGroups.courses.items.map((course) => (
        <article key={course.id} className="card">
          <div className="item-head">
            <div>
              <h3>{course.name}</h3>
              <p className="meta">Startar {course.starts}</p>
            </div>
            <span className={`badge badge-${COURSE[course.status]}`}>{course.status}</span>
          </div>
          <div className="course-entries">
            {!course.entries.items.length && <p className="empty">Ingen är anmäld än.</p>}
            {course.entries.items.map(({ id, owner, wish, status, absent, done }) => (
              <div key={id} className="entry-row">
                <div className="entry-info">
                  <span className="entry-name">{owner}</span>
                  {wish && <span className="meta">Önskemål: {wish}</span>}
                  <span><span className={`badge badge-${ENTRY[status]}`}>{status}</span></span>
                </div>
                <div className="actions">
                  {absent && (
                    <button type="button" className="btn-quiet" disabled={sending.busy === String(id)} onClick={() => mark(id, absent, "Markerad som utebliven.")}>
                      Utebliven
                    </button>
                  )}
                  {done && (
                    <button type="button" className="btn-primary" disabled={sending.busy === String(id)} onClick={() => mark(id, done, "Markerad som genomförd.")}>
                      Genomförd
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </article>
      ))}
    </section>
  );
}
