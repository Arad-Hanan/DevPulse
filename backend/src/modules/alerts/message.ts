import type { AlertReason } from "@devpulse/shared";
import { env } from "../../config/env.js";

interface Alert {
  deliveryId: string;
  reason: AlertReason;
  project: { id: string; name: string };
  /** Null for the sample that the user sends as a test. */
  issue: { id: string; title: string; count: number } | null;
}

const HEADINGS: Record<AlertReason, string> = { NEW: "New issue", RETURNED: "Issue returned" };
const DISCORD_LIMIT = 2_000;

/** Titles come from strangers. Unescaped they could mention everyone or hide a link behind other words. */
const escapeSlack = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const escapeDiscord = (text: string) => text.replace(/[\\*_~`|<>[\]()#]/g, "\\$&");

/** One body for every receiver: Slack reads `text`, Discord reads `content`, and other programs read the rest. */
export function alertBody({ deliveryId, reason, project, issue }: Alert): string {
  const projectUrl = env.DASHBOARD_URL && `${env.DASHBOARD_URL}/projects/${project.id}`;
  const url = projectUrl && issue ? `${projectUrl}/issues/${issue.id}` : projectUrl;
  const heading = issue ? HEADINGS[reason] : "Test alert";
  const title = issue?.title ?? "Alerts from DevPulse will look like this";

  const write = (escape: (text: string) => string) =>
    [`${heading} in ${escape(project.name)}: ${escape(title)}`, url].filter(Boolean).join("\n");

  return JSON.stringify({
    text: write(escapeSlack),
    content: write(escapeDiscord).slice(0, DISCORD_LIMIT),
    allowed_mentions: { parse: [] },
    deliveryId,
    test: !issue,
    reason,
    project,
    issue: issue ?? { id: null, title, count: 1 },
    url: url ?? null,
  });
}
