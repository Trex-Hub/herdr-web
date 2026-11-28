import { useSyncExternalStore } from "react"

/**
 * What the Return key does in the composer. `automatic` adds a line on a touch device (a phone or
 * an iPad, where the pointer is coarse) and sends anywhere else; the other two ignore the device.
 * Kept in this browser, like the theme.
 */
export type ReturnKey = "automatic" | "send" | "newline"

export const RETURN_KEYS: { value: ReturnKey; label: string }[] = [
  { value: "automatic", label: "Automatic" },
  { value: "send", label: "Return sends" },
  { value: "newline", label: "Return adds a line" },
]

const KEY = "herdr-web.returnKey"
const COARSE = "(pointer: coarse)"

const isReturnKey = (v: unknown): v is ReturnKey => v === "automatic" || v === "send" || v === "newline"

// Holds the choice while storage is blocked, until the page closes.
let remembered: ReturnKey = "automatic"
const listeners = new Set<() => void>()

export function readReturnKey(): ReturnKey {
  try {
    const stored = localStorage.getItem(KEY)
    return isReturnKey(stored) ? stored : "automatic"
  } catch {
    return remembered
  }
}

export function writeReturnKey(mode: ReturnKey): void {
  remembered = mode
  try {
    localStorage.setItem(KEY, mode)
  } catch {
    // blocked storage: read returns what was chosen on this page
  }
  listeners.forEach((l) => l())
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  // another tab of the same browser changing it
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY || e.key === null) onChange()
  }
  window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(onChange)
    window.removeEventListener("storage", onStorage)
  }
}

/** The saved choice, and the way to change it. */
export function useReturnKey(): [ReturnKey, (mode: ReturnKey) => void] {
  return [useSyncExternalStore(subscribe, readReturnKey, () => "automatic"), writeReturnKey]
}

/** A phone or an iPad: a laptop with a touchscreen keeps its fine pointer and stays a desktop. */
export function isTouchDevice(): boolean {
  return typeof matchMedia === "function" && matchMedia(COARSE).matches
}

function subscribeTouch(onChange: () => void): () => void {
  const query = matchMedia(COARSE)
  query.addEventListener("change", onChange)
  return () => query.removeEventListener("change", onChange)
}

/** Whether a plain Return sends, for the saved choice on this device. */
export function returnSends(mode: ReturnKey, touch: boolean): boolean {
  return mode === "send" || (mode === "automatic" && !touch)
}

/** Whether this device is touch, live: the keyboard's Return label follows it. */
export function useTouchDevice(): boolean {
  return useSyncExternalStore(subscribeTouch, isTouchDevice, () => false)
}
