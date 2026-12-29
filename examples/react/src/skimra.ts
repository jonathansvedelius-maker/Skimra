import { useEffect, useEffectEvent, useState } from "react";
// The same generated file as the page in Angular: `skimra api courses.skim --ts`.
import { type ApiName, type Apis, type SkimraClient, SkimraError, type SkimraListenStatus } from "../../angular/src/app/courses.api";

export * from "../../angular/src/app/courses.api";

/**
 * What the server gives, drawn again when somebody changes something.
 * `apis` has to be the same array each time, so keep it outside the component.
 */
export function useSkimra<K extends ApiName>(client: SkimraClient, apis: readonly K[], onSignedOut: () => void) {
  const [data, setData] = useState<Pick<Apis, K>>();
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<SkimraListenStatus>("connecting");
  const signedOut = useEffectEvent(onSignedOut);

  useEffect(() => {
    const stream = client.listen(apis, {
      onStatus: setStatus,
      onData: (now) => {
        setError(undefined);
        // Of another version, the data can have another form than the types say. The app hears of it through the client.
        if (!now.contractMismatch) setData(now.data);
      },
      onError: (err) => {
        if (err.status === 401 || err.status === 403) signedOut();
        else setError(err.message);
      },
    });
    return () => stream.close();
  }, [client, apis]);

  return { data, error, status };
}

/** One thing at a time that is sent to the server, and what went wrong with it. */
export function useSending(otherwise: string) {
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<{ message: string; field?: string }>();

  async function run(key: string, send: () => Promise<unknown>, done: () => void) {
    setBusy(key);
    setError(undefined);
    try {
      await send();
      done();
    } catch (err) {
      setError(err instanceof SkimraError ? { message: err.message, field: err.field } : { message: otherwise });
    } finally {
      setBusy(undefined);
    }
  }

  return { busy, error, setError, run };
}
