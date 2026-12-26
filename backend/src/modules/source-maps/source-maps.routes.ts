import { sourceMapUploadSchema } from "@devpulse/shared";
import express, { Router, type Request, type RequestHandler } from "express";
import { HttpError } from "../../lib/http-error.js";
import { rateLimit } from "../../middleware/rate-limit.js";
import { currentUserId } from "../../middleware/session.js";
import {
  createUploadToken,
  deleteProjectSourceMaps,
  deleteUploadToken,
  findUploader,
  getSourceMapSettings,
  saveSourceMap,
  type Uploader,
} from "./source-maps.service.js";

declare global {
  namespace Express {
    interface Request {
      uploader?: Uploader;
    }
  }
}

const MAX_UPLOAD = "30mb";
/** Each one can take 30 MB of memory. */
const MAX_UPLOADS_AT_ONCE = 8;
const MAX_PROJECT_UPLOADS_AT_ONCE = 2;

const requireUploadToken: RequestHandler = async (req, _res, next) => {
  req.uploader = await findUploader(req.get("authorization"));
  next();
};

function currentUploader(req: Request): Uploader {
  if (!req.uploader) throw new Error("This route needs requireUploadToken");
  return req.uploader;
}

/** The project of each upload in progress. */
const uploads: string[] = [];

const limitUploadsAtOnce: RequestHandler = (req, res, next) => {
  const { projectId } = currentUploader(req);
  const ofProject = uploads.filter((id) => id === projectId).length;
  if (uploads.length >= MAX_UPLOADS_AT_ONCE || ofProject >= MAX_PROJECT_UPLOADS_AT_ONCE) {
    res.set("Retry-After", "2");
    throw new HttpError(503, "busy", "Too many source maps are being uploaded, try again later");
  }
  uploads.push(projectId);
  res.once("close", () => uploads.splice(uploads.indexOf(projectId), 1));
  next();
};

/** Mounted at /api/source-maps, before the dashboard's body parser and login. The upload token takes their place. */
export const sourceMapUploadRoutes = Router();

sourceMapUploadRoutes.put(
  "/",
  rateLimit({ name: "source-map-ip", limit: 1_000, windowSeconds: 60, key: (req) => req.ip ?? "unknown" }),
  requireUploadToken,
  rateLimit({ name: "source-map-project", limit: 600, windowSeconds: 60, key: (req) => currentUploader(req).projectId }),
  limitUploadsAtOnce,
  // The limit also applies to what comes out of a compressed body.
  express.raw({ limit: MAX_UPLOAD, type: () => true }),
  async (req, res) => {
    const target = sourceMapUploadSchema.parse(req.query);
    if (!Buffer.isBuffer(req.body)) throw new HttpError(400, "invalid_source_map", "The source map is missing");
    await saveSourceMap(currentUploader(req), target, req.body);
    res.status(204).end();
  },
);

/** Mounted at /api/projects/:projectId/source-maps, behind login. */
export const sourceMapRoutes = Router({ mergeParams: true });

type ProjectParams = { projectId: string };

sourceMapRoutes.get<ProjectParams>("/", async (req, res) => {
  res.json(await getSourceMapSettings(currentUserId(req), req.params.projectId));
});

sourceMapRoutes.delete<ProjectParams>("/", async (req, res) => {
  await deleteProjectSourceMaps(currentUserId(req), req.params.projectId);
  res.status(204).end();
});

sourceMapRoutes.post<ProjectParams>("/token", async (req, res) => {
  res.status(201).json(await createUploadToken(currentUserId(req), req.params.projectId));
});

sourceMapRoutes.delete<ProjectParams>("/token", async (req, res) => {
  await deleteUploadToken(currentUserId(req), req.params.projectId);
  res.status(204).end();
});
