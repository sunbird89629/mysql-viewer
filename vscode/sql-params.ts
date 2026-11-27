/**
 * Named parameters for statements in the SQL editor.
 *
 *     -- global params: chat_id = 'chat-42'
 *     -- params: limit = 10
 *     SELECT * FROM runs WHERE chat_id = :chat_id LIMIT :limit
 *
 * A `-- params:` comment directly above a statement declares values for that statement only.
 * `-- global params:` declares values for the whole document, on any line, once per name. A local
 * block wins over a global one with the same name. Every `:name` in the statement (outside comments
 * and literals) becomes a positional `?` for MySQL, bound in order.
 */

import { placeholders as placeholdersOf, spans, stripComments as stripCommentsOnly } from "../shared/sql-lexer"
import type { Placeholder } from "../shared/sql-lexer"

export type ParamValue = string | number | boolean | null
export type BindResult = {
    /** The statement that goes to the driver: placeholders become `?`. */
    sql: string
    params: ParamValue[]
    /** The same statement as a human reads it: comments removed, values inlined. */
    display: string
} | { error: string }

/** A value as a MySQL literal, so the executed statement can be shown and copied as plain SQL. */
export const literalOf = (value: ParamValue): string => {
    if (value === null) { return "NULL" }
    if (typeof value === "boolean") { return value ? "TRUE" : "FALSE" }
    if (typeof value === "number") { return String(value) }
    return `'${value
        .replaceAll("\\", "\\\\")
        .replaceAll("'", "''")
        .replaceAll("\n", "\\n")
        .replaceAll("\r", "\\r")
        .replaceAll("\t", "\\t")}'`
}

const PARAMS_LINE = /^--\s*params\s*:(.*)$/i
const GLOBAL_PARAMS_LINE = /^--\s*global\s+params\s*:(.*)$/i
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** The `-- params:` text for a statement that starts at `startLine`, or `null` when there is none. */
export const paramsBlockAt = (lines: readonly string[], startLine: number): string | null => {
    for (let index = startLine - 1; index >= 0; index -= 1) {
        const line = (lines[index] ?? "").trim()
        if (line === "") { continue }
        if (!line.startsWith("--")) { return null }
        const match = PARAMS_LINE.exec(line)
        if (match) { return (match[1] ?? "").trim() }
    }
    return null
}

/**
 * Every `-- global params:` line of the document, merged into one table. A name declared twice is an
 * error: silently letting the later line win hides a copy-paste mistake.
 */
export const globalParamsOf = (lines: readonly string[]): ParsedParams => {
    const values = new Map<string, ParamValue>()
    const errors: string[] = []
    const declaredOn = new Map<string, number>()
    lines.forEach((line, index) => {
        const match = GLOBAL_PARAMS_LINE.exec(line.trim())
        if (match === null) { return }
        const parsed = parseParams((match[1] ?? "").trim())
        for (const error of parsed.errors) { errors.push(`Line ${index + 1}: ${error}`) }
        for (const [name, value] of parsed.values) {
            const previous = declaredOn.get(name)
            if (previous !== undefined) {
                errors.push(`Line ${index + 1}: -- global params: declares "${name}" again; it is already declared on line ${previous}.`)
                continue
            }
            declaredOn.set(name, index + 1)
            values.set(name, value)
        }
    })
    return { values, errors }
}

/** Splits on commas that are not inside a quoted literal. */
const splitEntries = (text: string): string[] => {
    const entries: string[] = []
    let current = ""
    let quote: string | null = null
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index]!
        if (quote !== null) {
            current += character
            if (character === "\\") { current += text[index + 1] ?? ""; index += 1; continue }
            if (character === quote) { quote = null }
            continue
        }
        if (character === "'" || character === '"') { quote = character; current += character; continue }
        if (character === ",") { entries.push(current); current = ""; continue }
        current += character
    }
    if (current.trim() !== "") { entries.push(current) }
    return entries.map((entry) => entry.trim()).filter((entry) => entry !== "")
}

const unquote = (literal: string): string => {
    const quote = literal[0]!
    let value = ""
    for (let index = 1; index < literal.length - 1; index += 1) {
        const character = literal[index]!
        if (character === "\\") {
            const next = literal[index + 1] ?? ""
            value += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next
            index += 1
            continue
        }
        if (character === quote && literal[index + 1] === quote) { value += quote; index += 1; continue }
        value += character
    }
    return value
}

const parseValue = (literal: string): ParamValue | undefined => {
    const text = literal.trim()
    if (text === "") { return undefined }
    if ((text.startsWith("'") && text.endsWith("'") && text.length >= 2) || (text.startsWith('"') && text.endsWith('"') && text.length >= 2)) {
        return unquote(text)
    }
    if (/^-?\d+$/.test(text)) { return Number(text) }
    if (/^-?\d*\.\d+(e[-+]?\d+)?$/i.test(text) || /^-?\d+e[-+]?\d+$/i.test(text)) { return Number(text) }
    if (/^null$/i.test(text)) { return null }
    if (/^true$/i.test(text)) { return true }
    if (/^false$/i.test(text)) { return false }
    return undefined
}

export type ParsedParams = { values: Map<string, ParamValue>, errors: string[] }

