import {
  ChatAnswerResultSchema,
  ChatDoneSchema,
  ChatPageSchema,
  ChatSentSchema,
  ChatToolResultSchema,
  IMAGES_PATH,
  ImageUploadedSchema,
  chatPath,
  type ChatOperationName,
} from "@herdr-web/protocol"
import { backendUrl } from "../backend"
import { request, type Fetch } from "../operations"
import type { ChatActions } from "./actions"

/** One `POST /api/chat/<name>`; a failure is thrown as its sentence, which is what the chat view shows. */
async function post<T>(base: string, fetchImpl: Fetch, name: ChatOperationName, input: unknown, schema: { parse(value: unknown): T }): Promise<T> {
  const result = await request(
    `${base}${chatPath(name)}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
    (body) => schema.parse(body),
    fetchImpl,
  )
  if (!result.ok) throw new Error(result.error)
  return result.value
}

/**
 * `POST /api/images` with the file as the body. A request of XMLHttpRequest and not fetch, which cannot say how much of
 * a body has gone. A failure is thrown as its sentence, the way `request` words it.
 */
function upload(base: string, image: Blob, onProgress: (fraction: number) => void, newRequest: () => XMLHttpRequest): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = newRequest()
    xhr.open("POST", `${base}${IMAGES_PATH}`)
    xhr.withCredentials = true
    xhr.setRequestHeader("Content-Type", image.type)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(Math.min(1, e.loaded / e.total))
    }
    xhr.onerror = () => reject(new Error("Cannot reach the backend."))
    xhr.onload = () => {
      let body: unknown
      try {
        body = JSON.parse(xhr.responseText)
      } catch {
        return reject(new Error(`The backend answered with status ${xhr.status} and no message.`))
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        const error = (body as { error?: unknown } | null)?.error
        return reject(new Error(typeof error === "string" && error ? error : `The backend refused (status ${xhr.status}).`))
      }
      const id = ImageUploadedSchema.safeParse(body)
      if (!id.success) return reject(new Error("The backend's answer was not what this page expects. Reload the page."))
      onProgress(1)
      resolve(id.data.id)
    }
    xhr.send(image)
  })
}

/**
 * The chat view's actions for one terminal, as calls to the backend. Nothing is queued: a call made while the backend is away
 * is refused with a sentence.
 */
export function chatActions(terminal: string, base: string = backendUrl(), fetchImpl: Fetch = (...a) => fetch(...a), newRequest: () => XMLHttpRequest = () => new XMLHttpRequest()): ChatActions {
  return {
    send: async (text, images) => void (await post(base, fetchImpl, "send", { terminal, text, ...(images && images.length > 0 && { images }) }, ChatSentSchema)),
    uploadImage: (image, onProgress) => upload(base, image, onProgress, newRequest),
    stop: async () => void (await post(base, fetchImpl, "stop", { terminal }, ChatDoneSchema)),
    setModel: async (model) => void (await post(base, fetchImpl, "model", { terminal, model }, ChatDoneSchema)),
    setEffort: async (effort) => void (await post(base, fetchImpl, "effort", { terminal, effort }, ChatDoneSchema)),
    loadOlder: (before) => post(base, fetchImpl, "older", { terminal, before }, ChatPageSchema),
    fullToolResult: async (row) => (await post(base, fetchImpl, "result", { terminal, row }, ChatToolResultSchema)).text,
    answer: (id, answer) => post(base, fetchImpl, "answer", { terminal, id, answer }, ChatAnswerResultSchema),
  }
}

