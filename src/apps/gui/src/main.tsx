import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initExternalLinks } from "./external";
import { connect, initDocument } from "./store";
import { windowModule } from "./views/debug/live/bridge";
import { isModule } from "./views/debug/live/protocol";
import "./styles.css";

initDocument();
const root = createRoot(document.getElementById("root")!);
if (isModule(windowModule)) {
  const Module = lazy(() => import("./views/debug/live/Module"));
  root.render(
    <StrictMode>
      <Suspense fallback={null}>
        <Module id={windowModule} />
      </Suspense>
    </StrictMode>,
  );
} else {
  initExternalLinks();
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  void connect();
}
