import vscode from "vscode"
import { getTableList, getColumns, getIndexes } from "../shared/mysql-metadata"
import type { MetadataQuery, TableListItem } from "../shared/mysql-metadata"
import type { ExplorerConnection, ExplorerConnections, ExplorerRequest, Structure } from "../shared/explorer"
import { withCsp } from "./csp"

/** One cache per session generation. Failed requests do not poison later retries. */
export class Catalog {
    private list?: Promise<TableListItem[]>
    private details = new Map<string, Promise<Structure>>()
    constructor(private query: MetadataQuery) {}
    tables() {
        return this.list ??= getTableList(this.query).catch(err => { this.list = undefined; throw err })
    }
    async check(name: string) {
        if (!(await this.tables()).some(table => table.name === name)) { throw new Error("Unknown table") }
    }
    async structure(name: string) {
        await this.check(name)
        const cached = this.details.get(name)
        if (cached) { return cached }
        const request = Promise.all([getColumns(name, this.query), getIndexes(name, this.query)])
            .then(([columns, indexes]) => ({ columns, indexes }))
            .catch(err => { this.details.delete(name); throw err })
        this.details.set(name, request)
        return request
    }
}

type Deps = {
    connections(): ExplorerConnection[]
    catalog(key: string): Catalog | undefined
    connect(key: string): Promise<void>
    disconnect(key: string): Promise<void>
    refresh(key: string): void
    open(key: string, table: string): Promise<void>
    openSqlEditor(key: string): Promise<void>
    openHistory(key: string): Promise<void>
}

export const registerExplorer = (context: vscode.ExtensionContext, deps: Deps) => {
    let current: vscode.WebviewView | undefined
    let readyView: vscode.WebviewView | undefined
    let navigation = 0
    let requestedSelection: { key: string } | undefined
    const publish = (selectKey?: string) => {
        if (selectKey !== undefined) {
            requestedSelection = { key: selectKey }
            // The Webview can exist before its script is ready to receive the selection.
            void vscode.commands.executeCommand("sqlite3-editor.databaseExplorer.focus")
        }
        const view = current
        if (view === undefined || view !== readyView) { return }
        const selected = requestedSelection
        const message: ExplorerConnections = { type: "connections", items: deps.connections(),
            ...(selected === undefined ? {} : { selectKey: selected.key }) }
        void view.webview.postMessage(message).then(delivered => {
            if (delivered && view === current && requestedSelection === selected) { requestedSelection = undefined }
        }, () => undefined)
    }
    context.subscriptions.push(vscode.window.registerWebviewViewProvider("sqlite3-editor.databaseExplorer", {
        async resolveWebviewView(view) {
            current = view
            const { webview } = view
            const root = vscode.Uri.joinPath(context.extensionUri, "webview")
            webview.options = { enableScripts: true, localResourceRoots: [root] }
            const listener = webview.onDidReceiveMessage(async (request: ExplorerRequest) => {
                if (current !== view || !request || !Number.isSafeInteger(request.id)) { return }
                const reply = (data?: unknown, error?: string) => {
                    if (current === view) { void webview.postMessage({ type: "reply", id: request.id, data, error }) }
                }
                try {
                    if (request.action === "ready") { readyView = view; publish(); reply(); return }
                    if (request.action === "settings") {
                        await vscode.commands.executeCommand("workbench.action.openSettings", "sqlite3-editor.mysqlConnections"); reply(); return
                    }
                    const entry = deps.connections().find(c => c.key === request.key)
                    if (!entry || entry.generation !== request.generation) { reply(undefined, "Connection changed. Try again."); return }
                    const key = entry.key
                    if (request.action === "connect") { await deps.connect(key); reply(); return }
                    if (request.action === "openSqlEditor" || request.action === "openHistory") {
                        if (!entry.connected || !deps.catalog(key)) { reply(undefined, "Connection is closed."); return }
                        // A slow table lookup must not take focus after the user chooses an editor.
                        navigation++
                        if (request.action === "openSqlEditor") { await deps.openSqlEditor(key) } else { await deps.openHistory(key) }
                        reply();
                        return
                    }
                    const catalog = deps.catalog(key)
                    if (!catalog) { reply(undefined, "Connection is closed."); return }
                    switch (request.action) {
                        case "refresh": deps.refresh(key); break
                        case "disconnect": await deps.disconnect(key); break
                        case "tables": { const data = await catalog.tables(); reply(deps.catalog(key) === catalog ? data : undefined); return }
                        case "structure": case "open": {
                            const table = request.table
                            if (typeof table !== "string") { throw new Error("Invalid table") }
                            if (request.action === "open") {
                                const turn = ++navigation
                                await catalog.check(table)
                                if (current === view && deps.catalog(key) === catalog && navigation === turn) { await deps.open(key, table) }
                            } else {
                                const data = await catalog.structure(table); reply(deps.catalog(key) === catalog ? data : undefined); return
                            }
                            break
                        }
                        default: throw new Error("Unknown operation")
                    }
                    reply()
                } catch {
                    // Driver errors can contain addresses or SQL. Only return operation-level errors here.
                    reply(undefined, request.action === "connect" ? "Connection failed. Check the connection settings and try again." : "Could not complete the request. Check the connection and permissions, then retry.")
                }
            })
            const visibility = view.onDidChangeVisibility(() => { if (view.visible && view === current) { publish() } })
            view.onDidDispose(() => {
                listener.dispose()
                visibility.dispose()
                if (current === view) { current = undefined }
                if (readyView === view) { readyView = undefined }
            })
            const body = Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "explorer.html"))).toString("utf8")
            if (current !== view) { return }
            webview.html = withCsp(body.replace(/((?:src|href)=")\/([^"]+)(")/g, (_, start, asset, end) => start + webview.asWebviewUri(vscode.Uri.joinPath(root, asset)) + end), webview)
        },
    }), vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration("sqlite3-editor.mysqlConnections")) { publish() } }))
    return publish
}
