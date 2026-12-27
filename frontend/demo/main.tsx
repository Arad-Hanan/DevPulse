import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter, useLocation, useNavigate } from "react-router";
import { AppRoutes, createQueryClient } from "../src/App.js";
import "../src/styles.css";
import { connectToPage } from "./browser.js";
import "./demo.css";
import { createDemoServer } from "./server.js";

const REPOSITORY = "https://github.com/Arad-Hanan/DevPulse";
const EVENT_EVERY_MS = 4_000;

const server = createDemoServer();
connectToPage(server);

function DemoBar() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [, openProject, openIssue] = /^\/projects\/([^/]+)(?:\/issues\/([^/]+))?/.exec(pathname) ?? [];

  useEffect(() => {
    if (!openProject) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") server.repeatError(openProject, openIssue);
    }, EVENT_EVERY_MS);
    return () => clearInterval(timer);
  }, [openProject, openIssue]);

  function causeError() {
    const projectId = openProject ?? server.projectIds()[0];
    if (!projectId) return;
    server.newError(projectId);
    void navigate(`/projects/${projectId}`);
  }

  return (
    <aside className="demo-bar" aria-label="About this demo">
      <p>
        <strong>Demo.</strong>{" "}
        {pathname === "/login" || pathname === "/register"
          ? "Any email and password work here. Nothing is sent, so do not use real ones."
          : "The real dashboard with made-up errors. It runs only in your browser, and a reload starts again."}
      </p>
      <div className="button-row">
        <button type="button" className="primary" onClick={causeError}>
          Cause a new error
        </button>
        <a href={REPOSITORY}>Code on GitHub</a>
      </div>
    </aside>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={createQueryClient()}>
      <HashRouter>
        <DemoBar />
        <AppRoutes />
      </HashRouter>
    </QueryClientProvider>
  </StrictMode>,
);
