import { describe, expect, it } from "vitest"
import { blankDraft, change, chipsInOrder, dropImage, expand, imagesInOrder, imageToken, inlinePaste, insertImage, insertPaste, isLongPaste, lineCount, normalizeNewlines, outgoing, outgoingImages, pasteLabel, pasteSize, pasteToken, pastesInOrder, patchImage, removeImage, removePaste, savePaste, tokenSpans, uploading, type Draft } from "@/lib/chat/draft"

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n")
const chars = (n: number) => "x".repeat(n)

/** A draft after pasting each text at the end, in turn, the way the composer does. */
function pasted(...texts: string[]): Draft {
  let draft = blankDraft()
  for (const t of texts) draft = insertPaste(draft, draft.text.length, draft.text.length, t).draft
  return draft
}

describe("what is a long paste", () => {
  it("is over 10 lines or over 2,000 characters; 10 lines and exactly 2,000 characters stay text", () => {
    expect(isLongPaste(lines(10))).toBe(false)
    expect(isLongPaste(lines(11))).toBe(true)
    expect(isLongPaste(chars(2000))).toBe(false)
    expect(isLongPaste(chars(2001))).toBe(true)
    expect(isLongPaste("")).toBe(false)
  })
  it("counts lines after \\r\\n (and a lone \\r) became \\n, and a final newline ends a line instead of starting one", () => {
    expect(normalizeNewlines("a\r\nb\rc\nd")).toBe("a\nb\nc\nd")
    const crlf = normalizeNewlines(Array.from({ length: 10 }, (_, i) => `l${i}`).join("\r\n"))
    expect(lineCount(crlf)).toBe(10)
    expect(isLongPaste(crlf)).toBe(false)
    expect(isLongPaste(normalizeNewlines(Array.from({ length: 11 }, (_, i) => `l${i}`).join("\r\n")))).toBe(true)
    expect(lineCount("a\nb\n")).toBe(2)
    expect(lineCount("\n")).toBe(1)
    expect(lineCount("")).toBe(1)
    expect(isLongPaste(`${lines(10)}\n`)).toBe(false)
    expect(isLongPaste(`${lines(11)}\n`)).toBe(true)
  })
})

describe("the token and its label", () => {
  it("says lines over 10 lines and chars otherwise, always grouped the en-US way, with a middle dot (U+00B7) between spaces", () => {
    expect(pasteToken({ n: 1, text: lines(42) })).toBe("[Pasted text #1 \u00b7 42 lines]")
    expect(pasteToken({ n: 7, text: chars(3412) })).toBe("[Pasted text #7 \u00b7 3,412 chars]")
    expect(pasteLabel({ n: 2, text: lines(1234) })).toBe("Pasted text #2 \u00b7 1,234 lines")
    expect(pasteToken({ n: 1, text: lines(11) })).toContain(" \u00b7 11 lines]")
  })
  it("a text edited down says chars (or a single char), and one over 10 lines with few characters still says lines", () => {
    expect(pasteSize("abc")).toBe("3 chars")
    expect(pasteSize("a")).toBe("1 char")
    expect(pasteSize(lines(3))).toBe(`${lines(3).length} chars`)
    expect(pasteSize("\n".repeat(11))).toBe("11 lines")
  })
  it("does not follow the browser's locale", () => {
    const original = Number.prototype.toLocaleString
    Number.prototype.toLocaleString = function (this: number, locale?: string | string[], options?: Intl.NumberFormatOptions) {
      return original.call(this, locale === "en-US" ? "en-US" : "de-DE", options)
    }
    try {
      expect(pasteSize(chars(3412))).toBe("3,412 chars")
    } finally {
      Number.prototype.toLocaleString = original
    }
  })
})

