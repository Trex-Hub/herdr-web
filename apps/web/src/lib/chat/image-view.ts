/**
 * What the thread does with the images of a message that was sent: where a marker is in its text, whether the
 * picture is still there, and where to fetch it from. No JSX.
 */
import { useSyncExternalStore } from "react"
import { imagePath } from "@herdr-web/protocol"
import type { ImageRef } from "@herdr-web/agents/rows"
import { backendUrl } from "@/lib/backend"

/** What the viewer says when the picture is gone. */
export const EXPIRED = "This image has expired."
/** What it says when the picture could not be fetched for any other reason. */
export const NOT_LOADED = "This image could not be loaded."

export type Part = { kind: "text"; text: string } | { kind: "image"; ref: ImageRef; marker: string }

/**
 * The text of a message in runs: each `[Image #N]` that has an entry in `images` is a part of its own, in place; a
 * marker without an entry stays text, as does everything else. With no entry at all the text is one part.
 */
export function splitMarkers(text: string, images: readonly ImageRef[] | undefined): Part[] {
  if (!images || images.length === 0) return [{ kind: "text", text }]
  const parts: Part[] = []
  let from = 0
  for (const match of text.matchAll(/\[Image #([1-9]\d?)\]/g)) {
    const ref = images.find((i) => i.n === Number(match[1]))
    if (!ref) continue
    if (match.index > from) parts.push({ kind: "text", text: text.slice(from, match.index) })
    parts.push({ kind: "image", ref, marker: match[0] })
    from = match.index + match[0].length
  }
  if (from < text.length) parts.push({ kind: "text", text: text.slice(from) })
  return parts
}

/** Ids a fetch has been answered 404 for: the page knows they are gone before the row says so. */
const gone = new Set<string>()
const listeners = new Set<() => void>()

export function markGone(id: string): void {
  if (gone.has(id)) return
  gone.add(id)
  for (const listener of [...listeners]) listener()
}

/** Forget what was learned (tests start from nothing). */
export function forgetGone(): void {
  gone.clear()
  for (const listener of [...listeners]) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Whether the picture of an entry is gone: the row says so (its file was not there when the row was made, or its
 * lifetime is over by this page's clock), or a fetch was answered 404.
 */
export function useExpired(ref: ImageRef, now: () => number = Date.now): boolean {
  const learned = useGone(ref.id)
  return learned || ref.expiresAt === null || ref.expiresAt <= now()
}

/** Whether a fetch of this picture was answered 404. For a picture that is not in a row, so there is no `expiresAt` to read (a chip in the composer). */
export function useGone(id: string | null): boolean {
  return useSyncExternalStore(subscribe, () => id !== null && gone.has(id), () => false)
}

/** A picture did not load: if the backend says it is gone, remember that. */
export async function learnIfGone(id: string, fetchImpl: typeof fetch = fetch, base: string = backendUrl()): Promise<void> {
  if ((await whyNotLoaded(id, fetchImpl, base)) === "expired") markGone(id)
}

/** Where a picture is fetched from: the backend, with the sign-in cookie (the cookie is `SameSite=Lax`, which an `<img>` on the same site carries). */
export const imageUrl = (id: string, base: string = backendUrl()): string => `${base}${imagePath(id)}`

/** Why a picture did not load: asks the backend, since an `<img>` only says that it failed. */
export async function whyNotLoaded(id: string, fetchImpl: typeof fetch = fetch, base: string = backendUrl()): Promise<"expired" | "failed"> {
  try {
    const res = await fetchImpl(imageUrl(id, base), { credentials: "include" })
    void res.body?.cancel().catch(() => {}) // the answer is all that is wanted of it
    return res.status === 404 ? "expired" : "failed"
  } catch {
    return "failed"
  }
}
