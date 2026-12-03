# Design Language

MySQL Viewer uses a **VS Code workbench with a compact data grid**. VS Code supplies the theme,
fonts, icons, and keyboard conventions. DataGrip is a reference for data density and value inspection.

Apply this guide to new or changed UI. Use the current Preact components and CSS.
Do not add a UI library. A visual change does not change SQL execution, limits, or the read-only policy.

## Visual Rules

- Use `0px` radius on extension controls, panels, menus, dialogs, and labels. Keep native VS Code controls unchanged.
- Use `1px` dividers and flat surfaces. Do not use dashboard cards, pill labels, gradients, or decorative shadows.
- Start with `8px` between controls and `12px` between sections. Use `24px` to `30px` rows at the default font size.
- Let the row height increase with the host font size. Keep grid values on one line.
- Use `--vscode-font-family` and `--vscode-font-size` for UI text. Use `--vscode-editor-font-family` for SQL, identifiers, and values.
- Use Codicons for toolbar actions. Give each icon-only control an accessible name.

## Theme and Interaction

Use the VS Code theme variable for each role. Use shared fallback values for browser previews without a host theme.
Do not set a white background on a Webview. Follow the host for light, dark, and high-contrast themes.

| Role | VS Code variable |
| --- | --- |
| Editor surface and text | `--vscode-editor-background`, `--vscode-editor-foreground` |
| Explorer surface and text | `--vscode-sideBar-background`, `--vscode-sideBar-foreground` |
| Menu and popover | `--vscode-editorWidget-background`, `--vscode-editorWidget-border` |
| Dividers and high-contrast borders | `--vscode-panel-border`, `--vscode-contrastBorder` |
| Hover and selection | `--vscode-list-hoverBackground`, `--vscode-list-activeSelectionBackground`, `--vscode-list-activeSelectionForeground` |
| Focus | `--vscode-focusBorder` |
| Primary action | `--vscode-button-background`, `--vscode-button-foreground`, `--vscode-button-hoverBackground` |
| Inputs | `--vscode-input-background`, `--vscode-input-foreground`, `--vscode-input-border` |
| Secondary text and errors | `--vscode-descriptionForeground`, `--vscode-errorForeground`, `--vscode-inputValidation-errorBackground` |

- Show a focus outline on controls that receive keyboard focus. Do not use hover as the only focus indicator.
- Show the selected cell with an outline. Show the sort direction with an arrow and `aria-sort` on the header.
- Use text for states such as `Read-only`, `Offline`, and `Truncated`. Do not use color alone to show a state.
- Keep these theme rules consistent across [Explorer](ui/explorer.css), [Viewer](ui/style.scss), and [Results](ui/results_style.scss).

## Screen Patterns

| Screen | Pattern |
| --- | --- |
| [Database Explorer](ui/explorer.tsx) | Put `SQL Editor` and `Query History` below the connection controls and above the table filter. Use the host list selection colors for tables and views. |
| [Standalone development viewer](ui/dev_viewer.tsx) | Put the read-only query controls above the result grid. Keep the header and row numbers visible during scroll. |
| [Schema](ui/schema_view.tsx) | Use full-width `Columns` and `Indexes` tables. Put the collapsible `CREATE TABLE` or `CREATE VIEW` section below them. Keep `Copy SQL` next to the disclosure. On an Explorer structure page, put the read-only `Data` grid above `Columns`, with `Previous`, `Next`, `Page n` and `Rows a–b`; keep its loading and failures inside the Data area. |
| [SQL and Results](ui/results.tsx) | Keep the host SQL editor. Show each result as a flat collapsible row. Put the SQL excerpt, row count, and duration on the title row. Show full SQL, actions, and the grid below it. |
| [Query history](ui/history_view.tsx) | Open history in its own editor tab. Use a compact list of SQL excerpts and metadata. Put the SQL preview beside the list, or below it in a narrow viewport. |

## Data Grid

- Right-align numbers. Do not round values or insert digit separators in data cells.
- Show the literal `NULL`. Do not use the same representation for `NULL` and an empty string.
- Mark a partial value with an ellipsis and a text label or note. Distinguish a short display preview from a value cut by a query limit.
- In the Explorer Data area, copy and open read the whole value. Show an error instead of copying or opening a preview when the full value cannot be read.
- Keep row caps and result limits visible. Do not change how users copy and inspect values.
- Put horizontal scroll inside each wide grid or code view. Do not let a wide table extend the entire Webview.
- In a narrow editor group, let toolbar actions wrap. Keep columns available through horizontal scroll.

## First Migration: Results

Start with [Results](ui/results.tsx) and [its stylesheet](ui/results_style.scss). Replace rounded result cards
with flat title rows and dividers. Remove the popover shadow. Use the host colors for the panel, controls, and selection.

Keep the current stack order, result limit, and automatic expansion of new results. Preserve copy,
column visibility, rerun, and keyboard behavior. Apply the same visual rules to other screens in separate changes.

## Review Checklist

- Verify light, dark, and both high-contrast themes. Verify the interface after a theme change.
- Check that the updated rectangles have `0px` radius. Check that menus use a border instead of a shadow.
- Use the keyboard to reach controls. Check the focus, selection, and sort indicators.
- Check text for empty, error, read-only, and truncated states with the applicable fixtures.
- Open a narrow editor group. Check that wide grids scroll and the full toolbar stays available.
- For Results, check title rows, expansion, copy, and the result limit. Do not require a live database for visual checks.

## References

- [VS Code UX Guidelines](https://code.visualstudio.com/api/ux-guidelines/overview)
- [VS Code Webview Theme Variables](https://code.visualstudio.com/api/extension-guides/webview#theming-webview-content)
- [DataGrip: View Data](https://www.jetbrains.com/zh-cn/help/datagrip/tables-view-data.html)
