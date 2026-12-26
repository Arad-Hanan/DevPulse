import { createHash, randomBytes, randomUUIDv7 } from "node:crypto";
import type { SourceMapSettings, sourceMapUploadSchema, UploadToken } from "@devpulse/shared";
import type { z } from "zod";
import type { Prisma } from "../../generated/prisma/client.js";
import { HttpError } from "../../lib/http-error.js";
import { prisma } from "../../lib/prisma.js";
import { getOwnedProject } from "../projects/projects.service.js";
import { readMap } from "./map-process.js";

/** A map is deleted this long after its last upload. */
export const SOURCE_MAP_DAYS = 90;
export const MAX_PROJECT_BYTES = 200_000_000;
/** Added to the size of each map, so that thousands of tiny ones count as well. */
const ROW_BYTES = 1_000;
const MAPS_PER_BATCH = 50;

/** Who may upload. The hash shows later whether the token is still valid. */
export interface Uploader {
  projectId: string;
  hash: string;
}

const invalidToken = () => new HttpError(401, "invalid_upload_token", "The upload token is missing or no longer valid");

/** The token is long and random, so a fast hash is enough. Looking up a hash reveals nothing through its timing. */
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function findUploader(authorization: string | undefined): Promise<Uploader> {
  const token = /^Bearer (\S+)$/i.exec(authorization ?? "")?.[1];
  const row = token ? await prisma.uploadToken.findUnique({ where: { hash: hashToken(token) } }) : null;
  if (!row) throw invalidToken();
  return row;
}

export async function saveSourceMap(
  { projectId, hash }: Uploader,
  { release, file }: z.output<typeof sourceMapUploadSchema>,
  bytes: Uint8Array,
): Promise<void> {
  const content = await readMap(bytes);
  const size = content.length + ROW_BYTES;
  await prisma.$transaction(
    async (tx) => {
      // The token may have been replaced meanwhile. The lock also makes uploads take turns, so that the sum is right.
      const tokens = await tx.$queryRaw<unknown[]>`SELECT 1 FROM "UploadToken" WHERE hash = ${hash} FOR UPDATE`;
      if (tokens.length === 0) throw invalidToken();
      const others = await tx.sourceMap.aggregate({
        where: { projectId, NOT: { release, file } },
        _sum: { size: true },
      });
      if ((others._sum.size ?? 0) + size > MAX_PROJECT_BYTES) {
        throw new HttpError(
          403,
          "source_maps_full",
          `The project's source maps have reached the limit of ${MAX_PROJECT_BYTES / 1_000_000} MB. Delete them in the project's settings, or wait until old ones are deleted after ${SOURCE_MAP_DAYS} days.`,
        );
      }
      // Raw SQL, because Prisma's upsert would read the content back.
      await tx.$executeRaw`
        INSERT INTO "SourceMap" (id, "projectId", release, file, content, size, "uploadedAt")
        VALUES (${randomUUIDv7()}::uuid, ${projectId}::uuid, ${release}, ${file}, ${content}, ${size}, ${new Date()})
        ON CONFLICT ("projectId", release, file) DO UPDATE SET
          id = EXCLUDED.id, content = EXCLUDED.content, size = EXCLUDED.size, "uploadedAt" = EXCLUDED."uploadedAt"`;
    },
    { timeout: 20_000, maxWait: 10_000 },
  );
}

export async function getSourceMapSettings(ownerId: string, projectId: unknown): Promise<SourceMapSettings> {
  const { id } = await getOwnedProject(ownerId, projectId);
  const [token, releases] = await Promise.all([
    prisma.uploadToken.findUnique({ where: { projectId: id } }),
    prisma.sourceMap.groupBy({ by: "release", where: { projectId: id }, _count: true, _sum: { size: true } }),
  ]);
  return {
    token: token && { createdAt: token.createdAt.toISOString() },
    files: releases.reduce((sum, release) => sum + release._count, 0),
    releases: releases.length,
    bytes: releases.reduce((sum, release) => sum + (release._sum.size ?? 0), 0),
    maxBytes: MAX_PROJECT_BYTES,
    retentionDays: SOURCE_MAP_DAYS,
  };
}

/** Creates the token, or replaces it. The old one stops working at once. */
export async function createUploadToken(ownerId: string, projectId: unknown): Promise<UploadToken> {
  const { id } = await getOwnedProject(ownerId, projectId);
  const token = `dpu_${randomBytes(32).toString("base64url")}`;
  const data = { hash: hashToken(token), createdAt: new Date() };
  await prisma.uploadToken.upsert({ where: { projectId: id }, create: { projectId: id, ...data }, update: data });
  return { token };
}

export async function deleteUploadToken(ownerId: string, projectId: unknown): Promise<void> {
  const { id } = await getOwnedProject(ownerId, projectId);
  await prisma.uploadToken.deleteMany({ where: { projectId: id } });
}

export async function deleteProjectSourceMaps(ownerId: string, projectId: unknown): Promise<void> {
  const { id } = await getOwnedProject(ownerId, projectId);
  await deleteSourceMaps({ projectId: id });
}

/** Deletes in small steps, because the content can be large. A map that is uploaded again meanwhile gets a new id and stays. */
export async function deleteSourceMaps(where: Prisma.SourceMapWhereInput): Promise<void> {
  let ids: string[];
  do {
    const maps = await prisma.sourceMap.findMany({ where, select: { id: true }, take: MAPS_PER_BATCH });
    ids = maps.map(({ id }) => id);
    await prisma.sourceMap.deleteMany({ where: { id: { in: ids } } });
  } while (ids.length === MAPS_PER_BATCH);
}
