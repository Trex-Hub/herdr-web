"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { EXPIRED, markGone, NOT_LOADED, whyNotLoaded } from "@/lib/chat/image-view"

interface ImageViewerProps {
  /** "Image #3". */
  label: string
  /** Where the picture is: the backend for one that was sent, an object URL for one that is still in the composer. */
  src: string
  /** Its id when it was sent: a 404 for it is remembered, and the chips of the thread go muted. */
  id?: string
  /** Known to be gone already: no fetch is made. */
  expired?: boolean
  /** What else to say under the label (the name of the file). */
  note?: string
  onClose: () => void
}

/** One picture at the size it fits: full screen on a phone, a dialog on a wider screen. */
export function ImageViewer({ label, src, id, expired = false, note, onClose }: ImageViewerProps) {
  const [why, setWhy] = useState<"expired" | "failed" | null>(expired ? "expired" : null)
  // Never a fetch for a picture the row says is gone: it starts as expired, and the picture is not asked for.
  const failed = async () => {
    if (!id) return setWhy("failed")
    const reason = await whyNotLoaded(id)
    if (reason === "expired") markGone(id)
    setWhy(reason)
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        data-testid="image-viewer"
        // Esc and ⌘/Ctrl+Enter belong to the viewer: the approval card listens for both on the whole page.
        onKeyDown={(e) => {
          if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) e.preventDefault()
        }}
        className="max-h-dvh grid-rows-[auto_minmax(0,1fr)_auto] max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none sm:max-h-[90dvh] sm:w-auto sm:max-w-[min(92vw,64rem)] sm:min-w-80"
      >
        <DialogHeader>
          <DialogTitle data-testid="image-viewer-title">{label}</DialogTitle>
          {note && <DialogDescription className="truncate">{note}</DialogDescription>}
        </DialogHeader>
        <div className="flex min-h-0 items-center justify-center overflow-auto">
          {why === null ? (
            <img src={src} alt={label} data-testid="image-viewer-image" onError={() => void failed()} className="max-h-full max-w-full rounded-md object-contain" />
          ) : (
            <p role="status" data-testid="image-viewer-gone" className="px-6 py-10 text-center text-sm text-muted-foreground">
              {why === "expired" ? EXPIRED : NOT_LOADED}
            </p>
          )}
        </div>
        <DialogFooter className="flex-row justify-end pb-[max(0rem,env(safe-area-inset-bottom))]">
          <Button variant="outline" data-testid="image-viewer-close" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
