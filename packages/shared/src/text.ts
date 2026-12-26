/** PostgreSQL rejects NUL characters and unpaired surrogates, so neither may reach the database. */
export function cleanText(value: string): string {
  return value.replaceAll("\0", "").toWellFormed();
}

export function cleanJson(value: unknown): unknown {
  if (typeof value === "string") return cleanText(value);
  if (Array.isArray(value)) return value.map(cleanJson);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [cleanText(key), cleanJson(item)]));
  }
  return value;
}
