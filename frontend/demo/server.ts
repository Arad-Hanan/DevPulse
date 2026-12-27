import {
  createAlertRuleSchema, createProjectSchema, issueListQuerySchema, statsQuerySchema, updateAlertRuleSchema, updateIssueSchema, updateProjectSchema,
  type AlertRule, type Event, type EventStack, type EventStats, type Issue, type IssueStatus, type LiveMessage, type Project, type SourceMapSettings,
} from "@devpulse/shared";
import { z } from "zod";
import { BROWSERS, PROJECTS, type ErrorTemplate, type ProjectTemplate } from "./data.js";

const DAY_MS = 24 * 60 * 60 * 1_000;
const RETENTION_DAYS = 30;
const EVENTS_PER_PAGE = 50;

interface DemoIssue {
  id: string;
  number: number;
  template: ErrorTemplate;
  status: IssueStatus;
  /** When each event happened, oldest first. Everything else about an event follows from its place in this list. */
  times: number[];
}

interface DemoProject {
  project: Project;
  template: ProjectTemplate;
  issues: DemoIssue[];
  alerts: AlertRule[];
  sourceMaps: SourceMapSettings;
}

class NotFound extends Error {}

const makeId = (a: number, b: number) => `${a.toString(16).padStart(8, "0")}-0000-4000-8000-${b.toString(16).padStart(12, "0")}`;
const randomText = () => crypto.randomUUID().replaceAll("-", "");
const iso = (time: number) => new Date(time).toISOString();
const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(Math.random() * list.length)];

/**
 * Plays the part of the API, the worker and the database, inside the page. It answers the requests of the real
 * dashboard from memory, so a reload starts again. Nothing leaves the browser.
 */
