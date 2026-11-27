/**
 * Splits a SQL document into statements with their starting line, so the editor can offer one
 * "Run" link per statement. A `;` inside a comment, a literal or a `/*! ... *\/` block does not split.
 */

import { spans } from "../shared/sql-lexer"

export type Statement = { sql: string, line: number }

export const splitStatements = (text: string): Statement[] => {
    const all = spans(text)
    const boundaries: number[] = []
    for (const span of all) {
        // A versioned comment is part of the statement, so a `;` inside it is not a boundary.
        if (span.kind !== "code") { continue }
        for (let index = span.from; index < span.to; index += 1) {
            if (text[index] === ";") { boundaries.push(index) }
        }
    }
    const lineOf = (offset: number) => (text.slice(0, offset).match(/\n/g) ?? []).length
    const statements: Statement[] = []
    let from = 0
    for (const to of [...boundaries, text.length]) {
        // A comment above a statement belongs to the one before the `;`, not to the statement text,
        // so the statement starts at the first span that carries something other than a comment or
        // whitespace. Blank lines between two comments are code spans too, which is why the content
        // of the span is checked and not only its kind.
        const first = all.find((span) => {
            if (span.kind === "comment" || span.to <= from || span.from >= to) { return false }
            const content = text.slice(Math.max(from, span.from), Math.min(to, span.to))
            return span.kind !== "code" || content.trim() !== ""
        })
        if (first !== undefined) {
            const start = Math.max(from, first.from)
            const slice = text.slice(start, to)
            const sql = slice.trim()
            if (sql !== "") { statements.push({ sql, line: lineOf(start + (slice.length - slice.trimStart().length)) }) }
        }
        from = to + 1
    }
    return statements
}
