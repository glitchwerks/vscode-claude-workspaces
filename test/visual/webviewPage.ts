import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import type { Browser, Page } from "playwright";
import type { HostMessage, WebviewMessage } from "../../src/panel/protocol";
import type { ThemePreset } from "./themes";

const repo = path.resolve(__dirname, "../../..");
const bundleDir = path.join(repo, "dist", "panel", "webview");

/** Documented webview targets from docs/manual-verification/bottom-bar-layout.md. */
export const VIEWPORTS = {
  bottom: { width: 960, height: 420 },
  side: { width: 360, height: 640 },
  constrained: { width: 320, height: 320 }
} as const;
export type ViewportName = keyof typeof VIEWPORTS;

/** Where screenshots land; CI uploads this folder as an artifact. */
export const ARTIFACT_DIR = path.join(repo, "test-results", "visual");

export function assertBundleBuilt(): void {
  for (const file of ["index.js", "index.css"]) {
    if (!fs.existsSync(path.join(bundleDir, file))) {
      throw new Error(`Missing dist/panel/webview/${file}. Run "npm run build" first.`);
    }
  }
}

/**
 * Builds the same shell sessionPanelProvider.renderHtml serves, minus the CSP
 * nonce, with a theme applied the way VS Code applies it.
 */
function writeShell(theme: ThemePreset): { readonly url: string; readonly dir: string } {
  const style = Object.entries(theme.variables).map(([name, value]) => `${name}: ${value};`).join(" ");
  const css = pathToFileURL(path.join(bundleDir, "index.css")).href;
  const js = pathToFileURL(path.join(bundleDir, "index.js")).href;
  const html = `<!DOCTYPE html>
<html lang="en" style='${style}'>
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}">
<style>html, body { margin: 0; padding: 0; height: 100%; background: var(--vscode-panel-background); color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }</style>
<title>Claude Workspaces (visual harness)</title>
</head>
<body class="${theme.bodyClass}" data-vscode-theme-kind="${theme.bodyClass}">
<main id="app" aria-label="Claude sessions"></main>
<script src="${js}"></script>
</body>
</html>`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cw-visual-"));
  const file = path.join(dir, "index.html");
  fs.writeFileSync(file, html);
  return { url: pathToFileURL(file).href, dir };
}

export interface WebviewHarness {
  readonly page: Page;
  /** Delivers a host message exactly as VS Code's webview.postMessage would. */
  post(message: HostMessage): Promise<void>;
  /** Messages the webview sent to the (stubbed) extension host. */
  sent(): Promise<readonly WebviewMessage[]>;
  /** Saves a PNG to test-results/visual/<name>.png. */
  screenshot(name: string): Promise<string>;
  close(): Promise<void>;
}

export async function openWebview(
  browser: Browser,
  theme: ThemePreset,
  viewport: ViewportName
): Promise<WebviewHarness> {
  const context = await browser.newContext({ viewport: VIEWPORTS[viewport], deviceScaleFactor: 2 });
  // The webview must never reach the network; abort anything that tries (tests still see the request event).
  await context.route(/^https?:\/\//, (route) => route.abort());
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const posted: unknown[] = [];
    (window as unknown as { __posted: unknown[] }).__posted = posted;
    (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
      postMessage: (message: unknown) => posted.push(message),
      getState: () => undefined,
      setState: () => undefined
    });
  });
  const shell = writeShell(theme);
  await page.goto(shell.url);
  await page.waitForSelector(".session-rail");
  if (errors.length > 0) {
    throw new Error(`Webview raised: ${errors.join("; ")}`);
  }
  return {
    page,
    async post(message) {
      await page.evaluate((m) => window.postMessage(m, "*"), message as unknown as Record<string, unknown>);
      // Let the message event, layout and ResizeObserver callbacks settle.
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (errors.length > 0) {
        throw new Error(`Webview raised: ${errors.join("; ")}`);
      }
    },
    async sent() {
      return page.evaluate(() => (window as unknown as { __posted: WebviewMessage[] }).__posted.slice());
    },
    async screenshot(name) {
      fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
      const file = path.join(ARTIFACT_DIR, `${name}.png`);
      await page.screenshot({ path: file });
      return file;
    },
    async close() {
      await context.close();
      fs.rmSync(shell.dir, { recursive: true, force: true });
    }
  };
}

/** Switches theme in place the way VS Code does on a live theme change. */
export async function applyTheme(page: Page, theme: ThemePreset): Promise<void> {
  const style = Object.entries(theme.variables).map(([name, value]) => `${name}: ${value};`).join(" ");
  await page.evaluate(({ style, bodyClass }) => {
    document.documentElement.setAttribute("style", style);
    document.body.className = bodyClass;
    document.body.dataset.vscodeThemeKind = bodyClass;
  }, { style, bodyClass: theme.bodyClass });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}
