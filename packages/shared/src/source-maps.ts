import { z } from "zod";
import { cutText } from "./text.js";

/** Says which JavaScript file an uploaded source map belongs to. */
export const sourceMapUploadSchema = z.object({
  /** Cut like the release of an event, so that the two are equal. */
  release: cutText(200)
    .transform((value) => value.trim())
    .pipe(z.string().min(1, "The release is missing")),
  /** Path of the JavaScript file inside the build folder, such as "assets/index-abc.js". */
  file: z
    .string()
    .max(500)
    .transform((path) => path.replaceAll("\\", "/").replace(/^(?:\.?\/)+/, ""))
    .refine(
      (path) => path.isWellFormed() && !path.includes("\0") && !path.split("/").some((part) => ["", ".", ".."].includes(part)),
      "Use the path of the JavaScript file inside the build folder, such as assets/index.js",
    ),
});

export const sourceMapSettingsSchema = z.object({
  /** The token itself is shown only when it is created. */
  token: z.object({ createdAt: z.iso.datetime() }).nullable(),
  files: z.number().int(),
  releases: z.number().int(),
  bytes: z.number().int(),
  maxBytes: z.number().int(),
  retentionDays: z.number().int(),
});
export type SourceMapSettings = z.infer<typeof sourceMapSettingsSchema>;

export const uploadTokenSchema = z.object({ token: z.string() });
export type UploadToken = z.infer<typeof uploadTokenSchema>;

export const eventStackSchema = z.object({
  /** The stack trace with the original files and lines. Lines that could not be translated are as reported. */
  stackTrace: z.string().nullable(),
  /** Why nothing was translated:
   * - `no_frames`: the event has no stack trace with positions
   * - `no_release`: the event has no release
   * - `no_maps`: the release has no source maps
   * - `no_match`: the release has source maps, but none for these files
   * - `no_position`: the source maps do not cover these positions, so they are from another build
   */
  reason: z.enum(["no_frames", "no_release", "no_maps", "no_match", "no_position"]).nullable(),
  /** Whether the reported stack seems to be minified. If not, the reason is of no interest to the user. */
  minified: z.boolean(),
  /** A file of the stack that has no source map. */
  file: z.string().nullable(),
});
export type EventStack = z.infer<typeof eventStackSchema>;
