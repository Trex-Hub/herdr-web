// Only in files that run under jsdom: the browser pieces jsdom lacks, and cleanup between tests.
import { afterEach } from "vitest"

if (typeof window !== "undefined") {
  const { cleanup } = await import("@testing-library/react")
  afterEach(() => cleanup())

  class Stub {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return []
    }
  }
  const w = window as unknown as Record<string, unknown>
  w["ResizeObserver"] ??= Stub
  w["IntersectionObserver"] ??= Stub
  w["matchMedia"] ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  // jsdom has no object URLs: a made-up one for each, as a browser gives, and nothing to let go of.
  let blobs = 0
  URL.createObjectURL ??= () => `blob:test/${++blobs}`
  URL.revokeObjectURL ??= () => {}
  Element.prototype.scrollTo ??= () => {}
  Element.prototype.scrollIntoView ??= () => {}
}
