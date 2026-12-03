import React from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import App from "./App";
import reportWebVitals from "./reportWebVitals";
import { ThemeProvider } from './contexts/ThemeProvider';
import "bootstrap/dist/css/bootstrap.css";
import "./dialog-theme.css";
import { BrowserRouter } from "react-router-dom";
import { recordWebVital } from "./telemetry/webVitalsTelemetry";

async function main() {
  const root = ReactDOM.createRoot(
    document.getElementById("root") as HTMLElement
  );

  if (/^\/(oauth|account-access|integrations)\/native\/android\/callback$/.test(window.location.pathname)) {
    const { default: AndroidNativeCallbackPage } = await import('./pages/Auth/AndroidNativeCallbackPage');
    root.render(<AndroidNativeCallbackPage />);
    return;
  }

  root.render(
    <React.StrictMode>
      <BrowserRouter>
        <ThemeProvider>
          <App />
        </ThemeProvider>
      </BrowserRouter>
    </React.StrictMode>
  );

  void reportWebVitals(recordWebVital);
}

void main();