describe("pasting", () => {
  it("puts the token at the caret and the caret after it, keeping the text around it", () => {
    const draft: Draft = { ...blankDraft(), text: "before after" }
    const log = chars(3000)
    const edit = insertPaste(draft, 7, 7, log)
    const token = "[Pasted text #1 \u00b7 3,000 chars]"
    expect(edit.draft.text).toBe(`before ${token}after`)
    expect(edit.caret).toBe(7 + token.length)
    expect(edit.draft.pastes).toEqual([{ n: 1, text: log }])
    expect(edit.draft.next).toBe(2)
  })
  it("replaces the selection, and a token inside it loses its chip", () => {
    const one = pasted(chars(2500))
    const text = `a ${one.text} b`
    const draft = { ...one, text }
    const edit = insertPaste(draft, 0, text.length, lines(12))
    expect(edit.draft.text).toBe("[Pasted text #2 \u00b7 12 lines]")
    expect(pastesInOrder(edit.draft).map((p) => p.n)).toEqual([2])
  })
  it("numbers count up and are not reused while the draft has text, and start again at 1 once it is empty", () => {
    let draft = pasted(chars(2500), chars(2600), chars(2700))
    expect(draft.pastes.map((p) => p.n)).toEqual([1, 2, 3])
    draft = removePaste(draft, 3).draft
    draft = insertPaste(draft, draft.text.length, draft.text.length, chars(2800)).draft
    expect(pastesInOrder(draft).map((p) => p.n)).toEqual([1, 2, 4]) // 3 is not handed out again
    for (const n of [1, 2, 4]) draft = removePaste(draft, n).draft
    expect(draft).toEqual(blankDraft())
    expect(insertPaste(draft, 0, 0, chars(2500)).draft.pastes.map((p) => p.n)).toEqual([1])
  })
})

describe("the chip order", () => {
  it("follows the tokens in the text, not the order they were pasted in", () => {
    const draft = pasted(chars(2500), chars(2600))
    const [first, second] = draft.pastes
    const swapped = { ...draft, text: `${pasteToken(second!)} then ${pasteToken(first!)}` }
    expect(pastesInOrder(swapped).map((p) => p.n)).toEqual([2, 1])
    expect(tokenSpans(swapped).map((s) => s.n)).toEqual([2, 1])
  })
})

describe("deleting a token", () => {
  const withText = () => {
    const draft = pasted(chars(2500))
    return { ...draft, text: `intro ${draft.text} outro` }
  }
  const at = (draft: Draft) => tokenSpans(draft)[0]!

  it("Backspace just after it takes the whole token (the chip goes), and the caret stays where the token began", () => {
    const draft = withText()
    const { start, end } = at(draft)
    const typed = draft.text.slice(0, end - 1) + draft.text.slice(end) // the browser removed the last "]"
    const edit = change(draft, typed, end - 1, "deleteContentBackward")
    expect(edit.draft.text).toBe("intro  outro")
    expect(pastesInOrder(edit.draft)).toEqual([])
    expect(edit.caret).toBe(start)
  })
  it("Delete just before it does the same", () => {
    const draft = withText()
    const { start } = at(draft)
    const typed = draft.text.slice(0, start) + draft.text.slice(start + 1) // the browser removed the first "["
    const edit = change(draft, typed, start, "deleteContentForward")
    expect(edit.draft.text).toBe("intro  outro")
    expect(pastesInOrder(edit.draft)).toEqual([])
    expect(edit.caret).toBe(start)
  })
  it("Backspace right after a token followed by a ']' still removes the whole token, though the text alone looks unchanged", () => {
    const base = pasted(chars(2500))
    const draft = { ...base, text: `${base.text}]` }
    const { end } = at(draft)
    const typed = draft.text.slice(0, end - 1) + draft.text.slice(end)
    expect(change(draft, typed, end - 1, "deleteContentBackward").draft.text).toBe("]")
  })
  it("any other edit that breaks the token takes the chip away and leaves the characters as text", () => {
    const draft = withText()
    const { start, end } = at(draft)
    const middle = start + 10
    const cases: [string, string, string | undefined][] = [
      ["a character typed inside", draft.text.slice(0, middle) + "Z" + draft.text.slice(middle), "insertText"],
      ["a character in the middle deleted", draft.text.slice(0, middle) + draft.text.slice(middle + 1), "deleteContentBackward"],
      ["Backspace after the token, but a word at a time", draft.text.slice(0, start) + draft.text.slice(end), "deleteWordBackward"],
      ["Backspace after the token, with no input type (a test's change event)", draft.text.slice(0, end - 1) + draft.text.slice(end), undefined],
      ["Backspace in the middle of the token", draft.text.slice(0, middle - 1) + draft.text.slice(middle), "deleteContentBackward"],
    ]
    for (const [name, typed, inputType] of cases) {
      const edit = change(draft, typed, middle, inputType)
      expect(pastesInOrder(edit.draft), name).toEqual([])
      expect(edit.draft.text, name).toBe(typed)
    }
  })
  it("leaves another paste and the typed text alone", () => {
    const draft = pasted(chars(2500), chars(2600))
    const [one] = tokenSpans(draft)
    const typed = draft.text.slice(0, one!.start) + draft.text.slice(one!.end)
    expect(pastesInOrder(change(draft, typed, one!.start, "deleteWordBackward").draft).map((p) => p.n)).toEqual([2])
  })
  it("emptying the draft by typing starts the numbering again", () => {
    const draft = pasted(chars(2500), chars(2600))
    expect(change(draft, "", 0, "deleteContentBackward").draft).toEqual(blankDraft())
  })
  it("a typed edit elsewhere keeps every paste", () => {
    const draft = withText()
    const typed = `hello ${draft.text}`
    const edit = change(draft, typed, 6, "insertText")
    expect(edit.draft.pastes).toHaveLength(1)
    expect(edit.caret).toBe(6)
  })
  it("the same token twice is one token and one typed copy: the first one is the paste", () => {
    const base = pasted(chars(2500))
    const token = base.text
    const draft = { ...base, text: `${token} ${token}` }
    expect(tokenSpans(draft)).toEqual([{ kind: "paste", n: 1, start: 0, end: token.length }])
    expect(expand(draft)).toBe(`${chars(2500)} ${token}`)
  })
})

