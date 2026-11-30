import vscode from "vscode"
import { isNotebookCellDocument } from "./notebook-source"
import { splitStatements } from "./sql-statements"
import { globalParamsOf, paramsBlockAt, parseParams, placeholderNames } from "./sql-params"

/** The session a query document belongs to, taken from its `-- database:` header. */
export const sessionOf = (doc: vscode.TextDocument) => /^-- database: (.+)$/.exec(doc.lineAt(0).text)?.[1]

/**
 * One `▶ Run` link above every statement of a document that belongs to an open session. The links
 * only appear while the connection is open, so a clickable link always has somewhere to run.
 */
export const registerSqlLens = (
    isConnected: (session: string) => boolean,
    changed: vscode.Event<void>,
): vscode.Disposable => {
    return vscode.languages.registerCodeLensProvider({ language: "sql" }, {
            onDidChangeCodeLenses: changed,
            provideCodeLenses(doc) {
                // A notebook cell has the native Run gutter and the notebook controller. A second
                // Run link inside the cell would be a duplicate action for the same statement.
                if (isNotebookCellDocument(doc)) { return [] }
                const session = sessionOf(doc)
                if (session === undefined || !isConnected(session)) { return [] }
                const lines = doc.getText().split(/\r?\n/)
                // The document-wide values travel with the click: the lens already parsed the document,
                // and a stale document between parse and click must not change what runs.
                const globals = globalParamsOf(lines)
                const globalsJson = JSON.stringify([...globals.values])
                return splitStatements(doc.getText()).map((statement) => {
                    const block = paramsBlockAt(lines, statement.line)
                    // Count the placeholders the statement actually binds, not what a block declares:
                    // a global value may exist for another statement in the same document.
                    const used = new Set(placeholderNames(statement.sql))
                    const missing = [...used].filter((name) => !globals.values.has(name) && (block === null || !parseParams(block).values.has(name)))
                    const source = block === null ? "the document-wide -- global params:" : "its -- params: line"
                    return new vscode.CodeLens(new vscode.Range(statement.line, 0, statement.line, 0), {
                        title: used.size === 0 ? "▶ Run" : `▶ Run (${used.size} param${used.size === 1 ? "" : "s"})`,
                        tooltip: missing.length > 0
                            ? `No value for ${missing.map((name) => `:${name}`).join(", ")}. Add it to -- global params: or to a -- params: line above the statement.`
                            : used.size === 0
                                ? "Run this statement (Ctrl+Enter runs the selection or the whole document)"
                                : `Run this statement with ${used.size} value(s) from ${source}`,
                        command: "sqlite3-editor.runStatement",
                        arguments: [session, statement.sql, block, globalsJson],
                    })
                })
        },
    })
}
