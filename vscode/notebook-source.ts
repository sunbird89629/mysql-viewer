import { spans } from "../shared/sql-lexer"
import { splitStatements } from "./sql-statements"

/**
 * The notebook serializer's pure half: a plain `.sql` file becomes one cell per statement and a
 * notebook becomes plain SQL again. The lexer decides where a statement ends, so a `;` inside a
 * literal, a comment or a `/*! ... *\/` block never splits a cell.
 */

/** The scheme VS Code gives the text documents that back notebook cells. */
export const isNotebookCellDocument = (document: { uri: { scheme: string } }): boolean =>
    document.uri.scheme === "vscode-notebook-cell"

/** A database header must be on the first line, as it is in the text editor. */
export const headerSessionOf = (source: string): string | undefined =>
    /^-- database: ([^\r\n]+)/.exec(source)?.[1]

/** Split at each statement terminator and keep all source text, including empty delimiters. */
export const splitSqlSource = (source: string): string[] => {
    const cells: string[] = []
    let from = 0
    let hasStatement = false
    for (const span of spans(source)) {
        if (span.kind === "comment") { continue }
        if (span.kind !== "code") { hasStatement = true; continue }
        let codeFrom = span.from
        for (let index = span.from; index < span.to; index += 1) {
            if (source[index] !== ";") { continue }
            if (hasStatement || source.slice(codeFrom, index).trim() !== "") {
                cells.push(source.slice(from, index + 1))
                from = index + 1
                hasStatement = false
            }
            codeFrom = index + 1
        }
        hasStatement ||= source.slice(codeFrom, span.to).trim() !== ""
    }
    if (hasStatement || cells.length === 0) { cells.push(source.slice(from)) }
    else { cells[cells.length - 1] += source.slice(from) }
    return cells
}

/** The last non-whitespace span of a cell, used to see whether a comment ends the cell. */
const lastMeaningfulSpan = (text: string) => spans(text)
    .filter((span) => text.slice(span.from, span.to).trim() !== "")
    .at(-1)

/** True when the cell's own code ends with a `;`; trailing whitespace does not matter. */
const endsWithTerminator = (text: string): boolean => {
    for (const span of [...spans(text)].reverse()) {
        if (span.kind !== "code") { continue }
        const code = text.slice(span.from, span.to).trimEnd()
        if (code === "") { continue }
        return code.endsWith(";")
    }
    return false
}

/**
 * What separates two serialized cells. An unchanged notebook has its `;` inside the previous cell,
 * so nothing is inserted and the original file round trips exactly. After a move or an edit, a
 * missing terminator is added on its own line, and a cell that ends in a comment gets a line break
 * so the next statement cannot be swallowed by that comment.
 */
const separatorBefore = (previous: string, next: string, eol: string): string => {
    const last = lastMeaningfulSpan(previous)
    const endsInLineComment = last?.kind === "comment"
        && !previous.startsWith("/*", last.from) && !previous.endsWith("\n")
    if (splitStatements(previous).length > 0 && !endsWithTerminator(previous)) {
        const beforeTerminator = endsInLineComment ? eol : ""
        const afterTerminator = next.startsWith("\n") || next.startsWith("\r\n") ? "" : eol
        return `${beforeTerminator};${afterTerminator}`
    }
    return endsInLineComment ? eol : ""
}

/** Serializes cell texts back to plain SQL, keeping statement boundaries valid after edits. */
export const joinSqlCells = (cells: readonly string[]): string => {
    const eol = cells.join("").match(/\r?\n/)?.[0] ?? "\n"
    let result = ""
    let previous = ""
    for (const cell of cells) {
        if (cell === "") { continue }
        if (result !== "") { result += separatorBefore(previous, cell, eol) }
        result += cell
        previous = cell
    }
    return result
}
