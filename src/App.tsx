import { Suspense, useState } from "react";
import Header from "./components/Header";
import Settings from "./components/Settings";
import Main from "./components/Main";

function App() {
  const [settings, setSettings] = useState(false);

  return (
    <div className="flex flex-col font-sans">
      <Header settings={settings} setSettings={setSettings} />
      {settings ? (
        <Settings />
      ) : (
        <Suspense fallback={<div>loading</div>}>
          <Main />
        </Suspense>
      )}
    </div>
  );
}

export default App;
