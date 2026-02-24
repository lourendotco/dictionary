import { useEffect, useState } from "react";
import { ensureInit, onWorker, resetInit, worker } from "../webworker/worker";

async function swCommand(message: { type: string }) {
  if (!('serviceWorker' in navigator)) throw new Error('SW not supported');

  // Ensure there is a ready/active SW controlling the page
  const reg = await navigator.serviceWorker.ready;

  // reg.active is usually what you want (the controlling worker)
  if (!reg.active) throw new Error('No active service worker');

  reg.active.postMessage(message);
}



export default function Settings() {
  const [usedStorage, setUsedStorage] = useState(0);
  const [status, setStatus] = useState("Ready");

  useEffect(() => {
    navigator.storage.estimate().then((estimate) => {
      setUsedStorage(estimate?.usage || 0);
    });
  }, []);

  useEffect(() => {
    const offStatus = onWorker("status", (msg) => {
      // @ts-expect-error msg type is unknown
      setStatus(msg.text ?? "");
    });

    // done with ingest
    const offDone = onWorker("done", (msg) => {
      setStatus(
        // @ts-expect-error msg type is unknown
        `Done. Stored ${Number(msg.stored ?? 0).toLocaleString()} entries.`,
      );
      resetInit();
      ensureInit().catch((e) => {
        setStatus(`Error: ${e.message}`);
      });
    });

    const offProgress = onWorker("progress", (msg) => {
      // @ts-expect-error msg type is unknown
      setStatus(`Stored ${Number(msg.stored ?? 0).toLocaleString()} entries…`);
    });

    const offError = onWorker("error", (msg) => {
      // @ts-expect-error msg type is unknown
      console.error(msg.error);
    });

    return () => {
      offStatus();
      offDone();
      offProgress();
      offError();
    };
  }, []);

  const updateSW = () => {
    swCommand({ type: 'DELETE_CACHE' });
  };

  const handleFile = (file: File) => {
    worker.postMessage({
      type: "ingest",
      file,
      batchSize: 5000,
      compressionLevel: 3,
      trainCount: 1000,
    });
  };

  return (
    <div className="p-10 font-sans">
      <div>Status: {status}</div>
      <div>Storage: {(usedStorage / 1024 / 1024).toFixed(2)} MB</div>
      <button
        onClick={updateSW}
        className="px-2 mt-2 border-[0.5px] cursor-pointer rounded-xs block"
      >
        Delete App Cache
      </button>
      <label
        htmlFor="upload"
        className="mt-2 px-2 border-[0.5px] cursor-pointer rounded-xs block w-fit"
      >
        Upload Dictionary
      </label>
      <input
        id="upload"
        type="file"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleFile(f);
          e.target.value = "";
        }}
      ></input>
    </div>
  );
}
