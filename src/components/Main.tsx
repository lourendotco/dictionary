import { useEffect, useRef } from "react";
import { worker, onWorker } from "../webworker/worker";

export default function Main() {
  const searchReqIdRef = useRef(0);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const offSearch = onWorker(
      "search_results",
      // @ts-expect-error msg type is unknown
      (msg: { requestId: number; results?: { xmlText: string }[] }) => {
        if (msg.requestId !== searchReqIdRef.current) return; // ignore stale
        const results = msg.results ?? [];
        if (results.length === 0) {
          ref.current!.innerHTML = "No results";
          return;
        }
        const html = results.map((r) => r.xmlText ?? "").join("");
        ref.current!.innerHTML = html;
      },
    );

    return () => {
      offSearch();
    };
  }, []);
  const search = (q: string) => {
    searchReqIdRef.current += 1;
    const requestId = searchReqIdRef.current;
    worker.postMessage({
      type: "search_title_prefix",
      q,
      limit: 10,
      requestId,
    });
  };
  const onSearchInput: React.ChangeEventHandler<
    HTMLInputElement,
    HTMLInputElement
  > = (e) => {
    const q = e.target.value ?? "";
    search(q);
  };
  return (
    <div className="flex-1 flex flex-col px-4">
      <input
        type="search"
        dir="RTL"
        className="w-full border-[0.5px] rounded-2xl px-2 py-1"
        onChange={onSearchInput}
        placeholder="חיפוש"
      />
      <div
        ref={ref}
        id="results"
        className="prose max-w-none flex-1 overflow-y-auto"
      />
    </div>
  );
}
