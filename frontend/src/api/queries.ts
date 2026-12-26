import {
  environmentsSchema,
  eventPageSchema,
  eventStatsSchema,
  issuePageSchema,
  issueSchema,
  projectSchema,
  userSchema,
  type IssueStatus,
  type LoginInput,
  type RegisterInput,
  type StatsPeriod,
  type User,
} from "@devpulse/shared";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { request, requestNothing, RequestError } from "./client.js";

export const keys = {
  me: ["me"] as const,
  projects: ["projects"] as const,
  project: (id: string) => ["projects", id] as const,
  issues: (projectId: string) => ["issues", projectId] as const,
  environments: (projectId: string) => ["environments", projectId] as const,
  issue: (id: string) => ["issue", id] as const,
  stats: (id: string) => ["stats", id] as const,
  events: (issueId: string) => ["events", issueId] as const,
};

export const withCursor = (path: string, params: Record<string, string | null | undefined>) => {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) if (value) query.set(name, value);
  return query.size ? `${path}?${query}` : path;
};

/** The logged-in user, or null. */
export const useMe = () =>
  useQuery({
    queryKey: keys.me,
    queryFn: () =>
      request(userSchema, "/auth/me").catch((err: unknown) => {
        if (err instanceof RequestError && err.status === 401) return null;
        throw err;
      }),
    staleTime: Infinity,
  });

/** Drops everything cached for the previous user. `me` is updated in place, because the screen is watching it. */
function switchUser(client: QueryClient, user: User | null) {
  client.removeQueries({ predicate: (query) => query.queryKey[0] !== keys.me[0] });
  client.setQueryData(keys.me, user);
}

function useStartSession<Input>(path: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: Input) => request(userSchema, path, { method: "POST", body }),
    onSuccess: (user) => {
      switchUser(client, user);
    },
  });
}

export const useLogin = () => useStartSession<LoginInput>("/auth/login");
export const useRegister = () => useStartSession<RegisterInput>("/auth/register");

export function useLogout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => requestNothing("/auth/logout", "POST"),
    onSuccess: () => switchUser(client, null),
  });
}

export const useProjects = () =>
  useQuery({ queryKey: keys.projects, queryFn: () => request(projectSchema.array(), "/projects") });

export const useProject = (id: string) =>
  useQuery({
    queryKey: keys.project(id),
    queryFn: () => request(projectSchema, `/projects/${encodeURIComponent(id)}`),
  });

export function useCreateProject() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => request(projectSchema, "/projects", { method: "POST", body: { name } }),
    onSuccess: (project) => {
      client.setQueryData(keys.project(project.id), project);
      return client.invalidateQueries({ queryKey: keys.projects, exact: true });
    },
  });
}

export const useIssues = (projectId: string, status: IssueStatus | undefined, search: string, environment: string) =>
  useInfiniteQuery({
    queryKey: [...keys.issues(projectId), status ?? "ALL", search, environment],
    queryFn: ({ pageParam }) =>
      request(
        issuePageSchema,
        withCursor(`/projects/${encodeURIComponent(projectId)}/issues`, { status, search, environment, cursor: pageParam }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });

/** Loaded at intervals and not on live updates, because a new environment is rare and finding it reads all issues. */
export const useEnvironments = (projectId: string) =>
  useQuery({
    queryKey: keys.environments(projectId),
    queryFn: () => request(environmentsSchema, `/projects/${encodeURIComponent(projectId)}/environments`),
    refetchInterval: 30_000,
  });

/** Whether the project has ever received an error. Checked once, when its page opens. */
export const useHasIssues = (projectId: string) =>
  useQuery({
    queryKey: ["has-issues", projectId],
    queryFn: async () => {
      const page = await request(issuePageSchema, `/projects/${encodeURIComponent(projectId)}/issues?limit=1`);
      return page.items.length > 0;
    },
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

export const useEventStats = (source: "projects" | "issues", id: string, period: StatsPeriod) =>
  useQuery({
    queryKey: [...keys.stats(id), period],
    queryFn: async () => {
      const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
      const path = withCursor(`/${source}/${encodeURIComponent(id)}/stats`, { period, timeZone });
      return { ...(await request(eventStatsSchema, path)), period };
    },
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });

export const useIssue = (id: string) =>
  useQuery({ queryKey: keys.issue(id), queryFn: () => request(issueSchema, `/issues/${encodeURIComponent(id)}`) });

export const useEvents = (issueId: string) =>
  useInfiniteQuery({
    queryKey: keys.events(issueId),
    queryFn: ({ pageParam }) =>
      request(eventPageSchema, withCursor(`/issues/${encodeURIComponent(issueId)}/events`, { cursor: pageParam })),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });

export function useUpdateIssueStatus(issueId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (status: IssueStatus) =>
      request(issueSchema, `/issues/${encodeURIComponent(issueId)}`, { method: "PATCH", body: { status } }),
    onSuccess: (issue) => {
      client.setQueryData(keys.issue(issue.id), issue);
      return client.invalidateQueries({ queryKey: keys.issues(issue.projectId) });
    },
  });
}