describe("a paste is kept until the draft is emptied", () => {
  const log = lines(11)
  const base = () => {
    const draft = pasted(log)
    return { draft: { ...draft, text: `${draft.text} tail` }, token: draft.text }
  }

  it("a token cut and pasted back, at the end or anywhere, is the same paste again and expands on send", () => {
    const { draft, token } = base()
    const cutOut = change(draft, " tail", 0, "deleteByCut").draft
    expect(pastesInOrder(cutOut)).toEqual([])
    expect(expand(cutOut)).toBe(" tail")
    const back = change(cutOut, ` tail${token}`, cutOut.text.length + token.length, "insertFromPaste").draft
    expect(pastesInOrder(back).map((p) => p.n)).toEqual([1])
    expect(expand(back)).toBe(` tail${log}`)
    const middle = change(cutOut, ` ta${token}il`, 3 + token.length, "insertFromPaste").draft
    expect(expand(middle)).toBe(` ta${log}il`)
  })
  it("a token Backspace removed, typed or pasted back, is the same paste again", () => {
    const { draft, token } = base()
    const end = token.length
    const removed = change(draft, draft.text.slice(0, end - 1) + draft.text.slice(end), end - 1, "deleteContentBackward")
    expect(removed.draft.text).toBe(" tail")
    expect(expand(removed.draft)).toBe(" tail")
    const back = change(removed.draft, `${token} tail`, end, "insertFromPaste").draft
    expect(expand(back)).toBe(`${log} tail`)
    expect(back.next).toBe(2) // the number is not handed out to another paste meanwhile
  })
  it("a token the chip's remove button took, pasted back, is the same paste again", () => {
    const { draft, token } = base()
    const removed = removePaste(draft, 1).draft
    expect(pastesInOrder(removed)).toEqual([])
    const back = change(removed, `${removed.text}${token}`, 0, "insertFromPaste").draft
    expect(expand(back)).toBe(` tail${log}`)
  })
  it("a token an edit broke is typed text, and the paste is back once the edit is undone", () => {
    const { draft, token } = base()
    const broken = change(draft, draft.text.slice(0, 10) + "Z" + draft.text.slice(10), 11, "insertText").draft
    expect(pastesInOrder(broken)).toEqual([])
    const mended = change(broken, draft.text, 10, "historyUndo").draft
    expect(expand(mended)).toBe(`${log} tail`)
    expect(token).toBe(mended.text.slice(0, token.length))
  })
  it("a later paste is numbered after it, and a token that is out of the text does not hide it from the numbering", () => {
    const { draft } = base()
    const removed = removePaste(draft, 1).draft
    const next = insertPaste(removed, removed.text.length, removed.text.length, lines(12)).draft
    expect(pastesInOrder(next).map((p) => p.n)).toEqual([2])
  })
  it("a draft that is emptied forgets everything: an old token does not bring its paste back", () => {
    const { draft, token } = base()
    const emptied = change(draft, "", 0, "deleteContentBackward").draft
    expect(emptied).toEqual(blankDraft())
    const typedAgain = change(emptied, token, token.length, "insertFromPaste").draft
    expect(pastesInOrder(typedAgain)).toEqual([])
    expect(expand(typedAgain)).toBe(token)
    // the same when the last token goes by the chip: the text is empty, so it all goes
    const only = pasted(log)
    expect(removePaste(only, 1).draft).toEqual(blankDraft())
  })
  it("Insert as plain text takes the token out too; the old token pasted back is the paste, as it was", () => {
    const { draft, token } = base()
    const inlined = inlinePaste(draft, 1, "edited").draft
    expect(inlined.text).toBe("edited tail")
    const back = change(inlined, `edited tail${token}`, 0, "insertFromPaste").draft
    expect(expand(back)).toBe(`edited tail${log}`)
  })
})

