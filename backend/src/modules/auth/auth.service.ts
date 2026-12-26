import type { loginSchema, registerSchema, User } from "@devpulse/shared";
import type { z } from "zod";
import { HttpError } from "../../lib/http-error.js";
import { prisma } from "../../lib/prisma.js";
import { hashPassword, verifyPassword } from "./password.js";

const publicFields = { id: true, email: true, name: true } as const;

export async function register(input: z.output<typeof registerSchema>): Promise<User> {
  const passwordHash = await hashPassword(input.password);
  try {
    return await prisma.user.create({
      data: { email: input.email, name: input.name ?? null, passwordHash },
      select: publicFields,
    });
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "P2002") {
      throw new HttpError(409, "email_taken", "An account with this email already exists");
    }
    throw err;
  }
}

let unusedHash: Promise<string> | undefined;

export async function login(input: z.output<typeof loginSchema>): Promise<User> {
  const user = await prisma.user.findUnique({ where: { email: input.email } });
  // Hash even when there is no such user, so response time does not reveal which emails exist.
  const hash = user?.passwordHash ?? (await (unusedHash ??= hashPassword("unused")));
  const matches = await verifyPassword(input.password, hash);
  if (!user || !matches) throw new HttpError(401, "invalid_credentials", "Wrong email or password");
  return { id: user.id, email: user.email, name: user.name };
}

export const findUser = (id: string): Promise<User | null> =>
  prisma.user.findUnique({ where: { id }, select: publicFields });
