import { useEffect, useState } from "react";

export default function Settings() {
  const [usedStorage, setUsedStorage] = useState(0);
  useEffect(() => {
    navigator.storage.estimate().then((estimate) => {
      setUsedStorage(estimate?.usage || 0);
    });
  }, []);
  const updateSW = () => {
    navigator.serviceWorker.ready.then((registration) => {
      registration.update();
    });
    
  };
  return (
    <div className="p-10">
      <div>Storage: {(usedStorage / 1024 / 1024).toFixed(2)} MB</div>
      <button onClick={updateSW} className="px-2 mt-2 border-[0.5px] cursor-pointer rounded-xs">
        Update Service Worker
      </button>
    </div>
  );
}