describe("the chip's remove button", () => {
  it("takes the token and its chip, leaving the rest of the text", () => {
    const draft = pasted(chars(2500), lines(12))
    const edit = removePaste({ ...draft, text: `a ${draft.text} b` }, 1)
    expect(edit.draft.text).toBe("a [Pasted text #2 \u00b7 12 lines] b")
    expect(pastesInOrder(edit.draft).map((p) => p.n)).toEqual([2])
  })
  describe("a token that is in the text more than once", () => {
    const log = lines(12)
    const base = () => {
      const draft = pasted(log)
      return { draft, token: draft.text }
    }
    it("goes from the text in every copy, and the paste is no longer sent", () => {
      const { draft, token } = base()
      const twice = { ...draft, text: `a ${token} b ${token} c` }
      const edit = removePaste(twice, 1)
      expect(edit.draft.text).toBe("a  b  c")
      expect(pastesInOrder(edit.draft)).toEqual([])
      expect(expand(edit.draft)).toBe("a  b  c")
      expect(edit.caret).toBe(2) // where the first copy was
    })
    it("goes from the text in three copies side by side as well", () => {
      const { draft, token } = base()
      const edit = removePaste({ ...draft, text: `${token}${token}${token}!` }, 1)
      expect(edit.draft.text).toBe("!")
      expect(expand(edit.draft)).toBe("!")
    })
    it("goes in every copy even when taking one out joins the pieces around it into another", () => {
      const { draft, token } = base()
      const half = token.slice(0, 10)
      const edit = removePaste({ ...draft, text: `${half}${token}${token.slice(10)}` }, 1)
      expect(edit.draft.text).toBe("")
      expect(edit.draft).toEqual(blankDraft()) // emptied: the draft forgets, as it always does
    })
    it("leaves another paste's token, and the typed text, alone", () => {
      const first = pasted(log)
      const draft = insertPaste({ ...first, text: `${first.text} x ${first.text}` }, first.text.length * 2 + 3, first.text.length * 2 + 3, chars(2500)).draft
      const edit = removePaste(draft, 1)
      expect(edit.draft.text).toBe(" x [Pasted text #2 \u00b7 2,500 chars]")
      expect(pastesInOrder(edit.draft).map((p) => p.n)).toEqual([2])
    })
    it("is still the paste when one copy comes back: the paste is kept until the draft is emptied", () => {
      const { draft, token } = base()
      const removed = removePaste({ ...draft, text: `${token} tail ${token}` }, 1).draft
      expect(removed.text).toBe(" tail ")
      expect(removed.pastes).toHaveLength(1)
      const back = change(removed, ` tail ${token}`, removed.text.length + token.length, "insertFromPaste").draft
      expect(expand(back)).toBe(` tail ${log}`)
      expect(pastesInOrder(back).map((p) => p.n)).toEqual([1])
    })
    it("Save with an empty text takes every copy as well", () => {
      const { draft, token } = base()
      const edit = savePaste({ ...draft, text: `a ${token} ${token}` }, 1, "")
      expect(edit.draft.text).toBe("a  ")
      expect(pastesInOrder(edit.draft)).toEqual([])
    })
  })
})

