import vscode from "vscode"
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

    type PanelKind = "history" | "schema" | "diagram"
    type Session = {
        key: string
        config: MySqlConnectionConfig
        client: MySqlClient
        tunnel?: Tunnel
        /** One panel per route, so History, a structure page and the diagram are separate editor tabs. */
        panels: Partial<Record<PanelKind, vscode.WebviewPanel>>
        listeners: Partial<Record<PanelKind, vscode.Disposable>>
        opening: Partial<Record<PanelKind, Promise<void>>>
        /** The object the schema panel shows; the history panel has no target. */
        targetTable?: string
        /** A view keeps its structure page, but it is not part of the table diagram. */
        targetIsTable?: boolean
        /** The table the diagram focuses on; undefined shows the whole schema. */
        diagramFocus?: string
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
            void session.panels.history?.webview.postMessage({ type: "sqlite3-editor-query-history", entries })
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

    const panelTitle = (session: Session, kind: PanelKind) => {
        const label = `${connectionLabel(session.config)} · ${session.config.database}`
        if (kind === "history") { return `Query History · ${label}` }
        if (kind === "diagram") { return `Schema Diagram · ${label}` }
        return `${session.targetTable ?? "Schema"} · Schema · ${label}`
    }

    /** The route announcement the Webview uses to build its own panel state. */
    const panelSession = (session: Session, kind: PanelKind) => ({
        database: session.config.database,
        tab: kind,
        connectionLabel: connectionLabel(session.config),
        ...(kind === "schema" && session.targetTable !== undefined
            ? { tableName: session.targetTable, canDiagram: session.targetIsTable === true }
            : {}),
        ...(kind === "diagram" && session.diagramFocus !== undefined ? { focusTable: session.diagramFocus } : {}),
    })

    /**
     * Creates the panel of one route. The panel is registered before its HTML is read, so a second
     * open in the same tick finds it and a disposal during the read leaves nothing behind.
     */
    const createPanel = async (session: Session, kind: PanelKind) => {
        const panel = vscode.window.createWebviewPanel("sqlite3-editor.mysql", panelTitle(session, kind), vscode.ViewColumn.Active, {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "webview")],
            enableFindWidget: false,
            retainContextWhenHidden: true,
        })
        session.panels[kind] = panel
        const visibility = panel.onDidChangeViewState(() => {
            if (!panel.visible) { return }
            if (kind === "schema") {
                if (session.targetTable !== undefined) {
                    void panel.webview.postMessage({ type: "sqlite3-editor-viewer-tab", tab: kind, tableName: session.targetTable, canDiagram: session.targetIsTable === true })
                }
                return
            }
            if (kind === "diagram") {
                void panel.webview.postMessage({ type: "sqlite3-editor-diagram-refresh" })
                return
            }
            // A hidden Webview can miss a history update while SQL runs in another editor.
            void historyWrites.then(() => {
                if (session.panels.history === panel && panel.visible) {
                    void panel.webview.postMessage({ type: "sqlite3-editor-query-history", entries: readHistory(session) })
                }
            })
        })
        panel.onDidDispose(() => {
            visibility.dispose()
            if (session.panels[kind] !== panel) { return }
            delete session.panels[kind]
            session.listeners[kind]?.dispose()
            delete session.listeners[kind]
        })
        let html: string
        try {
            const body = (await vscode.workspace.fs.readFile(vscode.Uri.joinPath(context.extensionUri, "webview", "index.html"))).toString()
            html = withCsp(body.replace(/((?:src|href)=")\/([^"]+)(")/g, (_, m1, m2, m3) => m1 + panel.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "webview", m2)).toString() + m3), panel.webview)
        } catch (err) {
            // Do not leave a registered panel without HTML behind: the next open would reveal it.
            if (session.panels[kind] === panel) { panel.dispose() }
            throw err
        }
        // The panel, and maybe the whole session, can be closed while the HTML is being read.
        if (session.panels[kind] !== panel) { return }
        const panelId = Math.random().toString(36)
        session.listeners[kind] = panel.webview.onDidReceiveMessage(({ requestId, path: url, body, coalesceKey }: { requestId: number, path: string, body: Uint8Array, coalesceKey?: string }) => {
            const res = {
                send: (buf: Buffer | Uint8Array) => { void panel.webview.postMessage({ type: "sqlite3-editor-server", requestId, body: new Uint8Array(buf) }) },
                status: (_code: 400) => ({ send: (text: string) => { void panel.webview.postMessage({ type: "sqlite3-editor-server", requestId, err: text }) } }),
            }
            switch (url) {
                case "/downloadState": {
                    const keys = context.workspaceState.keys().filter((stateKey) => !stateKey.startsWith("queryHistory:"))
                    res.send(packr.pack(Object.fromEntries(keys.map((stateKey) => [stateKey, context.workspaceState.get(stateKey)]))))
                    break
                } case "/openCellInEditor": {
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
                    void panel.webview.postMessage({ type: "sqlite3-editor-viewer-tab", tab: kind,
                        ...(kind === "schema" && session.targetTable !== undefined ? { tableName: session.targetTable, canDiagram: session.targetIsTable === true } : {}),
                        ...(kind === "diagram" && session.diagramFocus !== undefined ? { focusTable: session.diagramFocus } : {}) })
                    res.send(packr.pack(null))
                    break
                } case "/session": {
                    res.send(packr.pack(panelSession(session, kind)))
                    break
                } case "/diagram": case "/refreshDiagram": {
                    if (kind !== "diagram" || sessions.get(session.key) !== session) { res.status(400).send("Invalid diagram request"); break }
                    if (url === "/refreshDiagram") { refreshCatalog(session) }
                    const catalog = session.catalog
                    const isCurrent = () => sessions.get(session.key) === session && session.panels.diagram === panel && session.catalog === catalog
                    void catalog.diagram().then(diagram => {
                        if (isCurrent()) { res.send(packr.pack(diagram)) }
                        else { res.status(400).send("The database changed. Retry the request.") }
                    }, () => res.status(400).send("Check the connection and metadata permissions, then retry."))
                    break
                } case "/openDiagram": {
                    // Show in Diagram is only offered by a table's structure page, never by a view.
                    if (kind !== "schema" || sessions.get(session.key) !== session || session.targetIsTable !== true) { res.status(400).send("Invalid diagram request"); break }
                    const request = unpackr.unpack(body) as { table?: unknown } | null
                    const table = request?.table
                    if (typeof table !== "string" || table !== session.targetTable) { res.status(400).send("Invalid table"); break }
                    const catalog = session.catalog
                    catalog.tables().then(tables => {
                        if (sessions.get(session.key) !== session || session.catalog !== catalog || session.panels.schema !== panel || session.targetTable !== table) { res.status(400).send("Target changed"); return }
                        const target = tables.find(item => item.name === table)
                        if (target === undefined || target.type !== "table") { res.status(400).send("Views are not shown in the Schema Diagram"); return }
                        return openPanel(session, "diagram", table)
                            .then(() => res.send(packr.pack(null)), (err: Error) => res.status(400).send(err.message))
                    }, (err: Error) => res.status(400).send(err.message))
                    break
                } case "/openSchema": {
                    if (kind !== "diagram" || sessions.get(session.key) !== session) { res.status(400).send("Invalid schema request"); break }
                    const request = unpackr.unpack(body) as { table?: unknown } | null
                    const table = request?.table
                    if (typeof table !== "string") { res.status(400).send("Invalid table"); break }
                    const catalog = session.catalog
                    catalog.tables().then(tables => {
                        if (sessions.get(session.key) !== session || session.catalog !== catalog || session.panels.diagram !== panel) { res.status(400).send("Session changed"); return }
                        const target = tables.find(item => item.name === table)
                        if (target?.type !== "table") { res.status(400).send("Unknown table"); return }
                        // Open Schema reuses the session's one structure tab, like an Explorer click.
                        return openPanel(session, "schema", table, target.type === "table")
                            .then(() => res.send(packr.pack(null)), (err: Error) => res.status(400).send(err.message))
                    }, (err: Error) => res.status(400).send(err.message))
                    break
                } case "/readQueryHistory": {
                    void historyWrites.then(() => res.send(packr.pack(readHistory(session))))
                    break
                } case "/mutateQueryHistory": {
                    const mutation = unpackr.unpack(body) as HistoryMutation | null
                    // Successful executions are recorded by the host when the SQL editor runs a
                    // statement. The removed Custom query mode could also record one from the
                    // webview; that legacy path stays closed.
                    if (mutation?.action === "record") { res.status(400).send("Invalid history action"); break }
                    if (mutation?.action === "restore") {
                        if (!isHistoryEntry(mutation.entry) || mutation.entry.database !== session.config.database
                            || !Number.isSafeInteger(mutation.index)) {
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
                } case "/query": {
                    let coalesce: string | undefined
                    try {
                        if (coalesceKey && unpackr.unpack(body).mode === "r") { coalesce = panelId + ":" + coalesceKey }
                    } catch { /* Invalid requests are reported by the client. */ }
                    session.client.request(body, (data) => res.send(data), (err) => { res.status(400).send(err.message) }, coalesce)
                    break
                } default: res.status(400).send("Unknown request")
            }
        })
        panel.webview.html = html
    }

    /**
     * Opens or reveals one route of a session. History, a structure page and the diagram own separate
     * panels, so opening one keeps the state of the others, and reopening a route reveals that tab.
     */
    const openPanel = async (session: Session, kind: PanelKind, tableName?: string, isTable?: boolean) => {
        if (kind === "schema") { session.targetTable = tableName; session.targetIsTable = isTable }
        if (kind === "diagram") { session.diagramFocus = tableName }
        const existing = session.panels[kind]
        if (existing !== undefined) {
            existing.title = panelTitle(session, kind)
            existing.reveal()
            // The route is fixed by the panel. A structure page and the diagram change their target.
            if (kind === "schema" && session.targetTable !== undefined) {
                void existing.webview.postMessage({ type: "sqlite3-editor-viewer-tab", tab: kind, tableName: session.targetTable, canDiagram: session.targetIsTable === true })
            } else if (kind === "diagram") {
                void existing.webview.postMessage({ type: "sqlite3-editor-diagram", ...(session.diagramFocus === undefined ? {} : { focusTable: session.diagramFocus }) })
            }
            await session.opening[kind]
            return
        }
        const creation = createPanel(session, kind)
        session.opening[kind] = creation
        try { await creation } finally { if (session.opening[kind] === creation) { delete session.opening[kind] } }
    }

    /** Ends a session: close the connection, its results and its viewer panel. */
    const endSession = async (key: string) => {
        const session = sessions.get(key)
        if (session === undefined) { return }
        sessions.delete(key)
        publishExplorer()
        queryEditor.removeConnection(key, session.client)
        queryEditor.disposeResults(key)
        // Closing a panel only closes a view; ending the session closes every view it owns.
        session.panels.history?.dispose()
        session.panels.schema?.dispose()
        session.panels.diagram?.dispose()
        await session.client.close()
        await session.tunnel?.close()
    }

    const pending = new Map<string, Promise<Session>>()
    let generation = 0
    const makeCatalog = (client: MySqlClient) => new Catalog((sql, params) => client.query(sql, params))
    /**
     * A refresh abandons the old generation: its table list, structures and diagram become stale.
     * Explorer reads check the catalog they started with, and the diagram reloads its metadata.
     */
    const refreshCatalog = (session: Session) => {
        session.catalog = makeCatalog(session.client)
        session.generation = ++generation
        publishExplorer()
    }
    const startSession = async (config: MySqlConnectionConfig): Promise<Session> => {
        const key = sessionKey(config)
        const tunnel = config.ssh && await openTunnel(config.ssh, { host: config.host, port: config.port ?? 3306 })
        try {
            const client = await MySqlClient.connect(config, tunnel && { host: "127.0.0.1", port: tunnel.localPort })
            const session: Session = { key, client, config, tunnel, panels: {}, listeners: {}, opening: {}, generation: ++generation, catalog: makeCatalog(client) }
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
    const publishExplorer: (selectKey?: string) => void = registerExplorer(context, {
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
            if (session) {
                // Explorer Refresh makes the diagram read the new catalog, even while it is hidden.
                refreshCatalog(session)
                void session.panels.diagram?.webview.postMessage({ type: "sqlite3-editor-diagram-refresh" })
            }
        },
        disconnect: endSession,
        open: async (key, table) => {
            const session = sessions.get(key)
            if (session === undefined) { return }
            // The structure page itself never depends on this lookup; only Show in Diagram does.
            let isTable = false
            try { isTable = (await session.catalog.tables()).find(item => item.name === table)?.type === "table" } catch { /* Keep the page readable */ }
            await openPanel(session, "schema", table, isTable)
        },
        openHistory: async key => { const session = sessions.get(key); if (session !== undefined) { await openPanel(session, "history") } },
        openSqlEditor: async key => { if (sessions.has(key)) { await queryEditor.open(key) } },
        openDiagram: async (key, table) => { const session = sessions.get(key); if (session !== undefined) { await openPanel(session, "diagram", table) } },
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
            // A connection is not a page: show the Explorer with this session selected and leave
            // History closed until the user asks for it.
            publishExplorer(session.key)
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
        if (session !== undefined) { await openPanel(session, "history") }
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
