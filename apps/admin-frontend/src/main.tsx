import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import reportWebVitals from "./reportWebVitals";
import { ThemeProvider as AppThemeProvider, ThemeContext } from "./contexts/ThemeContext";
import { ThemeProvider as MUIThemeProvider } from "@mui/material/styles";
import { CssBaseline } from '@mui/material';
import "bootstrap/dist/css/bootstrap.css";
import './index.css';
import './styles/admin.css';
import { createAdminTheme } from './styles/adminTheme';
import { BrowserRouter } from "react-router-dom";
import { appBasePath } from "./config/basePath";

function main() {
  const root = ReactDOM.createRoot(
    document.getElementById("root") as HTMLElement
  );

  root.render(
    <React.StrictMode>
      <AppThemeProvider>
        <ThemeContext.Consumer>
          {({ theme }) => {
            const muiTheme = createAdminTheme(theme);

            return (
              <MUIThemeProvider theme={muiTheme}>
                <CssBaseline />
                <BrowserRouter basename={appBasePath || undefined}>
                  <App />
                </BrowserRouter>
              </MUIThemeProvider>
            );
          }}
        </ThemeContext.Consumer>
      </AppThemeProvider>
    </React.StrictMode>
  );

  void reportWebVitals();
}

main();