describe("the sheet", () => {
  it("Save replaces the text and the label, in place", () => {
    const draft = pasted(lines(42))
    const text = `look: ${draft.text} please`
    const edit = savePaste({ ...draft, text }, 1, lines(15))
    expect(edit.draft.text).toBe("look: [Pasted text #1 \u00b7 15 lines] please")
    expect(edit.draft.pastes).toEqual([{ n: 1, text: lines(15) }])
    expect(edit.caret).toBe("look: [Pasted text #1 \u00b7 15 lines]".length)
  })
  it("Save of a short text keeps it a paste, labelled in chars", () => {
    const edit = savePaste(pasted(lines(42)), 1, "just this")
    expect(edit.draft.text).toBe("[Pasted text #1 \u00b7 9 chars]")
    expect(edit.draft.pastes).toHaveLength(1)
  })
  it("Save of an empty text removes the token and its chip", () => {
    const draft = pasted(lines(42), chars(2500))
    const edit = savePaste(draft, 1, "")
    expect(edit.draft.text).toBe("[Pasted text #2 \u00b7 2,500 chars]")
    expect(pastesInOrder(edit.draft).map((p) => p.n)).toEqual([2])
    expect(savePaste(pasted(lines(42)), 1, "").draft).toEqual(blankDraft())
  })
  it("Save turns \\r\\n into \\n", () => {
    expect(savePaste(pasted(lines(42)), 1, "a\r\nb").draft.pastes[0]!.text).toBe("a\nb")
  })
  it("Insert as plain text puts the text where the token was, the chip goes, and the caret is after the text", () => {
    const draft = pasted(lines(42))
    const edit = inlinePaste({ ...draft, text: `A ${draft.text} B` }, 1, "the whole\nthing")
    expect(edit.draft.text).toBe("A the whole\nthing B")
    expect(pastesInOrder(edit.draft)).toEqual([])
    expect(edit.caret).toBe("A the whole\nthing".length)
  })
})

describe("expansion", () => {
  it("puts each paste's full text where its token is, with the typed text between", () => {
    const a = lines(12)
    const b = chars(2500)
    let draft = pasted(a)
    draft = { ...draft, text: `first: ${draft.text}` }
    draft = insertPaste(draft, draft.text.length, draft.text.length, b).draft
    draft = { ...draft, text: `${draft.text}\nthen more` }
    expect(draft.text).toBe("first: [Pasted text #1 \u00b7 12 lines][Pasted text #2 \u00b7 2,500 chars]\nthen more")
    expect(expand(draft)).toBe(`first: ${a}${b}\nthen more`)
  })
  it("is the text as it is when there are no pastes", () => {
    expect(expand({ ...blankDraft(), text: "hello" })).toBe("hello")
  })
  it("reads the text pasted in for tokens once only: a log holding a token's characters is sent as it is", () => {
    const first = lines(12)
    const second = `see [Pasted text #1 \u00b7 12 lines] above ${chars(2500)}`
    const draft = pasted(first, second)
    expect(expand(draft)).toBe(first + second)
  })
  it("a paste whose token is gone adds nothing", () => {
    const draft = pasted(chars(2500))
    expect(expand({ ...draft, text: "no token here" })).toBe("no token here")
  })
})

