import vscode from "vscode"
import path from "path"
import { randomUUID } from "crypto"
import { applyEdits, format, parse, ParseError } from "jsonc-parser/lib/esm/main"
import { MySqlClient } from "./mysql-client"
import type { MySqlConnectionConfig } from "./mysql-client"
import { openTunnel } from "./ssh-tunnel"
import { Catalog, registerExplorer } from "./database-explorer"
import { withCsp } from "./csp"
import type { Tunnel } from "./ssh-tunnel"
import { registerQueryEditor } from "./native-query-editor"
import { registerSqlCompletion } from "./sql-completion"
import { notebookSessionForDocument, registerSqlNotebook } from "./sql-notebook"
import { createSnapshotStore } from "./snapshot-store"
import { isHistoryEntry, mutateHistory, parseHistory } from "../shared/history-data"
import type { HistoryMutation } from "../shared/history-data"
import { packr, unpackr } from "../shared/msgpack"
export { registerQueryEditor } from "./native-query-editor"

/** The workspace-state keys the webview may write: its own view of the query results. */
const STATE_KEYS = /^(visibleColumns|columnWidths_v\d+|queryHistory|customViewerQuery|sort|filter)$/

/** A MySQL session has no file: `<connectionId>/<database>` identifies it in the query editor. */
const sessionKey = (config: MySqlConnectionConfig) => `${config.id}/${config.database}`

export const readConnections = (): MySqlConnectionConfig[] => {
    const raw = vscode.workspace.getConfiguration("sqlite3-editor").get<unknown[]>("mysqlConnections")
    if (!Array.isArray(raw)) { return [] }
    return raw.filter((entry): entry is MySqlConnectionConfig => {
        if (typeof entry !== "object" || entry === null) { return false }
        const { id, host, database, ssh } = entry as Record<string, unknown>
        if (typeof id !== "string" || id === "" || typeof host !== "string" || host === "" || typeof database !== "string" || database === "") { return false }
        // A tunnel that cannot be read would silently connect to the wrong place: drop the entry.
        return ssh === undefined || (typeof ssh === "object" && ssh !== null
            && typeof (ssh as Record<string, unknown>).host === "string" && (ssh as Record<string, unknown>).host !== "")
    })
}

const connectionLabel = (config: MySqlConnectionConfig) => config.name || `${config.host}/${config.database}`

