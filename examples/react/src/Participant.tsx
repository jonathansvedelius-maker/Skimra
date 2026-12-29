import { type SubmitEvent, useState } from "react";
import { type MyCourses, type Offers, type SkimraClient, useSending, useSkimra } from "./skimra";
import { Stream } from "./Stream";

const APIS = ["Offers", "MyCourses"] as const;

interface Props {
  client: SkimraClient;
  announce: (text: string) => void;
}

export function Participant({ client, announce, onSignedOut }: Props & { onSignedOut: () => void }) {
  const { data, error, status } = useSkimra(client, APIS, onSignedOut);
  return (
    <>
      <Stream loaded={!!data} error={error} status={status} />
      {data && (
        <div className="grid-two">
          <div className="stack">
            <SignUp client={client} announce={announce} form={data.Offers.add} />
            <OpenCourses courses={data.Offers.courses.items} />
          </div>
          <Mine client={client} announce={announce} entries={data.MyCourses.entries.items} />
        </div>
      )}
    </>
  );
}

function SignUp({ client, announce, form }: Props & { form: Offers["add"] }) {
  const { busy, error, setError, run } = useSending("Anmälan kunde inte sparas.");
  const courses = form.fields.find((field) => field.name === "course")?.choices ?? [];

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const typed = new FormData(element);
    const course = String(typed.get("course"));
    const wish = String(typed.get("wish")).trim() || null;
    if (!course) return setError({ message: "Välj en kurs först.", field: "course" });
    void run("add", () => client.send(form, { course, wish }), () => {
      element.reset();
      announce("Anmälan är sparad.");
    });
  }

  const wrong = (field: string) => error?.field === field && { "aria-invalid": true, "aria-describedby": "signup-error" };
  return (
    <section className="card" aria-labelledby="signup-heading">
      <h2 id="signup-heading">Anmäl dig till en kurs</h2>
      <p className="lead">Är kursen full ställs du i kö. Du får platsen av dig själv när någon avbokar.</p>
      {error && <div id="signup-error" className="banner banner-error" role="alert">{error.message}</div>}
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="entry-course">Kurs</label>
          <select id="entry-course" name="course" {...wrong("course")}>
            <option value="">Välj en kurs…</option>
            {courses.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="entry-wish">Önskemål <span className="optional-note">(valfritt)</span></label>
          <input id="entry-wish" name="wish" {...wrong("wish")} />
        </div>
        <button className="btn-primary" type="submit" disabled={!!busy || !courses.length}>{busy ? "Skickar…" : "Anmäl mig"}</button>
      </form>
    </section>
  );
}

function OpenCourses({ courses }: { courses: Offers["courses"]["items"] }) {
  return (
    <section className="card" aria-labelledby="open-courses-heading">
      <h2 id="open-courses-heading">Öppna kurser</h2>
      {!courses.length && <p className="empty">Inga kurser är öppna för anmälan just nu.</p>}
      <ul className="item-list">
        {courses.map((course) => (
          <li key={course.id} className="item-card">
            <div className="item-head">
              <h3>{course.name}</h3>
              {course.taken >= course.seats
                ? <span className="badge badge-warn">Fullsatt</span>
                : <span className="badge badge-ok">Platser kvar</span>}
            </div>
            <p className="meta">Startar {course.starts}</p>
            <p className="meta">
              {course.taken} av {course.seats} platser är tagna{course.waiting ? ` · ${course.waiting} i kö` : ""}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

type Entry = MyCourses["entries"]["items"][number];

function badge(entry: Entry): [look: string, text: string] | undefined {
  if (entry.courseStatus === "Inställd") return ["danger", "Inställd"];
  if (entry.status === "Genomförd") return ["accent", "Genomförd"];
  if (entry.status === "Utebliven") return ["muted", "Utebliven"];
  if (entry.placed) return ["ok", "Du har plats"];
  if (entry.waiting > 0) return ["warn", `Köplats ${entry.waiting}`];
  return undefined;
}

function Mine({ client, announce, entries }: Props & { entries: Entry[] }) {
  const { busy, error, run } = useSending("Det gick inte att avboka.");
  const [sure, setSure] = useState<number>();

  return (
    <section className="card" aria-labelledby="my-courses-heading">
      <h2 id="my-courses-heading">Mina kurser</h2>
      {error && <div className="banner banner-error" role="alert">{error.message}</div>}
      {!entries.length && <p className="empty">Du har inte anmält dig till någon kurs.</p>}
      <ul className="item-list">
        {entries.map((entry) => {
          const [look, text] = badge(entry) ?? [];
          const { cancel } = entry;
          return (
            <li key={entry.id} className="item-card" onKeyDown={(event) => event.key === "Escape" && setSure(undefined)}>
              <div className="item-head">
                <h3>{entry.course}</h3>
                {text && <span className={`badge badge-${look}`}>{text}</span>}
              </div>
              <p className="meta">Startar {entry.starts}</p>
              {entry.wish && <p className="wish">Önskemål: {entry.wish}</p>}
              {/* The button is there only when the rules let this person cancel. */}
              {cancel && (
                <div className="actions">
                  {sure === entry.id ? (
                    <>
                      <button
                        type="button"
                        className="btn-danger-solid"
                        disabled={!!busy}
                        onClick={() => run("cancel", () => client.press(cancel), () => announce("Anmälan är avbokad."))}
                      >
                        {busy ? "Avbokar…" : "Bekräfta avbokning"}
                      </button>
                      <button type="button" className="btn-quiet" disabled={!!busy} onClick={() => setSure(undefined)}>Behåll</button>
                    </>
                  ) : (
                    <button type="button" className="btn-danger" onClick={() => setSure(entry.id)}>Avboka</button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
