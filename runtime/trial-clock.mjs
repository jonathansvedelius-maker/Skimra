// Moves the clock of an app that a trial runs. It is loaded before the server, and only by `skimra test`:
// it is not among the files of an app, so nothing in the server can move a clock.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const HERE = import.meta.url;
const LOOK = 20;

// How many milliseconds ahead the clock is. Written whole, or somebody could read half a number.
function put(path, value) {
  writeFileSync(`${path}.new`, String(value));
  for (let left = 100; ; left--) {
    try {
      return renameSync(`${path}.new`, path);
    } catch (error) {
      // Windows does not replace a file while somebody else reads it, and that is over in a moment.
      if (!left || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}
function ahead(path) {
  try {
    return Number(readFileSync(path, "utf8"));
  } catch {
    return 0;
  }
}

// For the trial: what the programs it starts need, and how it moves their clock.
export function clockBeside(file) {
  const path = join(dirname(file), "trial.clock");
  const now = () => Date.now() + ahead(path);
  return {
    env: { ...process.env, SKIMRA_TRIAL_CLOCK: path, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${HERE}`.trim() },
    now,
    // Resolves when the server has done what it does as time goes.
    async move(time) {
      const offset = time - Date.now();
      put(path, offset);
      while (ahead(`${path}.done`) !== offset) await new Promise((done) => setTimeout(done, LOOK));
    },
  };
}

function follow(path) {
  const real = Date.now;
  const every = [];
  let offset = ahead(path);
  Date.now = () => real() + offset;
  globalThis.Date = new Proxy(Date, {
    construct: (target, args, made) => Reflect.construct(target, args.length ? args : [target.now()], made),
    apply: (target) => new target(target.now()).toString(),
  });

  const repeat = globalThis.setInterval;
  globalThis.setInterval = (work, ...rest) => {
    every.push(work);
    return repeat(work, ...rest);
  };
  let busy = false;
  repeat(async () => {
    const wanted = ahead(path);
    if (busy || wanted === offset) return;
    busy = true;
    offset = wanted;
    // What the server does every hour or so. Twice, because one that had begun before may have looked at the old date.
    for (let round = 0; round < 2; round++) for (const work of every) await work();
    put(`${path}.done`, offset);
    busy = false;
  }, LOOK).unref();
}

if (process.env.SKIMRA_TRIAL_CLOCK) follow(process.env.SKIMRA_TRIAL_CLOCK);