export function createDemoServer(now = Date.now) {
  let projects: DemoProject[] = [];
  let lastNumber = 0;
  let user: { id: string; email: string; name: null } | null = { id: makeId(1, 0), email: "visitor@example.com", name: null };
  const listeners = new Map<string, Set<(message: LiveMessage) => void>>();

  function addProject(name: string, template: ProjectTemplate): DemoProject {
    const added: DemoProject = {
      template,
      issues: [],
      alerts: [],
      project: { id: makeId(2, ++lastNumber), name, apiKey: `dp_demo_${randomText()}`.slice(0, 35), allowedOrigins: [], createdAt: iso(now()) },
      sourceMaps: { token: null, files: 0, releases: 0, bytes: 0, maxBytes: 200_000_000, retentionDays: 90 },
    };
    projects = [added, ...projects];
    return added;
  }

  function addIssue(owner: DemoProject, template: ErrorTemplate): DemoIssue {
    const number = ++lastNumber;
    const issue: DemoIssue = { id: makeId(3, number), number, template, status: "UNRESOLVED", times: [] };
    owner.issues.push(issue);
    return issue;
  }

  for (const template of PROJECTS.toReversed()) {
    const added = addProject(template.name, template);
    added.project.createdAt = iso(now() - RETENTION_DAYS * DAY_MS);
    if (!template.isServer) {
      added.sourceMaps = { ...added.sourceMaps, token: { createdAt: iso(now() - 20 * DAY_MS) }, files: 24, releases: 6, bytes: 8_412_330 };
      added.alerts.push({
        id: makeId(4, ++lastNumber), url: "https://hooks.example.com/devpulse", secret: randomText(), onNew: true, onReturned: true, enabled: true,
        createdAt: iso(now() - 20 * DAY_MS),
        lastDelivery: { reason: "NEW", status: "SENT", error: null, createdAt: iso(now() - 2 * DAY_MS) },
      });
    }
    for (const error of template.errors) {
      Object.assign(addIssue(added, error), { status: error.status ?? "UNRESOLVED", times: pastEvents(error, now()) });
    }
  }

  /** Counts a new event, as the worker does, and tells the open pages. */
  function addEvent(owner: DemoProject, issue: DemoIssue) {
    const reason = issue.times.length === 0 ? "NEW" : issue.status === "RESOLVED" ? "RETURNED" : null;
    issue.times.push(now());
    if (issue.status === "RESOLVED") issue.status = "UNRESOLVED";
    for (const rule of owner.alerts) {
      if (rule.enabled && ((reason === "NEW" && rule.onNew) || (reason === "RETURNED" && rule.onReturned))) {
        rule.lastDelivery = { reason, status: "SENT", error: null, createdAt: iso(now()) };
      }
    }
    announce(owner, issue);
  }

  function announce({ project }: DemoProject, issue: DemoIssue) {
    const message: LiveMessage = { type: "issue.changed", projectId: project.id, issueId: issue.id };
    for (const listener of listeners.get(project.id) ?? []) listener(message);
  }

  const findProject = (id: string) => projects.find(({ project }) => project.id === id) ?? fail();
  function findIssue(id: string) {
    for (const owner of projects) {
      const issue = owner.issues.find((candidate) => candidate.id === id);
      if (issue) return { owner, issue };
    }
    return fail();
  }

  const routes: [method: string, path: RegExp, answer: (ids: string[], query: URLSearchParams, body: unknown) => unknown][] = [
    ["GET", /^\/auth\/me$/, () => user],
    ["POST", /^\/auth\/(?:login|register)$/, () => (user = { id: makeId(1, 0), email: "visitor@example.com", name: null })],
    ["POST", /^\/auth\/logout$/, () => void (user = null)],
    ["GET", /^\/usage$/, () => ({ maxBytes: 200_000_000, refusedUntil: null })],
    ["GET", /^\/projects$/, () => projects.map(({ project }) => project)],
    // New projects get the errors of the web shop when the visitor sends some.
    ["POST", /^\/projects$/, (_ids, _query, body) => addProject(createProjectSchema.parse(body).name, PROJECTS[0]!).project],
    ["GET", /^\/projects\/([^/]+)$/, ([id]) => findProject(id!).project],
    ["PATCH", /^\/projects\/([^/]+)$/, ([id], _query, body) => Object.assign(findProject(id!).project, updateProjectSchema.parse(body))],
    ["DELETE", /^\/projects\/([^/]+)$/, ([id]) => void (projects = projects.filter((owner) => owner !== findProject(id!)))],
    ["POST", /^\/projects\/([^/]+)\/rotate-key$/, ([id]) => Object.assign(findProject(id!).project, { apiKey: `dp_demo_${randomText()}`.slice(0, 35) })],
    ["GET", /^\/projects\/([^/]+)\/environments$/, ([id]) => [...new Set(findProject(id!).issues.flatMap(environmentsOf))].sort()],
    ["GET", /^\/projects\/([^/]+)\/issues$/, ([id], query) => {
      const owner = findProject(id!);
      const { status, search, environment, limit } = issueListQuerySchema.parse(Object.fromEntries(query));
      const items = owner.issues
        .map((issue) => toIssue(owner, issue))
        .filter((issue) => !status || issue.status === status)
        .filter((issue) => !search || issue.title.toLowerCase().includes(search.toLowerCase()))
        .filter((issue) => !environment || issue.environments.includes(environment))
        .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
      return { items: items.slice(0, limit), nextCursor: null };
    }],
    ["GET", /^\/projects\/([^/]+)\/stats$/, ([id], query) => countEvents(findProject(id!).issues.flatMap(({ times }) => times), query, now())],
    ["GET", /^\/projects\/([^/]+)\/alerts$/, ([id]) => findProject(id!).alerts],
    ["POST", /^\/projects\/([^/]+)\/alerts$/, ([id], _query, body) => {
      const rule: AlertRule = { ...createAlertRuleSchema.parse(body), id: makeId(4, ++lastNumber), secret: randomText(), createdAt: iso(now()), lastDelivery: null };
      findProject(id!).alerts.push(rule);
      return rule;
    }],
    ["PATCH", /^\/projects\/([^/]+)\/alerts\/([^/]+)$/, ([id, ruleId], _query, body) => {
      const rule = findProject(id!).alerts.find((candidate) => candidate.id === ruleId) ?? fail();
      return Object.assign(rule, updateAlertRuleSchema.parse(body));
    }],
    ["DELETE", /^\/projects\/([^/]+)\/alerts\/([^/]+)$/, ([id, ruleId]) => {
      const owner = findProject(id!);
      owner.alerts = owner.alerts.filter((rule) => rule.id !== ruleId);
    }],
    ["POST", /^\/projects\/([^/]+)\/alerts\/([^/]+)\/test$/, () => ({ ok: false, error: "This demo does not send webhooks" })],
    ["GET", /^\/projects\/([^/]+)\/source-maps$/, ([id]) => findProject(id!).sourceMaps],
    ["DELETE", /^\/projects\/([^/]+)\/source-maps$/, ([id]) => void Object.assign(findProject(id!).sourceMaps, { files: 0, releases: 0, bytes: 0 })],
    ["POST", /^\/projects\/([^/]+)\/source-maps\/token$/, ([id]) => {
      findProject(id!).sourceMaps.token = { createdAt: iso(now()) };
      return { token: `demo_${randomText()}` };
    }],
    ["DELETE", /^\/projects\/([^/]+)\/source-maps\/token$/, ([id]) => void (findProject(id!).sourceMaps.token = null)],
    ["GET", /^\/issues\/([^/]+)$/, ([id]) => {
      const { owner, issue } = findIssue(id!);
      return toIssue(owner, issue);
    }],
    ["PATCH", /^\/issues\/([^/]+)$/, ([id], _query, body) => {
      const { owner, issue } = findIssue(id!);
      issue.status = updateIssueSchema.parse(body).status;
      announce(owner, issue);
      return toIssue(owner, issue);
    }],
    ["GET", /^\/issues\/([^/]+)\/stats$/, ([id], query) => countEvents(findIssue(id!).issue.times, query, now())],
    ["GET", /^\/issues\/([^/]+)\/events$/, ([id], query) => {
      const { owner, issue } = findIssue(id!);
      // The cursor is the place of the last event that was sent. New events come after it and do not move it.
      const end = Number(query.get("cursor") ?? issue.times.length);
      const start = Math.max(end - EVENTS_PER_PAGE, 0);
      const items = Array.from({ length: end - start }, (_, index) => toEvent(owner, issue, end - 1 - index));
      return { items, nextCursor: start > 0 ? String(start) : null };
    }],
    ["GET", /^\/issues\/([^/]+)\/events\/([^/]+)\/stack$/, ([id]) => originalStack(findIssue(id!))],
  ];

  function respond(method: string, url: URL, body: unknown): Response {
    const path = url.pathname.replace(/^\/api/, "");
    if (!user && !path.startsWith("/auth/log") && path !== "/auth/register") return errorResponse(401, "unauthorized", "Log in first");
    try {
      for (const [routeMethod, pattern, answer] of routes) {
        const match = routeMethod === method && pattern.exec(path);
        if (!match) continue;
        const result = answer(match.slice(1).map(decodeURIComponent), url.searchParams, body);
        return result === undefined ? new Response(null, { status: 204 }) : Response.json(result);
      }
      throw new NotFound();
    } catch (err) {
      if (err instanceof NotFound) return errorResponse(404, "not_found", "This does not exist");
      if (err instanceof z.ZodError) return errorResponse(400, "invalid_request", z.prettifyError(err));
      throw err;
    }
  }

  return {
    respond,
    /** Calls back for each change in a project, until the returned function is called. */
    listen(projectId: string, listener: (message: LiveMessage) => void): () => void {
      const all = listeners.get(projectId) ?? new Set();
      listeners.set(projectId, all.add(listener));
      return () => all.delete(listener);
    },
    /** One more event of the given issue, or of any other. Only of unresolved ones. */
    repeatError(projectId: string, issueId?: string): void {
      const owner = projects.find(({ project }) => project.id === projectId);
      const unresolved = owner?.issues.filter(({ status }) => status === "UNRESOLVED") ?? [];
      const issue = unresolved.find(({ id }) => id === issueId) ?? pick(unresolved);
      if (owner && issue) addEvent(owner, issue);
    },
    /** An error of a kind that the project did not have yet. When there is none left, a resolved one returns. */
    newError(projectId: string): void {
      const owner = projects.find(({ project }) => project.id === projectId);
      if (!owner) return;
      const known = new Set(owner.issues.map(({ template }) => template));
      const unseen = [...owner.template.newErrors, ...owner.template.errors].find((error) => !known.has(error));
      if (unseen) addEvent(owner, addIssue(owner, unseen));
      else addEvent(owner, owner.issues.find(({ status }) => status === "RESOLVED") ?? pick(owner.issues)!);
    },
    projectIds: () => projects.map(({ project }) => project.id),
  };
}

