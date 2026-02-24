import { use } from "react";
import { worker } from "../webworker/worker";

const readyPromise = new Promise((res) => {
    worker.postMessage({ type: "init" });
    worker.onmessage = (event) => {
        if (event.data.type === "init_done") {
            res(true);
        }
    };
});

export default function Main() {
  use(readyPromise);
  return <div>ready</div>;
}
