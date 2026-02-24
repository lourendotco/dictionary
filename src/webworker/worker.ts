import ParserWorker from "./parser.worker.js?worker";

export const worker = new ParserWorker();

const subsByType = new Map<string, Set<(arg0: unknown) => void>>();

export function onWorker(type: string, fn: (arg0: unknown) => void) {
  let set = subsByType.get(type);
  if (!set) {
    subsByType.set(type, (set = new Set()));
  }
  set.add(fn);
  return () => set.delete(fn);
}

worker.addEventListener("message", (event) => {
  const msg = event.data;
  const set = subsByType.get(msg.type);
  if (set) {
    for (const fn of set) {
      fn(msg);
    }
  }
});

let initPromise: Promise<{ hasDict: boolean; dictSize?: number }> | null = null;

export function ensureInit() {
  if (initPromise) return initPromise;

  initPromise = new Promise((resolve, reject) => {
    const offDone = onWorker("init_done", (msg) => {
      offDone();
      offErr();
      resolve(msg as unknown as { hasDict: boolean; dictSize?: number }); // { type:"init_done", hasDict, dictSize, ... }
    });

    const offErr = onWorker("error", (msg) => {
      offDone();
      offErr();
      // @ts-expect-error -- msg is unknown
      reject(new Error(msg.error ?? "Worker error"));
    });

    worker.postMessage({ type: "init" });
  });

  return initPromise;
}

export function resetInit() {
  initPromise = null;
}