function fail(): never {
  throw new NotFound();
}

const errorResponse = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status });

/** More by day than by night, like real visitors. */
function pastEvents({ events, from, to = 0 }: ErrorTemplate, now: number): number[] {
  const times: number[] = [];
  while (times.length < events) {
    const time = now - (to + Math.random() * (from - to)) * DAY_MS;
    const hour = new Date(time).getHours();
    if (Math.random() < 0.55 + 0.45 * Math.sin(((hour - 8) / 24) * 2 * Math.PI)) times.push(Math.round(time));
  }
  return times.sort((a, b) => a - b);
}

const environmentsOf = ({ template }: DemoIssue) => template.environments ?? ["production"];

const toIssue = ({ project }: DemoProject, issue: DemoIssue): Issue => ({
  id: issue.id,
  projectId: project.id,
  title: `${issue.template.type}: ${issue.template.message}`,
  status: issue.status,
  count: issue.times.length,
  environments: environmentsOf(issue),
  firstSeen: iso(issue.times[0]!),
  lastSeen: iso(issue.times.at(-1)!),
});

const stackOf = ({ type, message }: ErrorTemplate, frames: string[]) => [`${type}: ${message}`, ...frames.map((frame) => `    at ${frame}`)].join("\n");

function toEvent({ template: { website, release, isServer } }: DemoProject, issue: DemoIssue, index: number): Event {
  const { template } = issue;
  const environments = environmentsOf(issue);
  return {
    id: makeId(issue.number + 16, index),
    issueId: issue.id,
    message: template.message,
    stackTrace: stackOf(template, template.reported),
    browser: isServer ? null : BROWSERS[index % BROWSERS.length]!,
    url: website + template.path,
    payload: { ...template.payload, session: (index * 7_919) % 100_000 } as Event["payload"],
    environment: environments[index % 5 === 0 ? environments.length - 1 : 0]!,
    release,
    timestamp: iso(issue.times[index]!),
  };
}

