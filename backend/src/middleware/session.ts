import { parseCookie } from "cookie";
import type { Request, RequestHandler } from "express";
import { HttpError } from "../lib/http-error.js";
import { getSessionUserId, SESSION_COOKIE } from "../modules/auth/session.js";

declare global {
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

const unauthenticated = () => new HttpError(401, "unauthenticated", "You need to log in");

export function getSessionToken(req: Request): string | undefined {
  return parseCookie(req.headers.cookie ?? "")[SESSION_COOKIE];
}

export const requireUser: RequestHandler = async (req, _res, next) => {
  const token = getSessionToken(req);
  const userId = token ? await getSessionUserId(token) : null;
  if (!userId) throw unauthenticated();
  req.userId = userId;
  next();
};

/** The logged-in user. Only for routes behind `requireUser`. */
export function currentUserId(req: Request): string {
  if (!req.userId) throw unauthenticated();
  return req.userId;
}
