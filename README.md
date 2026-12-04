# MySQL Viewer for VSCode

A read-only MySQL browser for VS Code. It shows a database as pages of records, lets you sort and
filter them, and runs read-only SQL. Nothing in this extension writes to the database.

This project began as a derivative of [vscode-sqlite3-editor](https://github.com/yy0931/sqlite3-editor)
by yy0931 and keeps its GPL-3.0 license. See [NOTICE](NOTICE) for the original copyright and for what
changed.

## What it does

- Select a table or view in Database Explorer to open its Schema page. The Data section shows 10 records per page.
- Copy or open a cell to read its full text or JSON value. The grid shows a short preview.
- Inspect columns, indexes, and the `CREATE TABLE` or `CREATE VIEW` statement.
- Run `SELECT`, `SHOW`, `DESCRIBE`, `EXPLAIN`, `TABLE` and `VALUES` in the viewer or in a SQL document
  with `Ctrl+Enter`.
- Open a read-only JSON snapshot of a row in an editor tab.
- Results are bounded: a statement without its own `LIMIT` is read as at most 500 rows, and one cell
  keeps at most 655,360 characters. The panel says when either limit applied, so a short result is
  never mistaken for a complete one. Add a `LIMIT`, a narrower filter or `SUBSTRING()` for more.

Every statement the extension sends is checked twice: an allow list on the client, and a read-only
session on the server (`SET SESSION TRANSACTION READ ONLY`). `INSERT`, `UPDATE`, `DELETE`, DDL and
`SET` cannot run. The viewer and the SQL editor share one scanner (`shared/sql-lexer.ts`) and one
policy (`shared/readonly.ts`), so a statement is judged the same way in both places. Comments,
string literals and `/*! ... */` blocks are handled as MySQL handles them: a versioned comment is
code, and `--` only starts a comment after a space.

## Database Explorer

Select **MySQL Viewer** in the Activity Bar. Select a connection at the top of the explorer.
If the connection is offline, select **Connect** to open its database.

- Use **Filter tables** to find a table or view in the selected database.
- Select a table or view to see its Data, Columns, and Indexes in the editor.
- Select **Schema Diagram** to see the tables and declared foreign keys in the current database.
- Select **Show in Diagram** on a table's structure page to see its direct relationships. Select a line in the diagram to see the related columns.
- Use **Refresh** to update the list after a schema change.
- Use **Disconnect** to close the selected session and its SSH tunnel.

Sessions stay open when you select a different connection or hide the explorer.

## Named parameters

A `-- params:` line directly above a statement declares values for that statement only. A
`-- global params:` line declares values for the whole document, so a value shared by several
statements is written once. A statement's own `-- params:` block wins over a global value with the
same name.

```sql
-- database: eval_product/evaluation
-- global params: chat_id = 'chat-new-38b86028'

SELECT * FROM runs WHERE g_cid = :chat_id;

SELECT * FROM turn_events WHERE conversation_id = :chat_id AND kind = 'chunk';
```

- Every statement gets a `▶ Run` link that counts the placeholders it actually binds.
- `-- global params:` may sit on any line; declaring the same name twice is an error, and a
  malformed line reports its line number.
- A `:name` with no value anywhere is reported before the statement is sent.

## SQL Notebook

Open a UTF-8 `.sql` file in VS Code. Select **Reopen Editor With… → SQL Notebook**.
Each SQL statement appears in its own cell. Select **Run Cell** to see its result below the statement.

Open your MySQL connection before you run a cell. To set the connection in the file, put
`-- database: <connection-id>/<database>` on the first line. Otherwise, select an open connection
when you run a cell. The same named parameters and read-only rules apply.

The notebook saves SQL code cells as plain text. Use SQL comments for notes. Query results stay
in the notebook editor, outside the `.sql` file.

## Query history

In VS Code, select **Query History** in **Database Explorer** to open a separate editor tab for the
selected connection. Successful queries from **SQL Editor** and **SQL Notebook** appear with their
execution time, duration, and row count. Select a query to preview it. Select **Open in SQL Editor**
to open the saved SQL for review or manual execution. Use **SQL Editor** in the sidebar to open the
connection's SQL document. **Show Query History** in the command palette also opens this page.

- In the standalone web viewer, **History** records successful `Custom query` statements and clicking
  an entry runs it again in that viewer.
- A statement executed twice in a row keeps one entry; different statements in between make new ones.
- The newest 100 entries are kept, each statement is capped at 8,000 characters (marked
  `truncated`), and the whole list is capped at 256KB. In VS Code these limits apply per connection.
- The list lives in the workspace state, so it survives a window reload, is not committed to the
  repository and is not visible from another workspace. Statements and any SQL parameter blocks are
  stored in plain text. Earlier entries without a connection ID are available under **Previous history**.
- Entries can be deleted one by one, or cleared with `Clear all` after a confirmation.

## Not supported

- Writing data or structure. Use a dedicated MySQL client.
- SQL completion and syntax diagnostics. The extension has no SQL analysis engine.
- Detecting changes made by other clients. Use the **Refresh** button in the toolbar instead.
- Multiple databases per connection, connection pools and TLS client certificates.

## Configure a connection

Add entries to `sqlite3-editor.mysqlConnections`:

```json
{
  "sqlite3-editor.mysqlConnections": [
    {
      "id": "local",
      "name": "Local MySQL",
      "host": "127.0.0.1",
      "port": 3306,
      "user": "viewer",
      "password": "secret",
      "database": "app"
    }
  ]
}
```

`id`, `host` and `database` are required. Entries without them are ignored.

> The password is stored in plain text in your settings, so Settings Sync can copy it and a
> committed `settings.json` can expose it. Use a database user with read-only grants.

### Reach the server through SSH

When the server only accepts connections from an SSH host, add `ssh` to the entry. The extension
runs `ssh -N -L 127.0.0.1:<local port>:<host>:<port> <ssh.host>` before it connects, and ends the
process with the session. Keys, agents, ports and jump hosts come from `~/.ssh/config`, so a
`Host` alias is enough:

```json
{
  "id": "eval",
  "name": "Evaluation",
  "host": "10.0.0.12",
  "port": 3306,
  "user": "viewer",
  "password": "secret",
  "database": "app",
  "ssh": { "host": "bastion" }
}
```

With `ssh` set, `host` and `port` are the database address **as seen from the SSH server**, the
same value you would write after `-L`. Set `ssh.port` only when `~/.ssh/config` does not already
fix the SSH port. The extension does not read a passphrase prompt: unlock the key in your agent and
accept the host key once with a normal `ssh` login before the first connection.

Run **MySQL Viewer: Connect to MySQL** from the command palette and pick a connection.
**Database Explorer** shows the selected connection. Use **MySQL Viewer: Disconnect** to close it.

## Development

See [DESIGN.md](DESIGN.md) for the rules for the user interface.

```sh
npm install                 # installs ui and node-http workspaces
cd vscode && npm install    # the extension is not a workspace member

MYSQL_URL=mysql://user:password@127.0.0.1:3306/database npm start
```

`npm start` runs the webview (Vite, port 5173) and the development server (`node-http`, port 8080).
The development server speaks the same `/query` protocol as the extension host.

To run the extension itself, press F5 in VS Code with `vscode/` as the workspace folder, or build a
package:

```sh
cd vscode && ./build.sh && npx vsce package
```

## Tests

```sh
cd vscode && npm test       # read-only allow list
npm run test:ui             # Playwright, needs MySQL
```

The Playwright suite needs a MySQL 8 server and a database it can create tables in:

```sh
MYSQL_URL=mysql://root:root@127.0.0.1:3306/viewer_test MYSQL_ALLOW_WRITES=1 npm run test:ui
```

`MYSQL_ALLOW_WRITES=1` exposes a test-only `/test/execute` endpoint so that the suite can seed
fixtures. The extension itself never uses it.
