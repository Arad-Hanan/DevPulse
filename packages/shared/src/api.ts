import { z } from "zod";

export const apiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const pageQuerySchema = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });

// Users

export const registerSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(8).max(200),
  name: z.string().trim().min(1).max(100).optional(),
});
export type RegisterInput = z.input<typeof registerSchema>;

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().max(254),
  password: z.string().min(1).max(200),
});
export type LoginInput = z.input<typeof loginSchema>;

export const userSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  name: z.string().nullable(),
});
export type User = z.infer<typeof userSchema>;

// Projects

export const createProjectSchema = z.object({ name: z.string().trim().min(1).max(100) });
export type CreateProjectInput = z.input<typeof createProjectSchema>;

export const projectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  apiKey: z.string(),
  createdAt: z.iso.datetime(),
});
export type Project = z.infer<typeof projectSchema>;

// Issues

export const issueStatusSchema = z.enum(["UNRESOLVED", "RESOLVED", "IGNORED"]);
export type IssueStatus = z.infer<typeof issueStatusSchema>;

export const issueSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  title: z.string(),
  status: issueStatusSchema,
  count: z.number().int(),
  firstSeen: z.iso.datetime(),
  lastSeen: z.iso.datetime(),
});
export type Issue = z.infer<typeof issueSchema>;

export const issueListQuerySchema = pageQuerySchema.extend({
  status: issueStatusSchema.optional(),
  /** Text to find anywhere in the title. */
  search: z.string().trim().max(200).optional(),
});
export type IssueListQuery = z.input<typeof issueListQuerySchema>;

export const issuePageSchema = pageOf(issueSchema);
export type IssuePage = z.infer<typeof issuePageSchema>;

export const updateIssueSchema = z.object({ status: issueStatusSchema });
export type UpdateIssueInput = z.input<typeof updateIssueSchema>;

// Events

export const eventSchema = z.object({
  id: z.uuid(),
  issueId: z.uuid(),
  message: z.string(),
  stackTrace: z.string().nullable(),
  browser: z.string().nullable(),
  url: z.string().nullable(),
  payload: z.json().nullable(),
  timestamp: z.iso.datetime(),
});
export type Event = z.infer<typeof eventSchema>;

export const eventPageSchema = pageOf(eventSchema);
export type EventPage = z.infer<typeof eventPageSchema>;

// Statistics

export const statsPeriodSchema = z.enum(["24h", "7d", "30d"]);
export type StatsPeriod = z.infer<typeof statsPeriodSchema>;

/** A named zone such as "Asia/Jerusalem". Offsets are refused, because PostgreSQL reads their sign the other way round. */
const timeZoneSchema = z.string().max(64).refine((name) => {
  try {
    return /^[A-Za-z]/.test(name) && Boolean(new Intl.DateTimeFormat("en", { timeZone: name }));
  } catch {
    return false;
  }
}, "Unknown time zone");

export const statsQuerySchema = z.object({
  period: statsPeriodSchema.default("24h"),
  timeZone: timeZoneSchema.default("UTC"),
});

export const eventStatsSchema = z.object({
  /** One per hour for "24h" and one per day otherwise, oldest first. */
  buckets: z.array(z.object({ start: z.iso.datetime(), count: z.number().int() })),
  /** Older events are deleted, so counts before that are incomplete. */
  retentionDays: z.number().int(),
});
export type EventStats = z.infer<typeof eventStatsSchema>;

// Live updates

/** Says only that an issue changed. Clients refetch, so a lost message never leaves wrong data. */
export const liveMessageSchema = z.object({
  type: z.literal("issue.changed"),
  projectId: z.uuid(),
  issueId: z.uuid(),
});
export type LiveMessage = z.infer<typeof liveMessageSchema>;
