import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { HelperProvider } from "./state";
import "./styles.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <HelperProvider>
      <App />
    </HelperProvider>
  </React.StrictMode>,
);
