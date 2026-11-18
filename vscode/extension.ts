import vscode from "vscode"
import path from "path"
import { Packr, Unpackr } from "msgpackr"
import { randomUUID } from "crypto"
import { applyEdits, format, parse, ParseError } from "jsonc-parser/lib/esm/main"
import { MySqlClient } from "./mysql-client"
import type { MySqlConnectionConfig } from "./mysql-client"
import { openTunnel } from "./ssh-tunnel"
import type { Tunnel } from "./ssh-tunnel"
import { registerQueryEditor } from "./native-query-editor"
import { registerSqlCompletion } from "./sql-completion"
export { registerQueryEditor } from "./native-query-editor"

const packr = new Packr({ useRecords: false, preserveNumericTypes: true })
const unpackr = new Unpackr({ largeBigIntToFloat: false, int64AsNumber: false, mapsAsObjects: true, useRecords: true, preserveNumericTypes: true })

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
    /** Opens a read-only snapshot of a value in an editor tab; nothing is written back. */
    const openSnapshot = (content: string, name: string) => {
        const errors: ParseError[] = []
        parse(content, errors, { disallowComments: true, allowTrailingComma: false })
        const isJSON = content.trim().length > 0 && errors.length === 0
        const text = isJSON ? applyEdits(content, format(content, undefined, { insertSpaces: true, tabSize: 2 })) : content
        const file = name.replace(/[\\/\x00-\x1f:*?"<>|]/g, "_").slice(0, 160) || "value snapshot"
        const uri = vscode.Uri.from({ scheme: "sqlite-editor-snapshot", path: `/${randomUUID()}/${file}.${isJSON ? "json" : "txt"}` })
        snapshots.set(uri.toString(), text)
        void vscode.workspace.openTextDocument(uri)
            .then((doc) => vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true }))
            .then(undefined, (err: Error) => { snapshots.delete(uri.toString()); void vscode.window.showErrorMessage(`Could not open the snapshot: ${err.message}`) })
    }

    const queryEditor = registerQueryEditor(context, { openSnapshot })
    registerSqlCompletion(context, (session) => queryEditor.getClient(session))
    type Session = {
        key: string
        config: MySqlConnectionConfig
        client: MySqlClient
        tunnel?: Tunnel
        panel?: vscode.WebviewPanel
        listener?: vscode.Disposable
    }
    const sessions = new Map<string, Session>()
    const snapshots = new Map<string, string>()

    /**
     * Opens (or reveals) the table browser of a session. Closing the panel only closes the view:
     * the connection, the SQL documents and the results panel stay alive until Disconnect.
     */
    const attachViewer = async (session: Session, focus = false) => {
        if (session.panel !== undefined) { session.panel.reveal(undefined, !focus); return }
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
        panel.webview.html = (await vscode.workspace.fs.readFile(vscode.Uri.joinPath(context.extensionUri, "webview", "index.html"))).toString()
            .replace(/((?:src|href)=")\/([^"]+)(")/g, (_, m1, m2, m3) => m1 + panel.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "webview", m2)).toString() + m3)
        const panelId = Math.random().toString(36)
        session.listener = panel.webview.onDidReceiveMessage(({ requestId, path: url, body, coalesceKey }: { requestId: number, path: string, body: Uint8Array, coalesceKey?: string }) => {
            const res = {
                send: (buf: Buffer | Uint8Array) => { void panel.webview.postMessage({ type: "sqlite3-editor-server", requestId, body: new Uint8Array(buf) }) },
                status: (_code: 400) => ({ send: (text: string) => { void panel.webview.postMessage({ type: "sqlite3-editor-server", requestId, err: text }) } }),
            }
            switch (url) {
                case "/setState": {
                    const { key: stateKey, value } = packr.unpack(body) as { key: string, value: unknown }
                    context.workspaceState.update(stateKey, value)
                        .then(() => { res.send(packr.pack(null)) }, (err) => { res.status(400).send((err as Error).message) })
                    break
                } case "/downloadState": {
                    res.send(packr.pack(Object.fromEntries(context.workspaceState.keys().map((stateKey) => [stateKey, context.workspaceState.get(stateKey)]))))
                    break
                } case "/openRowInEditor": case "/openCellInEditor": {
                    // A read-only snapshot: the value is shown in an editor tab and never written back.
                    const { content, column, table, row } = unpackr.unpack(body) as { content: unknown, column: unknown, table?: string, row?: string }
                    if (typeof content !== "string" || typeof column !== "string") { res.status(400).send("Invalid cell content"); break }
                    openSnapshot(content, [table, row, column].filter(Boolean).join(" · "))
                    res.send(packr.pack(null))
                    break
                } case "/session": {
                    // The webview has no other way to learn which database it is attached to.
                    res.send(packr.pack({ database: session.config.database }))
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
        panel.reveal(undefined, !focus)
    }

    /** Ends a session: close the connection, its results and its table browser. */
    const endSession = async (key: string) => {
        const session = sessions.get(key)
        if (session === undefined) { return }
        sessions.delete(key)
        session.listener?.dispose()
        queryEditor.removeConnection(key, session.client)
        queryEditor.disposeResults(key)
        session.panel?.dispose()
        await session.client.close()
        await session.tunnel?.close()
    }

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
        const key = sessionKey(picked.config)

        let session = sessions.get(key)
        if (session === undefined) {
            // A configured tunnel replaces the server address with a local forwarded port.
            let tunnel: Tunnel | undefined
            if (picked.config.ssh !== undefined) {
                try {
                    tunnel = await openTunnel(picked.config.ssh, { host: picked.config.host, port: picked.config.port ?? 3306 })
                } catch (err) {
                    void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err))
                    return
                }
            }
            let client: MySqlClient
            try {
                client = await MySqlClient.connect(picked.config, tunnel === undefined ? undefined : { host: "127.0.0.1", port: tunnel.localPort })
            } catch (err) {
                await tunnel?.close()
                void vscode.window.showErrorMessage(`Could not connect to ${connectionLabel(picked.config)}: ${err instanceof Error ? err.message : String(err)}`)
                return
            }
            session = { key, config: picked.config, client, tunnel }
            sessions.set(key, session)
            queryEditor.addConnection(key, client)
        }
        // Open the browser behind, then land in the SQL document of this session.
        await attachViewer(session)
        await queryEditor.open(key).catch((err: Error) => { console.error("Opening the SQL document failed", err) })
    }

    /** Reopens the table browser of an open session; the connection outlives its panel. */
    const showBrowser = async () => {
        const keys = [...sessions.keys()]
        if (keys.length === 0) { void vscode.window.showInformationMessage("No MySQL session is open. Run 'Connect to MySQL' first."); return }
        const picked = await vscode.window.showQuickPick(keys, { placeHolder: "Show the table browser of which session?" })
        if (picked === undefined) { return }
        const session = sessions.get(picked)
        if (session !== undefined) { await attachViewer(session, true) }
    }

    const disconnect = async () => {
        const keys = [...sessions.keys()]
        if (keys.length === 0) { void vscode.window.showInformationMessage("No MySQL session is open."); return }
        const picked = await vscode.window.showQuickPick(keys, { placeHolder: "Disconnect which session?" })
        if (picked === undefined) { return }
        await endSession(picked)
    }

    context.subscriptions.push(
        vscode.commands.registerCommand("sqlite3-editor.showBrowser", showBrowser),
        vscode.commands.registerCommand("sqlite3-editor.disconnectMySql", disconnect),
        { dispose: () => { for (const key of [...sessions.keys()]) { void endSession(key) } } },
        vscode.workspace.registerTextDocumentContentProvider("sqlite-editor-snapshot", {
            provideTextDocumentContent: (uri) => snapshots.get(uri.toString()) ?? "",
        }),
        vscode.workspace.onDidCloseTextDocument((doc) => { if (doc.uri.scheme === "sqlite-editor-snapshot") { snapshots.delete(doc.uri.toString()) } }),
        vscode.commands.registerCommand("sqlite3-editor.connectMySql", connect),
    )
}

export const deactivate = () => { }
