import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/space-grotesk/400.css";
import "@fontsource/space-grotesk/600.css";
import "@fontsource/space-grotesk/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/600.css";
import "@fontsource/jetbrains-mono/700.css";
import "./theme.css";
import "./app.css";
import { OperatorConsole } from "./pages/OperatorConsole.tsx";

const root = document.getElementById("root");
if (!root) throw new Error("operator.html has no #root");
createRoot(root).render(
  <StrictMode>
    <header className="topbar"><span className="brand"><span aria-hidden="true" />Arkade Heroes</span></header>
    <main className="content"><OperatorConsole /></main>
  </StrictMode>,
);