/** Reads `name = literal` entries; anything else is reported as an error instead of being ignored. */
export const parseParams = (block: string): ParsedParams => {
    const values = new Map<string, ParamValue>()
    const errors: string[] = []
    for (const entry of splitEntries(block)) {
        const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+)$/.exec(entry)
        if (match === null) {
            errors.push(`Cannot read the parameter "${entry}". Use name = 'value'.`)
            continue
        }
        const value = parseValue(match[2]!)
        if (value === undefined) {
            errors.push(`Cannot read the value of "${match[1]}". Use a quoted string, a number, NULL, true or false.`)
            continue
        }
        values.set(match[1]!, value)
    }
    return { values, errors }
}

/** Placeholder names in the statement, in order, skipping comments and literals. */
export const placeholderNames = (sql: string): string[] => placeholdersOf(sql).map((placeholder) => placeholder.name)

export type BindOptions = {
    /**
     * Names that the statement must use. Defaults to every value handed in; a merged document
     * passes only the names of the statement's own `-- params:` block, so a global value used by
     * another statement is not reported here.
     */
    mustBeUsed?: ReadonlySet<string>
}

/**
 * Turns `:name` into `?` and returns the values in order. Every placeholder must have a value and
 * every value that must be used has to appear, so a typo fails before the statement reaches the server.
 */
export const bindParams = (sql: string, values: Map<string, ParamValue>, options: BindOptions = {}): BindResult => {
    const marks = placeholdersOf(sql)
    const mustBeUsed = options.mustBeUsed ?? new Set(values.keys())
    if (marks.length === 0) {
        const declared = [...values.keys()].filter((name) => mustBeUsed.has(name))
        if (declared.length === 0) { return { sql, params: [], display: stripComments(sql) } }
        return { error: `The statement uses no :name placeholder, but -- params: declares ${declared.map((name) => `"${name}"`).join(", ")}.` }
    }
    const names = marks.map((mark) => mark.name)
    const missing = [...new Set(names)].filter((name) => !values.has(name))
    if (missing.length > 0) {
        return { error: `Missing a value for ${missing.map((name) => `:${name}`).join(", ")}. Add it to the -- params: line above the statement, or to -- global params:.` }
    }
    const unused = [...values.keys()].filter((name) => mustBeUsed.has(name) && !names.includes(name))
    if (unused.length > 0) {
        return { error: `-- params: declares ${unused.map((name) => `"${name}"`).join(", ")}, but the statement never uses it.` }
    }
    let bound = ""
    let cursor = 0
    for (const mark of marks) {
        bound += sql.slice(cursor, mark.from) + "?"
        cursor = mark.to
    }
    bound += sql.slice(cursor)
    return { sql: bound, params: marks.map((mark) => values.get(mark.name)!), display: tidy(inlineValues(sql, marks, values)) }
}

/**
 * The same statement with the values written out and the comments dropped, which is what the panel
 * shows. Comment removal keeps the line breaks, so the layout survives.
 */
const inlineValues = (sql: string, marks: readonly Placeholder[], values: ReadonlyMap<string, ParamValue>): string => {
    const byFrom = new Map(marks.map((mark) => [mark.from, mark]))
    let out = ""
    for (const span of spans(sql)) {
        if (span.kind === "comment") { out += sql.slice(span.from, span.to).replace(/[^\n]/g, ""); continue }
        if (span.kind === "executable") {
            const body = sql.slice(span.bodyFrom, span.bodyTo)
            const inner = marks
                .filter((mark) => mark.from >= span.bodyFrom && mark.to <= span.bodyTo)
                .map((mark) => ({ ...mark, from: mark.from - span.bodyFrom, to: mark.to - span.bodyFrom }))
            out += sql.slice(span.from, span.bodyFrom) + inlineValues(body, inner, values) + sql.slice(span.bodyTo, span.to)
            continue
        }
        let index = span.from
        while (index < span.to) {
            const mark = byFrom.get(index)
            if (mark !== undefined && mark.to <= span.to) {
                out += literalOf(values.get(mark.name)!)
                index = mark.to
                continue
            }
            out += sql[index]
            index += 1
        }
    }
    return out
}

/**
 * The values a statement runs with: the document-wide ones, overridden by the block above the
 * statement. Only the local block is checked for typos, because a global value may be there for
 * another statement.
 */
export const prepareParams = (sql: string, block: string | null, globals: ReadonlyMap<string, ParamValue>): BindResult => {
    const local = block === null ? { values: new Map<string, ParamValue>(), errors: [] as string[] } : parseParams(block)
    if (local.errors.length > 0) { return { error: local.errors.join("\n") } }
    const merged = new Map<string, ParamValue>(globals)
    for (const [name, value] of local.values) { merged.set(name, value) }
    return bindParams(sql, merged, { mustBeUsed: new Set(local.values.keys()) })
}

/** Removes comments, including a `--` that sits inside a literal, keeping their line breaks. */
export const stripComments = (sql: string): string => tidy(stripCommentsOnly(sql))

/**
 * Trims trailing whitespace, drops the blank lines that comment removal leaves behind and the
 * blank lines at the edges, so the displayed statement has no holes in it.
 */
const tidy = (sql: string): string => sql
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "")
