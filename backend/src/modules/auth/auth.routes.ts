import { loginSchema, registerSchema, type User } from "@devpulse/shared";
import { Router, type CookieOptions, type Response } from "express";
import { env } from "../../config/env.js";
import { HttpError } from "../../lib/http-error.js";
import { rateLimit } from "../../middleware/rate-limit.js";
import { currentUserId, getSessionToken, requireUser } from "../../middleware/session.js";
import { findUser, login, register } from "./auth.service.js";
import { createSession, deleteSession, SESSION_COOKIE, SESSION_SECONDS } from "./session.js";

const cookieOptions: CookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: env.NODE_ENV === "production",
  path: "/",
};

async function startSession(res: Response, user: User) {
  res.cookie(SESSION_COOKIE, await createSession(user.id), { ...cookieOptions, maxAge: SESSION_SECONDS * 1000 });
}

const perIp = rateLimit({ name: "auth-ip", limit: 50, windowSeconds: 15 * 60, key: (req) => req.ip ?? "unknown" });
const perAccount = rateLimit({
  name: "login-account",
  limit: 10,
  windowSeconds: 15 * 60,
  key: (req) => `${req.ip}:${loginSchema.parse(req.body).email}`,
});

export const authRoutes = Router();

authRoutes.post("/register", perIp, async (req, res) => {
  if (!env.ALLOW_REGISTRATION) throw new HttpError(403, "registration_closed", "New accounts cannot be created on this server");
  const user = await register(registerSchema.parse(req.body));
  await startSession(res, user);
  res.status(201).json(user);
});

authRoutes.post("/login", perIp, perAccount, async (req, res) => {
  const user = await login(loginSchema.parse(req.body));
  await startSession(res, user);
  res.json(user);
});

authRoutes.post("/logout", async (req, res) => {
  const token = getSessionToken(req);
  if (token) await deleteSession(token);
  res.clearCookie(SESSION_COOKIE, cookieOptions);
  res.status(204).end();
});

authRoutes.get("/me", requireUser, async (req, res) => {
  const user = await findUser(currentUserId(req));
  if (!user) throw new HttpError(401, "unauthenticated", "You need to log in");
  res.json(user);
});
