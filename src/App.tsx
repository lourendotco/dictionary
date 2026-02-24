import { use, useState } from "react";
import Header from "./components/Header";
import Settings from "./components/Settings";
import Main from "./components/Main";
import { ensureInit } from "./webworker/worker";

function App() {
  const initInfo = use<{ hasDict: boolean; dictSize?: number }>(ensureInit());
  console.log("initInfo", initInfo);
  const [settings, setSettings] = useState(initInfo.hasDict ? false : true);

  return (
    <div className="flex flex-col h-dvh pb-[env(safe-area-inset-bottom)] overflow-hidden">
      <Header settings={settings} setSettings={setSettings} />
      {settings ? <Settings /> : <Main />}
    </div>
  );
}

export default App;