function originalStack({ owner, issue: { template } }: { owner: DemoProject; issue: DemoIssue }): EventStack {
  if (owner.template.isServer) return { stackTrace: null, reason: "no_maps", minified: false, file: null };
  if (owner.sourceMaps.files === 0) return { stackTrace: null, reason: "no_maps", minified: true, file: "assets/index-C4kT91xe.js" };
  return { stackTrace: stackOf(template, template.original), reason: null, minified: true, file: null };
}

/** Days start at the visitor's midnight, as in the real API. */
function countEvents(times: number[], query: URLSearchParams, now: number): EventStats {
  const { period } = statsQuerySchema.parse(Object.fromEntries(query));
  const steps = { "24h": 24, "7d": 7, "30d": 30 }[period];
  const starts = Array.from({ length: steps }, (_, index) => {
    const back = steps - 1 - index;
    if (period === "24h") return Math.floor(now / 3_600_000 - back) * 3_600_000;
    const today = new Date(now);
    return new Date(today.getFullYear(), today.getMonth(), today.getDate() - back).getTime();
  });
  const counts = starts.map(() => 0);
  for (const time of times) {
    const index = starts.findLastIndex((start) => start <= time);
    if (index >= 0) counts[index]!++;
  }
  return { buckets: starts.map((start, index) => ({ start: iso(start), count: counts[index]! })), retentionDays: RETENTION_DAYS };
}
