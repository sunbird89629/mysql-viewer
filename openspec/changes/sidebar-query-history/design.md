# Design

## Context

Database Explorer tracks the active connection and its generation. The existing session panel uses one Webview for both Schema and History. History already has a preview mode for the SQL Editor.

## Goals / Non-Goals

Open Schema and Query History as independent editor tabs. Reuse the existing history store, SQL Editor and results panel. Keep the development viewer for browser regression tests.

## Decisions

- Route both sidebar actions through the current connection and generation. The connection command also selects its connection in Database Explorer.
- Keep one Schema panel and one History panel per session. Reveal an existing panel when the user opens it again. Update Schema when the user selects a different object in the same session.
- Keep history data in the current workspace and connection. Reuse the SQL preview and the explicit action to open an SQL document with its text.
- Render the Schema or History view directly in the extension. Keep the development viewer separate from the extension navigation.

## Risks / Trade-offs

- History updates can arrive while another tab has focus. Keep the History panel in sync with successful native query executions.
- A stale sidebar action can target a closed connection. Validate the selected connection and generation before opening an editor.
- Old workspace records lack a connection ID. Keep the existing Previous history preview for those records.
