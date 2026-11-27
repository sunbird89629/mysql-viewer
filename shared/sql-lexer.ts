/**
 * One scanner for SQL comments, literals and executable comments.
 *
 * Four modules needed to know where a statement's code ends and its comments, literals and
 * `/*! ... *\/` blocks begin: the read-only guard, the statement splitter, the named-parameter
 * binder and the result labels. Each carried its own copy, and the copies had already drifted —
 * one treated `/*!50000 ... *\/` as code, another as a comment, and only one of them required the
 * space that MySQL demands after `--`. The guard decides whether a statement may reach the server,
 * so the rules live here only.
 */

export type SpanKind = "code" | "comment" | "literal" | "executable"

/**
 * A slice of the input. `bodyFrom`/`bodyTo` bound the inside of a `/*! ... *\/` block and are equal
 * to `from`/`to` for every other kind.
 */
export type Span = { kind: SpanKind, from: number, to: number, bodyFrom: number, bodyTo: number }

/** MySQL ends a `--` comment only after a space or a control character: `1--2` is arithmetic. */
const startsLineComment = (sql: string, at: number): boolean =>
    sql[at] === "#" || (sql[at] === "-" && sql[at + 1] === "-" && (sql[at + 2] === undefined || /\s/.test(sql[at + 2]!)))

/** Covers the whole input, in order, with no gaps. */
export const spans = (sql: string): Span[] => {
    const result: Span[] = []
    let codeFrom = 0
    let index = 0
    const flushCode = (upTo: number) => {
        if (upTo > codeFrom) { result.push({ kind: "code", from: codeFrom, to: upTo, bodyFrom: upTo, bodyTo: upTo }) }
    }
    while (index < sql.length) {
        const character = sql[index]!
        if (startsLineComment(sql, index)) {
            flushCode(index)
            const newline = sql.indexOf("\n", index + 1)
            const stop = newline === -1 ? sql.length : newline
            result.push({ kind: "comment", from: index, to: stop, bodyFrom: stop, bodyTo: stop })
            index = stop
            codeFrom = stop
            continue
        }
        if (character === "/" && sql[index + 1] === "*") {
            flushCode(index)
            const end = sql.indexOf("*/", index + 2)
            const stop = end === -1 ? sql.length : end + 2
            // `/*!50000 ... *\/` is SQL the server executes, not a comment.
            const bodyFrom = index + 3
            const bodyTo = end === -1 ? sql.length : end
            result.push({ kind: sql[index + 2] === "!" ? "executable" : "comment", from: index, to: stop, bodyFrom, bodyTo })
            index = stop
            codeFrom = stop
            continue
        }
        if (character === "'" || character === '"' || character === "`") {
            flushCode(index)
            const quote = character
            let cursor = index + 1
            while (cursor < sql.length) {
                const current = sql[cursor]!
                if (current === "\\" && quote !== "`") { cursor += 2; continue }
                if (current === quote) {
                    if (sql[cursor + 1] === quote) { cursor += 2; continue }
                    cursor += 1
                    break
                }
                cursor += 1
            }
            const stop = Math.min(cursor, sql.length)
            result.push({ kind: "literal", from: index, to: stop, bodyFrom: stop, bodyTo: stop })
            index = stop
            codeFrom = stop
            continue
        }
        index += 1
    }
    flushCode(sql.length)
    return result
}

/**
 * Code with comments removed and literal contents blanked, keeping every statement boundary. A
 * versioned comment keeps its body, because the server runs it.
 */
export const stripCommentsAndLiterals = (sql: string): string => {
    let out = ""
    for (const span of spans(sql)) {
        switch (span.kind) {
            case "code": out += sql.slice(span.from, span.to); break
            case "literal": out += "''"; break
            case "comment": out += " "; break
            case "executable": {
                // The version digits are not SQL: `/*!50000 DELETE *\/` runs `DELETE`.
                const body = sql.slice(span.bodyFrom, span.bodyTo).replace(/^\d{5,6}/, "")
                out += " " + stripCommentsAndLiterals(body) + " "
                break
            }
        }
    }
    return out
}

/** Drops comments, including the `--` inside a literal that is not one. Line breaks stay. */
export const stripComments = (sql: string): string =>
    spans(sql)
        .map((span) => span.kind === "comment" ? sql.slice(span.from, span.to).replace(/[^\n]/g, "") : sql.slice(span.from, span.to))
        .join("")

export type Placeholder = { name: string, from: number, to: number }

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Every `:name` outside comments and literals, in order, with the offsets of the `:`. */
export const placeholders = (sql: string): Placeholder[] => {
    const found: Placeholder[] = []
    for (const span of spans(sql)) {
        if (span.kind === "comment" || span.kind === "literal") { continue }
        if (span.kind === "executable") {
            const body = sql.slice(span.bodyFrom, span.bodyTo)
            for (const inner of placeholders(body)) {
                found.push({ name: inner.name, from: inner.from + span.bodyFrom, to: inner.to + span.bodyFrom })
            }
            continue
        }
        let index = span.from
        while (index < span.to) {
            if (sql[index] !== ":") { index += 1; continue }
            let end = index + 1
            while (end < span.to && /[A-Za-z0-9_]/.test(sql[end]!)) { end += 1 }
            const name = sql.slice(index + 1, end)
            if (!NAME.test(name)) { index = end > index + 1 ? end : index + 1; continue }
            found.push({ name, from: index, to: end })
            index = end
        }
    }
    return found
}

/** Words of the code (comments and literals removed), with the parenthesis depth they appear at. */
const words = (sql: string): { word: string, depth: number }[] => {
    const code = stripCommentsAndLiterals(sql)
    const found: { word: string, depth: number }[] = []
    let depth = 0
    let start = -1
    const flush = (end: number) => {
        if (start < 0) { return }
        found.push({ word: code.slice(start, end).toUpperCase(), depth })
        start = -1
    }
    for (let index = 0; index < code.length; index += 1) {
        const character = code[index]!
        if (character === "(") { flush(index); depth += 1; continue }
        if (character === ")") { flush(index); depth = Math.max(0, depth - 1); continue }
        if (/[A-Za-z0-9_$]/.test(character)) { if (start < 0) { start = index } continue }
        flush(index)
    }
    flush(code.length)
    return found
}

/** True when the code (comments and literals removed) contains this bare keyword at any depth. */
export const containsKeyword = (sql: string, keyword: string): boolean =>
    words(sql).some((entry) => entry.word === keyword.toUpperCase())

/** True when a keyword appears outside parentheses, e.g. the `LIMIT` of a top-level query. */
export const hasTopLevelKeyword = (sql: string, keyword: string): boolean =>
    words(sql).some((entry) => entry.depth === 0 && entry.word === keyword.toUpperCase())
