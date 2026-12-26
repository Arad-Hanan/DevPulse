import request from "supertest";
import { afterAll, expect, it } from "vitest";
import { app, closeConnections } from "./helpers.js";

afterAll(closeConnections);

it.each([
  ["an unsupported charset", { "Content-Type": "application/json; charset=nope" }, 415],
  ["an unsupported encoding", { "Content-Type": "application/json", "Content-Encoding": "nope" }, 415],
  ["a corrupt gzip body", { "Content-Type": "application/json", "Content-Encoding": "gzip" }, 400],
])("blames the client for %s", async (_name, headers, status) => {
  const res = await request(app).post("/api/auth/login").set(headers).send('{"email":"a"}');
  expect(res.status).toBe(status);
  expect(res.body.error.code).toBe("invalid_request");
});
