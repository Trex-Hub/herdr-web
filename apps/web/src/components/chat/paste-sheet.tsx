"use client"

import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { pasteSize, type Paste } from "@/lib/chat/draft"
import { isTouchDevice } from "@/lib/return-key"

interface PasteSheetProps {
  paste: Paste
  /** Keep the edit; the token's label follows. An empty text removes the paste. */
  onSave: (text: string) => void
  /** Put the text into the composer in place of the token. */
  onInline: (text: string) => void
  /** Drop the edit. */
  onClose: () => void
}

/** One long paste, whole and editable: a bottom sheet on a phone, a dialog on a wider screen. */
export function PasteSheet({ paste, onSave, onInline, onClose }: PasteSheetProps) {
  const [text, setText] = useState(paste.text)
  const popup = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const edited = text !== paste.text
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return
        // A tap beside the sheet must not throw an edit away; Cancel and Esc are the ways to do that.
        if (details.reason === "outside-press" && edited) return details.cancel()
        onClose()
      }}
    >
      <DialogContent
        ref={popup}
        showCloseButton={false}
        data-testid="paste-sheet"
        // The text takes focus, except on a phone or iPad, where that would bring the keyboard up over the text being read.
        initialFocus={() => (isTouchDevice() ? popup.current : area.current)}
        // Esc and ⌘/Ctrl+Enter belong to the sheet: the approval card listens for both on the whole page.
        onKeyDown={(e) => {
          if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) e.preventDefault()
        }}
        className="inset-x-0 top-auto bottom-0 left-0 h-[min(85dvh,40rem)] max-w-none translate-x-0 translate-y-0 grid-rows-[auto_minmax(0,1fr)_auto] rounded-b-none rounded-t-2xl max-sm:data-open:slide-in-from-bottom-10 sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:h-[min(80dvh,36rem)] sm:max-w-2xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl"
      >
        <DialogHeader>
          <DialogTitle data-testid="paste-sheet-title">Pasted text #{paste.n}</DialogTitle>
          <DialogDescription data-testid="paste-sheet-size">{text === "" ? "Empty: saving removes it." : pasteSize(text)}</DialogDescription>
        </DialogHeader>
        <Textarea
          ref={area}
          data-testid="paste-sheet-text"
          aria-label="Pasted text"
          value={text}
          spellCheck={false}
          onChange={(e) => setText(e.target.value)}
          className="field-sizing-fixed h-full min-h-0 resize-none overflow-y-auto font-mono text-base leading-relaxed sm:text-[13px]"
        />
        <DialogFooter className="flex-row flex-wrap justify-end pb-[max(1rem,env(safe-area-inset-bottom))]">
          <Button variant="outline" data-testid="paste-cancel" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="outline" data-testid="paste-inline" onClick={() => onInline(text)}>
            Insert as plain text
          </Button>
          <Button data-testid="paste-save" onClick={() => onSave(text)}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
