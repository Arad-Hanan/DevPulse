import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { RequestError } from "./api/client.js";
import { keys } from "./api/queries.js";
import { RequireGuest, RequireUser } from "./features/auth/guards.js";
import { LoginPage, RegisterPage } from "./pages/AuthPages.js";
import { IssuePage } from "./pages/IssuePage.js";
import { ProjectPage } from "./pages/ProjectPage.js";
import { ProjectSettingsPage } from "./pages/ProjectSettingsPage.js";
import { ProjectsPage } from "./pages/ProjectsPage.js";

export function createQueryClient(): QueryClient {
  // An expired session sends the user to the login page, whichever request noticed it.
  const onError = (err: unknown) => {
    if (err instanceof RequestError && err.status === 401) client.setQueryData(keys.me, null);
  };
  const client = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        // Retry only when the server did not give a clear answer.
        retry: (failures, err) => failures < 2 && !(err instanceof RequestError && err.status >= 400 && err.status < 500),
      },
    },
  });
  return client;
}

export const AppRoutes = () => (
  <Routes>
    <Route element={<RequireGuest />}>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
    </Route>
    <Route element={<RequireUser />}>
      <Route path="/projects" element={<ProjectsPage />} />
      <Route path="/projects/:projectId" element={<ProjectPage />} />
      <Route path="/projects/:projectId/settings" element={<ProjectSettingsPage />} />
      <Route path="/projects/:projectId/issues/:issueId" element={<IssuePage />} />
    </Route>
    <Route path="*" element={<Navigate to="/projects" replace />} />
  </Routes>
);

const queryClient = createQueryClient();

export const App = () => (
  <QueryClientProvider client={queryClient}>
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  </QueryClientProvider>
);
