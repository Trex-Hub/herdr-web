"use client"

import { useState } from "react"
import { Image as ImageIcon } from "lucide-react"
import type { ImageRef } from "@herdr-web/agents/rows"
import { imageUrl, splitMarkers, useExpired } from "@/lib/chat/image-view"
import { cn } from "cn"
import { ImageViewer } from "./image-viewer"

/** A `[Image #N]` of a sent message as a small chip in the line; tapping it opens the picture. */
function ImageMark({ image }: { image: ImageRef }) {
  const [open, setOpen] = useState(false)
  const expired = useExpired(image)
  const label = `Image #${image.n}`
  return (
    <>
      <button
        type="button"
        data-testid="image-mark"
        data-n={image.n}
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
      {open && <ImageViewer label={label} src={imageUrl(image.id)} id={image.id} expired={expired} onClose={() => setOpen(false)} />}
    </>
  )
}

/** The text of a message of the user's. A marker that has an entry in `images` is a chip; all the rest is the text. */
export function MessageText({ text, images }: { text: string; images: readonly ImageRef[] | undefined }) {
  const parts = splitMarkers(text, images)
  if (parts.length === 1 && parts[0]!.kind === "text") return <>{text}</>
  return (
    <>
      {parts.map((part, i) => (part.kind === "text" ? <span key={i}>{part.text}</span> : <ImageMark key={i} image={part.ref} />))}
    </>
  )
}
