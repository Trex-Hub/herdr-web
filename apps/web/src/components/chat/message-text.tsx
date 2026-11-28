"use client"

import { useState } from "react"
import { Image as ImageIcon } from "lucide-react"
import type { ImageRef } from "@herdr-web/agents/rows"
import { imageUrl, splitMarkers, useExpired } from "@/lib/chat/image-view"
import { cn } from "cn"
import { ImageViewer } from "./image-viewer"

/** A picture of a sent message: its number, where to fetch it, and, for one that went by file, the entry that says when the file goes. */
export interface Mark {
  n: number
  src: string
  ref?: ImageRef
}

/** A `[Image #N]` of a sent message as a small chip in the line; tapping it opens the picture. */
function ImageMark({ mark }: { mark: Mark }) {
  const [open, setOpen] = useState(false)
  const expired = useExpired(mark.ref)
  const label = `Image #${mark.n}`
  return (
    <>
      <button
        type="button"
        data-testid="image-mark"
        data-n={mark.n}
        data-state={expired ? "expired" : "ready"}
        className={cn(
          "mx-0.5 -my-0.5 inline-flex items-center gap-1 rounded-md border border-foreground/15 bg-background/50 px-1.5 py-0.5 align-baseline text-[13px] leading-tight font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          expired && "text-muted-foreground",
        )}
        onClick={() => setOpen(true)}
      >
        <ImageIcon className="size-3.5 shrink-0" />
        {expired ? `${label} · expired` : label}
      </button>
      {open && <ImageViewer label={label} src={mark.src} id={mark.ref?.id} expired={expired} onClose={() => setOpen(false)} />}
    </>
  )
}

/**
 * The text of a message of the user's. A marker that has an entry is a chip; all the rest is the text. `images` are the
 * pictures sent by file (the row's `imageIds`), `inline` the ones that went inside the message (its `inlineImages`, with where
 * each is fetched from). A number that is in both is the inline one.
 */
export function MessageText({ text, images, inline }: { text: string; images: readonly ImageRef[] | undefined; inline?: readonly Mark[] | undefined }) {
  const marks: Mark[] = [...(inline ?? []), ...(images ?? []).map((ref) => ({ n: ref.n, src: imageUrl(ref.id), ref }))]
  const parts = splitMarkers(text, marks)
  if (parts.length === 1 && parts[0]!.kind === "text") return <>{text}</>
  return (
    <>
      {parts.map((part, i) => (part.kind === "text" ? <span key={i}>{part.text}</span> : <ImageMark key={i} mark={part.ref} />))}
    </>
  )
}
