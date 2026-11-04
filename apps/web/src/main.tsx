import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.js";
import "./styles.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

const splash = document.getElementById("splash");
if (splash) {
  // Keep the splash for at least 1.5 seconds from navigation start. If the app
  // takes longer to boot, it stays up until the UI is ready.
  const remaining = Math.max(0, 1500 - performance.now());
  window.setTimeout(() => {
    splash.classList.add("done");
    document.body.classList.remove("splash-active");
    window.setTimeout(() => splash.remove(), 450);
  }, remaining);
}
