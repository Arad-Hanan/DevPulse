import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { prisma } from "../src/lib/prisma.js";
import { uniqueEmail } from "./helpers.js";

export interface Received {
  headers: http.IncomingHttpHeaders;
  raw: string;
  body: any;
}

/** A webhook receiver on this machine. `answer` decides the status, or answers by itself. */
export async function startReceiver(answer: (res: http.ServerResponse, count: number) => number | void = () => 200) {
  const received: Received[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    received.push({ headers: req.headers, raw, body: JSON.parse(raw) });
    const status = answer(res, received.length);
    if (status) res.writeHead(status).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    url: `http://127.0.0.1:${port}/hook`,
    received,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

export const createProject = () =>
  prisma.project.create({
    data: { name: "Shop", apiKey: randomUUID(), owner: { create: { email: uniqueEmail(), passwordHash: "x" } } },
  });

export const createIssue = (projectId: string, title = "TypeError: boom") =>
  prisma.issue.create({
    data: { projectId, fingerprint: randomUUID(), title, count: 3, firstSeen: new Date(), lastSeen: new Date() },
  });