describe("what gets sent", () => {
  it("is the typed text trimmed at both ends, with each paste byte for byte", () => {
    const big = `\n${lines(12)}\n\n`
    const draft = pasted(big)
    expect(outgoing({ ...draft, text: `  hello ${draft.text}  ` })).toBe(`hello ${big}`)
    expect(outgoing({ ...draft, text: `\n ${draft.text} \n` })).toBe(big)
  })
  it("keeps the whitespace at the start of a paste that starts the message, and at the end of one that ends it", () => {
    const big = `   ${lines(12)}\n\n\n`
    expect(outgoing(pasted(big))).toBe(big)
  })
  it("trims the typed text next to a paste, and only on the side that is the message's edge", () => {
    const big = `\n${lines(12)}\n`
    const draft = pasted(big)
    expect(outgoing({ ...draft, text: `${draft.text}  x  ` })).toBe(`${big}  x`)
    expect(outgoing({ ...draft, text: `  x  ${draft.text}` })).toBe(`x  ${big}`)
  })
  it("does not touch the whitespace between typed text and a paste, or between two pastes", () => {
    const [a, b] = [`\n${lines(12).replaceAll("line", "a")}\n`, `\n${lines(12).replaceAll("line", "b")}\n`]
    const draft = pasted(a, b)
    const [first, second] = ["[Pasted text #1 \u00b7 13 lines]", "[Pasted text #2 \u00b7 13 lines]"]
    expect(draft.text).toBe(first! + second!)
    expect(outgoing({ ...draft, text: `x  ${first} \n ${second}  y` })).toBe(`x  ${a} \n ${b}  y`)
  })
  it("is blank when there is nothing but whitespace, whether typed or pasted", () => {
    expect(outgoing({ ...blankDraft(), text: "  \n " }).trim()).toBe("")
    expect(outgoing(pasted("\n".repeat(12))).trim()).toBe("")
    const mixed = pasted(" ".repeat(2500), "\n".repeat(12))
    expect(outgoing({ ...mixed, text: `  ${mixed.text}  ` }).trim()).toBe("")
  })
  it("is what expand gives when the edges of the message are not whitespace", () => {
    const draft = pasted(lines(12))
    const text = `see ${draft.text} now`
    expect(outgoing({ ...draft, text })).toBe(expand({ ...draft, text }))
    expect(outgoing({ ...blankDraft(), text: "hello" })).toBe("hello")
    expect(outgoing(blankDraft())).toBe("")
  })
  it("reads the text pasted in for tokens once only, as expand does", () => {
    const first = lines(12)
    const second = `see [Pasted text #1 \u00b7 12 lines] above ${chars(2500)}`
    expect(outgoing(pasted(first, second))).toBe(first + second)
  })
  it("leaves the draft as it is", () => {
    const draft = { ...pasted(`\n${lines(12)}\n`), text: "  x [Pasted text #1 \u00b7 12 lines]  " }
    const before = JSON.stringify(draft)
    outgoing(draft)
    expect(JSON.stringify(draft)).toBe(before)
  })
})

// ---- images (DEV-45) ------------------------------------------------------------------------------------------------

