export const REMOVED = "[Removed]";

/** Text is cut a little later than needed before cleaning, so that a secret at the cut is still recognised. */
const MARGIN = 2_000;

/** Words after a secret's name that still describe the secret itself, unlike those in `tokenCount`. */
const NEUTRAL_ENDING = /( (hash|value|header|string|text|plain|raw|confirm|confirmation|repeat|again))+$/;
const SECRET_NAME =
  /(password|passwd|passphrase|passcode|secret|token|authorization|cookie|credential|(api|private|secret|access|signing|encryption) ?key)s?$|\b(pass|pwd|jwt|raw headers)$/;
const SECRET_PARAMETER = /^(key|sig)$|signature$/i;

/** Compares whole words, so that `author` and `compass` are not mistaken for secrets. */
export function isSecretName(name: string): boolean {
  const words = name
    .slice(-200)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();
  return SECRET_NAME.test(words.replace(NEUTRAL_ENDING, ""));
}

/** Decides by name and value: `hasPassword: true` and `totalTokens: 1500` are useful and harmless. */
export function isSecret(name: string, value: unknown): boolean {
  if (value === null || value === undefined || typeof value === "boolean") return false;
  if (typeof value === "number" && /s$/i.test(name)) return false;
  return isSecretName(name);
}

/** Removes `user:password@` and the values of parameters such as `?access_token=` from URLs in a text. */
export function scrubUrls(text: string): string {
  return text
    .replace(/:\/\/[^\s/?#"'`<>]+@/g, `://${REMOVED}@`)
    .replace(/([?&#])([^\s=&#?"'<>]{1,200})=[^\s&#"'<>]+/g, (match, start: string, name: string) =>
      isSecretName(name) || SECRET_PARAMETER.test(name) ? `${start}${name}=${REMOVED}` : match,
    );
}

/** Replaces the user name in `/home/name`, `/Users/name` and `C:\Users\name`, and keeps the rest of the path. */
export function hideUserNames(text: string): string {
  return text
    .replace(/\b([a-z]:[\\/]+Users[\\/]+)(?:[^\\/\r\n:"<>|]+(?=[\\/])|[^\\/\s:"'`<>|(),]+)/gi, "$1~")
    .replace(/(?<![\w.-])(\/(?:home|Users)\/)[^\\/\s:"'`<>(),]+/g, "$1~");
}

export function cleanAndCut(text: string, maxLength: number, clean: (text: string) => string): string {
  return clean(text.slice(0, maxLength + MARGIN)).slice(0, maxLength);
}
