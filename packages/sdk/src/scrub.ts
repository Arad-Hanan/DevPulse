export const REMOVED = "[Removed]";

/** Text is cut a little later than needed before cleaning, so that a secret at the cut is still recognised. */
const MARGIN = 2_000;

/** Words after a secret's name that still describe the secret itself, unlike those in `tokenCount`. */
const NEUTRAL_ENDING = /( (hash|value|header|string|text|plain|raw|confirm|confirmation|repeat|again|v|old|new|current|previous|prod|production|staging|live|test|dev|base|pem))+$/;
const SECRET_NAME =
  /(password|passwd|passphrase|passcode|secret|token|authorization|cookie|credential|(api|private|secret|access|signing|encryption|ssh) ?key)s?$|\b(pass|pwd|jwts?|auth|bearer|otp|raw headers)$/;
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
  const subject = words.replace(NEUTRAL_ENDING, "");
  // Unusual capitals, as in `APIkey`, put the spaces in the wrong places.
  return SECRET_NAME.test(subject) || SECRET_NAME.test(subject.replaceAll(" ", ""));
}

/** Decides by name and value: `hasPassword: true`, `totalTokens: 1500` and `tokens: { input: 5 }` are useful and harmless. */
export function isSecret(name: string, value: unknown): boolean {
  if (value === null || value === undefined || typeof value === "boolean") return false;
  if (typeof value === "number" && /s$|^(max|min|total)/i.test(name)) return false;
  if (typeof value === "object") {
    // Its contents are checked by their own names.
    if (/auth$/i.test(name)) return false;
    if (/tokens$/i.test(name) && holdsOnlyNumbers(value)) return false;
  }
  return isSecretName(name);
}

function holdsOnlyNumbers(value: object): boolean {
  try {
    return !Array.isArray(value) && Object.values(value).every((item) => typeof item === "number");
  } catch {
    return false;
  }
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
