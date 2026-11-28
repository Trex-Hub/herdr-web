// --- images -------------------------------------------------------------------------------------
// An image goes up first and travels as an id: `POST /api/images` takes the raw file and answers
// `{ id }`, `GET /api/images/<id>` gives it back. The id names a file in the bridge's own folder,
// so it is a name and nothing else: the browser never sends a path. See PROTOCOL.md ("Images").

import { z } from "zod";
import { IMAGE_ID } from "@herdr-web/agents/rows";

export const IMAGES_PATH = "/api/images";
export const imagePath = (id: string): string => `${IMAGES_PATH}/${id}`;

/** What an image may be: its `Content-Type`, and the extension its file gets. */
export const IMAGE_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" } as const;
export type ImageType = keyof typeof IMAGE_TYPES;
export type ImageExtension = (typeof IMAGE_TYPES)[ImageType];
export const isImageType = (type: string): type is ImageType => Object.hasOwn(IMAGE_TYPES, type);

/** 16 random bytes in base64url, then the extension. The only names the bridge reads or serves. Defined with the rows, which name an image by it. */
export { IMAGE_ID };

/** What `POST /api/images` answers with. */
export const ImageUploadedSchema = z.object({ id: z.string().regex(IMAGE_ID) });
export type ImageUploaded = z.infer<typeof ImageUploadedSchema>;

/** The most one file may be (20 MB, as 20 × 1024 × 1024 bytes). */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** Types that are HEIC or HEIF, which no model reads and a phone's camera may well produce. */
export const HEIC_TYPES: readonly string[] = ["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence"];

/** The sentences for a file that cannot go, the same in the bridge's answers and in the composer. */
export const IMAGE_HEIC_MESSAGE = "HEIC images can't be sent. Export it as JPEG or PNG.";
export const IMAGE_TYPE_MESSAGE = "Only PNG, JPEG, WebP and GIF images can be sent.";
