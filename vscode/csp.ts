import vscode from "vscode"

/**
 * The Content-Security-Policy for a webview page.
 *
 * Every script, style and image of these pages is a file inside the extension, so nothing has to be
 * allowed from the network and no inline script may run: a value that reaches the DOM as markup can
 * then not execute anything. Inline *style attributes* stay allowed because the UI positions
 * popovers and column widths with them.
 */
export const withCsp = (html: string, webview: vscode.Webview): string => {
    const policy = [
        "default-src 'none'",
        `img-src ${webview.cspSource} data:`,
        `style-src ${webview.cspSource} 'unsafe-inline'`,
        `font-src ${webview.cspSource}`,
        `script-src ${webview.cspSource}`,
    ].join("; ")
    const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}">`
    // A page without a `<head>` still gets the policy: the parser moves a leading meta into `<head>`.
    return html.includes("<head>") ? html.replace("<head>", `<head>\n    ${meta}`) : meta + html
}
