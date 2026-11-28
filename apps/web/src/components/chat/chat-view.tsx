"use client"

import { useEffect } from "react"
import type { PendingMessage } from "@herdr-web/agents/rows"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import type { ChatActions } from "@/lib/chat/actions"
import { hasFiles } from "@/lib/chat/images"
import type { ThreadStore } from "@/lib/chat/thread-store"
import { useThread } from "@/lib/chat/use-thread"
import { displayFolder } from "@/lib/paths"
import { ApprovalPanel } from "./approval-panel"
import { AskPanel } from "./ask-panel"
import { Composer } from "./composer"
import { MessageText } from "./message-text"
import { ThreadView } from "./thread-view"
import { TodoPanel } from "./todo"

/**
 * A file dropped on a page is opened by the browser, in place of the app. While the chat is shown, a drag or a drop of
 * files anywhere is kept from that: only that, the composer's box is the one place that takes the files in, and the
 * pointer says "no" everywhere else. (The box has answered its own drags by the time they get here.)
 */
function useKeepFilesOut() {
  useEffect(() => {
    const keepOut = (e: DragEvent) => {
      if (e.defaultPrevented || !hasFiles(e.dataTransfer)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none"
    }
    window.addEventListener("dragover", keepOut)
    window.addEventListener("drop", keepOut)
    return () => {
      window.removeEventListener("dragover", keepOut)
      window.removeEventListener("drop", keepOut)
    }
  }, [])
}

/** Messages sent while the agent works that it has not taken yet, just above the composer. */
export function PendingList({ pending }: { pending: PendingMessage[] }) {
  if (pending.length === 0) return null
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col items-end gap-1.5 px-4 pb-2" data-testid="pending">
      {pending.map((p) => (
        <div key={p.id} data-testid="pending-message" data-mode={p.mode} className="flex max-w-[80%] flex-col items-end gap-0.5">
          <Bubble variant="secondary" align="end" className="max-w-full opacity-70">
            <BubbleContent className="whitespace-pre-wrap">
              <MessageText text={p.text} images={p.imageIds} />
            </BubbleContent>
          </Bubble>
          <span className="px-1 text-xs text-muted-foreground">{p.mode === "steer" ? "Pending: taken after the current step" : "Pending: sent when the agent is done"}</span>
        </div>
      ))}
    </div>
  )
}

function EmptyThread({ name, folder }: { name: string; folder: string | null }) {
  return (
    <div data-testid="empty-thread" className="flex flex-1 flex-col items-center justify-center gap-1 p-6 text-center">
      <p className="text-base font-medium">{name}</p>
      {folder && (
        <p className="font-mono text-xs text-muted-foreground" title={folder}>
          {displayFolder(folder)}
        </p>
      )}
    </div>
  )
}

export interface ChatViewProps {
  store: ThreadStore
  actions: ChatActions
  /** Why the composer is off (backend or core away, pi gone); null when it works. */
  disabledReason: string | null
  /** The agent's draft is kept under this. */
  draftKey: string
  /** When that terminal was created (`created_ms`): a stored draft goes only into the terminal it was written for. */
  created: number
  onShowTerminal: () => void
}

/** The thread, what is waiting to be taken, and the composer (the open guardrails prompt or question, while there is one). */
export function ChatView({ store, actions, disabledReason, draftKey, created, onShowTerminal }: ChatViewProps) {
  const identity = useThread(store, (s) => s.identity)
  const empty = useThread(store, (s) => s.rows.length === 0 && s.live.reply === null && !s.live.working && s.live.waiting === null)
  const live = useThread(store, (s) => s.live)
  const capabilities = useThread(store, (s) => s.capabilities)
  const todos = useThread(store, (s) => s.todos)
  useKeepFilesOut()
  return (
    <div data-testid="chat" className="flex min-h-0 flex-1 flex-col">
      {empty ? <EmptyThread name={identity.title ?? identity.terminalId} folder={identity.cwd} /> : <ThreadView store={store} actions={actions} onShowTerminal={onShowTerminal} />}
      <PendingList pending={live.pending} />
      {todos && <TodoPanel key={draftKey} todos={todos} working={live.working} asking={live.asks.length > 0 || live.approvals.length > 0} />}
      {live.approvals.length > 0 ? (
        <ApprovalPanel approvals={live.approvals} actions={actions} disabledReason={disabledReason} onShowTerminal={onShowTerminal} />
      ) : live.asks.length > 0 ? (
        <AskPanel asks={live.asks} actions={actions} capabilities={capabilities} disabledReason={disabledReason} />
      ) : (
        <Composer actions={actions} capabilities={capabilities} live={live} disabledReason={disabledReason} draftKey={draftKey} created={created} onShowTerminal={onShowTerminal} />
      )}
    </div>
  )
}