describe("images", () => {
  let uid = 0
  /** An image added at the selection, as the composer does it. */
  const attach = (draft: Draft, start = draft.text.length, end = start, name = "shot.png"): ReturnType<typeof insertImage> => insertImage(draft, start, end, { uid: ++uid, name, url: `blob:${uid}` })
  const withText = (text: string): Draft => ({ ...blankDraft(), text })

  describe("the marker", () => {
    it("is [Image #1], with a space after it, in an empty draft", () => {
      const edit = attach(blankDraft())
      expect(edit.draft.text).toBe("[Image #1] ")
      expect(edit.caret).toBe(11)
      expect(edit.draft.images).toMatchObject([{ n: 1, name: "shot.png", id: null, progress: 0 }])
      expect(imageToken(7)).toBe("[Image #7]")
    })
    it("has a space on either side where there is none: after a word, before a word, and both", () => {
      expect(attach(withText("look")).draft.text).toBe("look [Image #1] ")
      expect(attach(withText("lookat"), 4, 4).draft.text).toBe("look [Image #1] at")
    })
    it("takes no space where one is: after a space or a newline, before a space or a newline", () => {
      expect(attach(withText("look ")).draft.text).toBe("look [Image #1] ")
      expect(attach(withText("look\n")).draft.text).toBe("look\n[Image #1] ")
      expect(attach(withText("look at"), 4, 4).draft.text).toBe("look [Image #1] at")
      expect(attach(withText("look  at"), 5, 5).draft.text).toBe("look [Image #1] at")
      expect(attach(withText("look\nat"), 5, 5).draft.text).toBe("look\n[Image #1] at")
    })
    it("puts the caret after the marker and the space it added, and replaces the selection", () => {
      const edit = attach(withText("a SELECTED b"), 2, 10)
      expect(edit.draft.text).toBe("a [Image #1] b")
      expect(edit.caret).toBe("a [Image #1]".length)
      const word = attach(withText("ab"), 1, 1)
      expect(word.draft.text.slice(0, word.caret)).toBe("a [Image #1] ")
    })
    it("two in a row stand apart: the second goes after the first's space", () => {
      const one = attach(blankDraft())
      const two = attach(one.draft, one.caret)
      expect(two.draft.text).toBe("[Image #1] [Image #2] ")
      expect(two.draft.images.map((i) => i.n)).toEqual([1, 2])
    })
    it("mid-sentence, in order: two images at their places", () => {
      const draft = withText("compare  with  please")
      const first = attach(draft, 8, 8)
      const second = attach(first.draft, first.draft.text.indexOf("with") + 5, first.draft.text.indexOf("with") + 5)
      expect(second.draft.text).toBe("compare [Image #1] with [Image #2] please")
    })
  })

  describe("the counter", () => {
    it("counts up, its own, apart from the pastes' numbers", () => {
      let draft = pasted(lines(12)) // paste #1
      draft = attach(draft).draft
      draft = insertPaste(draft, draft.text.length, draft.text.length, lines(13)).draft
      draft = attach(draft).draft
      expect(draft.images.map((i) => i.n)).toEqual([1, 2])
      expect(draft.pastes.map((p) => p.n)).toEqual([1, 2])
      expect(draft.nextImage).toBe(3)
    })
    it("is not reused after an image is removed, or its marker deleted", () => {
      let draft = attach(withText("hi")).draft // "hi [Image #1] "
      draft = removeImage(draft, 1).draft
      expect(draft.text).toBe("hi")
      draft = attach(draft).draft
      expect(draft.images.map((i) => i.n)).toEqual([1, 2])
      expect(draft.text).toBe("hi [Image #2] ")
      const end = draft.text.indexOf("]") + 1
      draft = change(draft, draft.text.slice(0, end - 1) + draft.text.slice(end), end - 1, "deleteContentBackward").draft
      expect(attach(draft).draft.images.map((i) => i.n)).toEqual([1, 2, 3])
    })
    it("starts again once the draft is emptied", () => {
      let draft = attach(withText("x")).draft
      draft = attach(draft).draft
      expect(draft.nextImage).toBe(3)
      draft = change(draft, "", 0, "deleteContentBackward").draft
      expect(draft).toEqual(blankDraft())
      expect(attach(draft).draft.images[0]!.n).toBe(1)
    })
  })

  describe("removal both ways", () => {
    it("the chip's remove cuts every copy of the marker and keeps the image, which comes back with its marker", () => {
      let draft = attach(withText("a b")).draft
      draft = { ...draft, text: `${draft.text}more ${imageToken(1)} end` }
      const removed = removeImage(draft, 1)
      expect(removed.draft.text).toBe("a b more end")
      expect(imagesInOrder(removed.draft)).toEqual([])
      expect(removed.draft.images).toHaveLength(1)
      const back = { ...removed.draft, text: `${removed.draft.text} ${imageToken(1)}` }
      expect(imagesInOrder(back).map((i) => i.n)).toEqual([1])
    })
    it("Backspace right after a marker takes the whole marker; Delete right before it does too", () => {
      const draft = attach(withText("x")).draft // "x [Image #1] "
      const end = draft.text.indexOf("]") + 1
      const gone = change(draft, draft.text.slice(0, end - 1) + draft.text.slice(end), end - 1, "deleteContentBackward")
      expect(gone.draft.text).toBe("x  ")
      expect(imagesInOrder(gone.draft)).toEqual([])
      const start = draft.text.indexOf("[")
      const gone2 = change(draft, draft.text.slice(0, start) + draft.text.slice(start + 1), start, "deleteContentForward")
      expect(gone2.draft.text).toBe("x  ")
      expect(gone2.caret).toBe(start)
    })
    it("the chip's remove takes one space with the marker, so the text reads as it did", () => {
      const mid = attach(withText("compare  with"), 8, 8).draft // "compare [Image #1] with"
      expect(mid.text).toBe("compare [Image #1] with")
      expect(removeImage(mid, 1).draft.text).toBe("compare with")
      expect(removeImage({ ...mid, text: "compare [Image #1]" }, 1).draft.text).toBe("compare")
      expect(removeImage({ ...mid, text: "[Image #1]\nwith" }, 1).draft.text).toBe("\nwith")
      expect(removeImage({ ...mid, text: "[Image #[Image #1]1]" }, 1).draft.text).toBe("")
    })
    it("a marker broken by a character typed in it is no marker, and the chip is gone", () => {
      const draft = attach(withText("x")).draft
      const at = draft.text.indexOf("Image")
      const edited = change(draft, draft.text.slice(0, at) + "Z" + draft.text.slice(at), at + 1)
      expect(imagesInOrder(edited.draft)).toEqual([])
      expect(edited.draft.images).toHaveLength(1)
    })
    it("a marker typed by hand for an image the draft has is that image; for one it has not, plain text", () => {
      const draft = attach(withText("x")).draft
      expect(imagesInOrder({ ...draft, text: "[Image #1]" }).map((i) => i.n)).toEqual([1])
      expect(imagesInOrder({ ...draft, text: "[Image #2]" })).toEqual([])
    })
    it("an emptied draft forgets its images", () => {
      const draft = attach(withText("x")).draft
      expect(change(draft, "", 0).draft).toEqual(blankDraft())
      expect(removeImage(attach(blankDraft()).draft, 1).draft).toEqual(blankDraft()) // the marker and the space it came with
    })
  })

  describe("the chip row", () => {
    it("has pastes and images together, in the order of their tokens", () => {
      let draft = attach(withText("a")).draft // a [Image #1]
      draft = insertPaste(draft, draft.text.length, draft.text.length, lines(12)).draft
      draft = attach(draft).draft
      draft = insertPaste(draft, 0, 0, chars(2500)).draft // at the front
      expect(chipsInOrder(draft).map((c) => (c.kind === "paste" ? `paste ${c.paste.n}` : `image ${c.image.n}`))).toEqual(["paste 2", "image 1", "paste 1", "image 2"])
    })
    it("leaves out a paste or an image whose token is not in the text", () => {
      let draft = attach(pasted(lines(12))).draft
      expect(chipsInOrder(draft)).toHaveLength(2)
      draft = { ...draft, text: "just words" }
      expect(chipsInOrder(draft)).toEqual([])
    })
    it("does not mix the numbers of pastes and images: paste #1 and image #1 are two chips", () => {
      const draft = attach(pasted(lines(12))).draft
      expect(pastesInOrder(draft)).toHaveLength(1)
      expect(removePaste(draft, 1).draft.images).toHaveLength(1)
      expect(imagesInOrder(removePaste(draft, 1).draft)).toHaveLength(1)
      expect(pastesInOrder(removeImage(draft, 1).draft)).toHaveLength(1)
    })
    it("a paste's text is sent in full and an image's marker as it is: expand leaves the marker", () => {
      const draft = attach(pasted(lines(12))).draft
      expect(outgoing(draft)).toBe(`${lines(12)} [Image #1]`)
    })
  })

  describe("the upload", () => {
    it("is going up until it has an id, and the id is what is sent, in marker order", () => {
      let draft = attach(blankDraft()).draft
      draft = attach(draft, draft.text.length).draft
      expect(uploading(draft)).toBe(true)
      expect(outgoingImages(draft)).toEqual([])
      draft = patchImage(draft, draft.images[1]!.uid, { progress: 0.5 })
      expect(draft.images[1]!.progress).toBe(0.5)
      draft = patchImage(draft, draft.images[1]!.uid, { id: "B".repeat(22) + ".png", progress: 1 })
      expect(uploading(draft)).toBe(true) // the first is still going
      draft = patchImage(draft, draft.images[0]!.uid, { id: "A".repeat(22) + ".png", progress: 1 })
      expect(uploading(draft)).toBe(false)
      expect(outgoingImages(draft)).toEqual([
        { n: 1, id: "A".repeat(22) + ".png" },
        { n: 2, id: "B".repeat(22) + ".png" },
      ])
      // in the order of the markers, not of the numbers
      const swapped = { ...draft, text: "[Image #2] then [Image #1]" }
      expect(outgoingImages(swapped).map((i) => i.n)).toEqual([2, 1])
    })
    it("one that went up but whose marker was deleted is not sent, and does not hold the send up", () => {
      let draft = attach(withText("x")).draft
      draft = removeImage(draft, 1).draft
      expect(uploading(draft)).toBe(false)
      expect(outgoingImages(draft)).toEqual([])
    })
    it("patching an image the draft no longer has changes nothing, and the draft is the same object", () => {
      const draft = attach(blankDraft()).draft
      expect(patchImage(draft, 99_999, { progress: 1 })).toBe(draft)
      expect(dropImage(draft, 99_999)).toBe(draft)
    })
    it("a failed one is gone for good, with every copy of its marker, and the counter goes on", () => {
      let draft = attach(withText("hello")).draft
      draft = { ...draft, text: `${draft.text}again ${imageToken(1)}` }
      const dropped = dropImage(draft, draft.images[0]!.uid)
      expect(dropped.text).toBe("hello again")
      expect(dropped.images).toEqual([])
      expect(dropped.nextImage).toBe(2)
      expect(dropImage(attach(blankDraft()).draft, uid)).toEqual(blankDraft())
    })
  })
})