export const activate = (context: vscode.ExtensionContext) => {
    /** Bodies of the snapshot documents, kept after their tab closes so a restored tab is not blank. */
    const snapshots = createSnapshotStore()

    /** Opens a read-only snapshot of a value in an editor tab; nothing is written back. */
    const openSnapshot = (content: string, name: string) => {
        const errors: ParseError[] = []
        parse(content, errors, { disallowComments: true, allowTrailingComma: false })
        const isJSON = content.trim().length > 0 && errors.length === 0
        const text = isJSON ? applyEdits(content, format(content, undefined, { insertSpaces: true, tabSize: 2 })) : content
        const file = name.replace(/[\\/\x00-\x1f:*?"<>|]/g, "_").slice(0, 160) || "value snapshot"
        const uri = vscode.Uri.from({ scheme: "sqlite-editor-snapshot", path: `/${randomUUID()}/${file}.${isJSON ? "json" : "txt"}` })
        snapshots.remember(uri.toString(), text)
        void vscode.workspace.openTextDocument(uri)
            // Not a preview tab: replacing it with the next double click would close the document
            // the user is still copying from.
            .then((doc) => vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: false, preserveFocus: false }))
            .then(undefined, (err: Error) => { snapshots.forget(uri.toString()); void vscode.window.showErrorMessage(`Could not open the snapshot: ${err.message}`) })
    }

    type Session = {
        key: string
        config: MySqlConnectionConfig
        client: MySqlClient
        tunnel?: Tunnel
        panel?: vscode.WebviewPanel
        listener?: vscode.Disposable
        landingTab: "history" | "schema"
        targetTable?: string
        generation: number
        catalog: Catalog
    }
    const sessions = new Map<string, Session>()
    const historyKey = (session: Session) => `queryHistory:${session.key}`
    const readHistory = (session: Session) => parseHistory(context.workspaceState.get(historyKey(session)))
    let historyWrites = Promise.resolve()
    const changeHistory = (session: Session, mutation: HistoryMutation) => {
        const operation = historyWrites.then(async () => {
            const entries = mutateHistory(readHistory(session), mutation)
            await context.workspaceState.update(historyKey(session), entries)
            void session.panel?.webview.postMessage({ type: "sqlite3-editor-query-history", entries })
        })
        historyWrites = operation.catch(() => undefined)
        return operation
    }
    const queryEditor = registerQueryEditor(context, {
        openSnapshot,
        onExecuted: (key, result) => {
            const session = sessions.get(key)
            if (session === undefined) { return }
            void changeHistory(session, {
                action: "record",
                entry: { ...result, database: session.config.database, truncated: false },
            }).catch((err: Error) => { void vscode.window.showWarningMessage(`Could not save query history: ${err.message}`) })
        },
    })
    registerSqlCompletion(context, (session) => queryEditor.getClient(session), notebookSessionForDocument)
    registerSqlNotebook(context, {
        getClient: (session) => queryEditor.getClient(session),
        sessions: () => [...sessions.values()].map((session) => ({
            key: session.key,
            label: `${connectionLabel(session.config)} · ${session.config.database}`,
        })),
        execute: (session, plan, options) => queryEditor.execute(session, plan, options),
        prepare: (source, block, globals) => queryEditor.prepare(source, block, globals),
        log: queryEditor.log,
    })

    /**
     * Opens (or reveals) the viewer panel of a session on History or on an object's structure page.
     * Closing the panel only closes the view: the connection, the SQL documents and the results panel
     * stay alive until Disconnect.
     */
    const attachViewer = async (session: Session, tab: Session["landingTab"], tableName?: string) => {
        session.landingTab = tab
        session.targetTable = tableName
        if (session.panel !== undefined) {
            session.panel.reveal()
            void session.panel.webview.postMessage({ type: "sqlite3-editor-viewer-tab", tab, tableName })
            return
        }
        const panel = vscode.window.createWebviewPanel("sqlite3-editor.mysql", `${connectionLabel(session.config)} · ${session.config.database}`, vscode.ViewColumn.Active, {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "webview")],
            enableFindWidget: false,
            retainContextWhenHidden: true,
        })
        session.panel = panel
        panel.onDidDispose(() => {
            session.listener?.dispose()
            session.listener = undefined
            session.panel = undefined
        })
        const html = withCsp((await vscode.workspace.fs.readFile(vscode.Uri.joinPath(context.extensionUri, "webview", "index.html"))).toString()
            .replace(/((?:src|href)=")\/([^"]+)(")/g, (_, m1, m2, m3) => m1 + panel.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "webview", m2)).toString() + m3), panel.webview)
        if (session.panel !== panel) { return }
        const panelId = Math.random().toString(36)
        session.listener = panel.webview.onDidReceiveMessage(({ requestId, path: url, body, coalesceKey }: { requestId: number, path: string, body: Uint8Array, coalesceKey?: string }) => {
            const res = {
                send: (buf: Buffer | Uint8Array) => { void panel.webview.postMessage({ type: "sqlite3-editor-server", requestId, body: new Uint8Array(buf) }) },
                status: (_code: 400) => ({ send: (text: string) => { void panel.webview.postMessage({ type: "sqlite3-editor-server", requestId, err: text }) } }),
            }
            switch (url) {
                case "/setState": {
                    const { key: stateKey, value } = packr.unpack(body) as { key: string, value: unknown }
                    // The webview owns a few named keys; history and anything else it invents stay out
                    // of the workspace state.
                    if (typeof stateKey !== "string" || !STATE_KEYS.test(stateKey) || stateKey.startsWith("queryHistory:")) { res.status(400).send("Invalid state key"); break }
                    context.workspaceState.update(stateKey, value)
                        .then(() => { res.send(packr.pack(null)) }, (err) => { res.status(400).send((err as Error).message) })
                    break
                } case "/downloadState": {
                    const keys = context.workspaceState.keys().filter((stateKey) => !stateKey.startsWith("queryHistory:"))
                    res.send(packr.pack(Object.fromEntries(keys.map((stateKey) => [stateKey, context.workspaceState.get(stateKey)]))))
                    break
                } case "/openRowInEditor": case "/openCellInEditor": {
                    // A read-only snapshot: the value is shown in an editor tab and never written back.
                    const { content, column, table, row } = unpackr.unpack(body) as { content: unknown, column: unknown, table?: string, row?: string }
                    if (typeof content !== "string" || typeof column !== "string") { res.status(400).send("Invalid cell content"); break }
                    openSnapshot(content, [table, row, column].filter(Boolean).join(" · "))
                    res.send(packr.pack(null))
                    break
                } case "/copyCellText": {
                    const request = unpackr.unpack(body) as { text?: unknown } | null
                    if (typeof request?.text !== "string") { res.status(400).send("Invalid cell text"); break }
                    void vscode.env.clipboard.writeText(request.text).then(
                        () => res.send(packr.pack(null)),
                        (err: unknown) => res.status(400).send(err instanceof Error ? err.message : String(err)),
                    )
                    break
                } case "/viewerReady": {
                    void panel.webview.postMessage({ type: "sqlite3-editor-viewer-tab", tab: session.landingTab, tableName: session.targetTable })
                    res.send(packr.pack(null))
                    break
                } case "/session": {
                    res.send(packr.pack({ database: session.config.database, tab: session.landingTab, tableName: session.targetTable }))
                    break
                } case "/readQueryHistory": {
                    void historyWrites.then(() => res.send(packr.pack(readHistory(session))))
                    break
                } case "/mutateQueryHistory": {
                    const mutation = unpackr.unpack(body) as HistoryMutation | null
                    if (mutation?.action === "record" || mutation?.action === "restore") {
                        if (!isHistoryEntry(mutation.entry) || mutation.entry.database !== session.config.database
                            || (mutation.action === "restore" && !Number.isSafeInteger(mutation.index))) {
                            res.status(400).send("Invalid history entry")
                            break
                        }
                    } else if (mutation?.action !== "clear" && !(mutation?.action === "remove" && Number.isSafeInteger(mutation.executedAt))) {
                        res.status(400).send("Invalid history action")
                        break
                    }
                    void changeHistory(session, mutation).then(() => res.send(packr.pack(null)), (err: Error) => res.status(400).send(err.message))
                    break
                } case "/openNativeQuery": {
                    const { tableName, prefill } = unpackr.unpack(body) as { tableName?: string, prefill?: string }
                    queryEditor.open(session.key, tableName, prefill).then(() => res.send(packr.pack(null)), (err) => res.status(400).send((err as Error).message))
                    break
                } case "/openQueryFile": {
                    vscode.window.showOpenDialog({ canSelectMany: false, filters: { SQL: ["sql"] } }).then(async (uris) => {
                        if (!uris?.[0]) { res.send(packr.pack(null)); return }
                        const bytes = await vscode.workspace.fs.readFile(uris[0])
                        res.send(packr.pack({ name: uris[0].fsPath, content: Buffer.from(bytes).toString("utf8") }))
                    }).then(undefined, (err: Error) => res.status(400).send(err.message))
                    break
                } case "/saveQueryFile": {
                    const { content } = unpackr.unpack(body) as { content: string }
                    if (typeof content !== "string") { res.status(400).send("Invalid query content"); break }
                    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
                    const defaultUri = folder ? vscode.Uri.file(path.join(folder, "query.sql")) : undefined
                    vscode.window.showSaveDialog({ filters: { SQL: ["sql"] }, defaultUri }).then(async (uri) => {
                        if (!uri) { res.send(packr.pack(null)); return }
                        await vscode.workspace.fs.writeFile(uri, Buffer.from(content, "utf8"))
                        res.send(packr.pack(uri.fsPath))
                    }).then(undefined, (err: Error) => res.status(400).send(err.message))
                    break
                } default: {
                    let coalesce: string | undefined
                    try {
                        if (url === "/query" && coalesceKey && unpackr.unpack(body).mode === "r") { coalesce = panelId + ":" + coalesceKey }
                    } catch { /* Invalid requests are reported by the client. */ }
                    session.client.request(body, (data) => res.send(data), (err) => { res.status(400).send(err.message) }, coalesce)
                    break
                }
            }
        })
        panel.webview.html = html
        panel.reveal()
    }

    /** Ends a session: close the connection, its results and its viewer panel. */
    const endSession = async (key: string) => {
        const session = sessions.get(key)
        if (session === undefined) { return }
        sessions.delete(key)
        publishExplorer()
        session.listener?.dispose()
        queryEditor.removeConnection(key, session.client)
        queryEditor.disposeResults(key)
        session.panel?.dispose()
        await session.client.close()
        await session.tunnel?.close()
    }

    const pending = new Map<string, Promise<Session>>()
    let generation = 0
    const makeCatalog = (client: MySqlClient) => new Catalog((sql, params) => client.query(sql, params))
    const startSession = async (config: MySqlConnectionConfig): Promise<Session> => {
        const key = sessionKey(config)
        const tunnel = config.ssh && await openTunnel(config.ssh, { host: config.host, port: config.port ?? 3306 })
        try {
            const client = await MySqlClient.connect(config, tunnel && { host: "127.0.0.1", port: tunnel.localPort })
            const session: Session = { key, client, config, tunnel, landingTab: "history", generation: ++generation, catalog: makeCatalog(client) }
            sessions.set(key, session)
            queryEditor.addConnection(key, client)
            publishExplorer()
            return session
        } catch (err) { await tunnel?.close(); throw err }
    }
    const ensureSession = (config: MySqlConnectionConfig) => {
        const key = sessionKey(config)
        const existing = sessions.get(key)
        if (existing) { return Promise.resolve(existing) }
        const inflight = pending.get(key)
        if (inflight) { return inflight }
        const promise = startSession(config).finally(() => pending.delete(key))
        pending.set(key, promise)
        return promise
    }
    const publishExplorer: () => void = registerExplorer(context, {
        connections: () => {
            const configs = new Map(readConnections().map(c => [sessionKey(c), c]))
            for (const [key, session] of sessions) { configs.set(key, session.config) }
            return [...configs].map(([key, c]) => ({ key, database: c.database, label: typeof c.name === "string" && c.name || c.id,
                connected: sessions.has(key), generation: sessions.get(key)?.generation ?? 0 }))
        },
        catalog: key => sessions.get(key)?.catalog,
        connect: async key => {
            const config = readConnections().find(c => sessionKey(c) === key)
            if (!config) { throw new Error("Connection no longer configured") }
            await ensureSession(config)
        },
        refresh: key => {
            const session = sessions.get(key)
            if (session) { session.catalog = makeCatalog(session.client); session.generation = ++generation; publishExplorer() }
        },
        disconnect: endSession,
        open: async (key, table) => { const session = sessions.get(key); if (session) { await attachViewer(session, "schema", table) } },
    })

    const connect = async () => {
        const configs = readConnections()
        if (configs.length === 0) {
            const open = "Open settings"
            const picked = await vscode.window.showErrorMessage("No MySQL connection is configured. Add one to 'sqlite3-editor.mysqlConnections'.", open)
            if (picked === open) { await vscode.commands.executeCommand("workbench.action.openSettings", "sqlite3-editor.mysqlConnections") }
            return
        }
        const picked = await vscode.window.showQuickPick(configs.map((config) => ({
            label: connectionLabel(config),
            description: `${config.user ?? ""}@${config.host}:${config.port ?? 3306}${config.ssh === undefined ? "" : ` via ssh ${config.ssh.host}`}`,
            config,
        })), { placeHolder: "Connect to MySQL" })
        if (!picked) { return }
        try {
            const session = await ensureSession(picked.config)
            await attachViewer(session, "history")
        } catch (err) {
            void vscode.window.showErrorMessage(`Could not connect to ${connectionLabel(picked.config)}: ${err instanceof Error ? err.message : String(err)}`)
        }
    }

    /** Reopens the query history of an open session; the connection outlives its panel. */
    const showQueryHistory = async () => {
        const keys = [...sessions.keys()]
        if (keys.length === 0) { void vscode.window.showInformationMessage("No MySQL session is open. Run 'Connect to MySQL' first."); return }
        const picked = await vscode.window.showQuickPick(keys, { placeHolder: "Show the query history of which session?" })
        if (picked === undefined) { return }
        const session = sessions.get(picked)
        if (session !== undefined) { await attachViewer(session, "history") }
    }

    const disconnect = async () => {
        const keys = [...sessions.keys()]
        if (keys.length === 0) { void vscode.window.showInformationMessage("No MySQL session is open."); return }
        const picked = await vscode.window.showQuickPick(keys, { placeHolder: "Disconnect which session?" })
        if (picked === undefined) { return }
        await endSession(picked)
    }

    context.subscriptions.push(
        vscode.commands.registerCommand("sqlite3-editor.showQueryHistory", showQueryHistory),
        // Kept as a hidden alias so an existing keybinding or script that still calls the old command
        // opens the query history instead of a removed mode.
        vscode.commands.registerCommand("sqlite3-editor.showBrowser", showQueryHistory),
        vscode.commands.registerCommand("sqlite3-editor.disconnectMySql", disconnect),
        { dispose: () => { for (const key of [...sessions.keys()]) { void endSession(key) } } },
        vscode.workspace.registerTextDocumentContentProvider("sqlite-editor-snapshot", {
            provideTextDocumentContent: (uri) => snapshots.read(uri.toString()),
        }),
        vscode.commands.registerCommand("sqlite3-editor.copyValue", async () => {
            // A read-only editor answers ⌘C, but focus and empty selections make that unreliable;
            // this command copies the whole snapshot whatever the selection is.
            const editor = vscode.window.activeTextEditor
            if (editor === undefined || editor.document.uri.scheme !== "sqlite-editor-snapshot") { return }
            await vscode.env.clipboard.writeText(editor.document.getText())
        }),
        vscode.commands.registerCommand("sqlite3-editor.connectMySql", connect),
    )
}

export const deactivate = () => { }
