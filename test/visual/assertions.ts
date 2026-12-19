import * as assert from "node:assert/strict";
import type { Page } from "playwright";
import { VIEWPORTS, type ViewportName } from "./webviewPage";

/** Shared geometry and legibility checks for the visual suites. */

export interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

export async function box(page: Page, selector: string): Promise<Box> {
  const result = await page.locator(selector).first().boundingBox();
  assert.ok(result, `${selector} is not rendered`);
  return result;
}

export function inside(viewport: ViewportName, b: Box, label: string): void {
  const v = VIEWPORTS[viewport];
  assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= v.width + 0.5 && b.y + b.height <= v.height + 0.5,
    `${label} (${JSON.stringify(b)}) escapes the ${viewport} viewport ${v.width}×${v.height}`);
}

/** Elements whose own content is clipped or overflowing horizontally. */
export async function horizontalOverflow(
  page: Page,
  scope = ".session-rail *, .bottom-bar *, .terminal-header *"
): Promise<readonly string[]> {
  return page.evaluate((selector) => {
    const out: string[] = [];
    if (document.documentElement.scrollWidth > window.innerWidth) {
      out.push(`document scrollWidth ${document.documentElement.scrollWidth} > ${window.innerWidth}`);
    }
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
      // checkVisibility also excludes content of closed <details> and content-visibility:hidden.
      if (!el.checkVisibility()) continue;
      const r = el.getBoundingClientRect();
      if (r.right > window.innerWidth + 0.5) {
        out.push(`${el.tagName.toLowerCase()}.${el.className} right=${Math.round(r.right)}`);
      }
    }
    return out;
  }, scope);
}

/**
 * WCAG contrast of each visible, enabled control's text against its effective
 * (alpha-composited) background.
 */
export async function lowContrastControls(
  page: Page,
  minimum: number,
  scope = ".session-rail button, .session-rail [role=tab], .bottom-bar button, .terminal-header button"
): Promise<readonly string[]> {
  return page.evaluate(({ min, selector }) => {
    type Rgba = [number, number, number, number];
    const parse = (value: string): Rgba => {
      const m = value.match(/rgba?\(([^)]+)\)/);
      if (!m || !m[1]) return [0, 0, 0, 0];
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
      return [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 1];
    };
    const over = (top: Rgba, bottom: Rgba): Rgba => {
      const a = top[3] + bottom[3] * (1 - top[3]);
      if (a === 0) return [0, 0, 0, 0];
      const c = (i: number) => (top[i]! * top[3] + bottom[i]! * bottom[3] * (1 - top[3])) / a;
      return [c(0), c(1), c(2), a];
    };
    const background = (el: Element | null): Rgba => {
      const layers: Rgba[] = [];
      for (let node = el; node; node = node.parentElement) {
        layers.push(parse(getComputedStyle(node).backgroundColor));
      }
      return layers.reverse().reduce<Rgba>((acc, layer) => over(layer, acc), [255, 255, 255, 1]);
    };
    const luminance = ([r, g, b]: Rgba) => {
      const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const out: string[] = [];
    const controls = document.querySelectorAll<HTMLElement>(selector);
    for (const el of Array.from(controls)) {
      if (!el.checkVisibility() || (el as HTMLButtonElement).disabled || !el.textContent?.trim()) continue;
      // Inactive tabs deliberately use VS Code's own tab.inactiveForeground, which is
      // ~3.4:1 in Light Modern for VS Code's editor tabs too; that is the theme's choice.
      if (el.getAttribute("role") === "tab" && el.getAttribute("aria-selected") !== "true") continue;
      const bg = background(el);
      const fg = over(parse(getComputedStyle(el).color), bg);
      const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a) as [number, number];
      const ratio = (hi + 0.05) / (lo + 0.05);
      if (ratio < min) out.push(`"${el.textContent.trim().slice(0, 30)}" ${ratio.toFixed(2)}:1`);
    }
    return out;
  }, { min: minimum, selector: scope });
}

/**
 * WCAG non-text contrast (1.4.11) of a graphic marker's colour against its
 * effective background. `property` is the computed style that paints the marker.
 */
export async function markerContrast(
  page: Page,
  selector: string,
  property: "backgroundColor" | "borderTopColor"
): Promise<readonly number[]> {
  return page.evaluate(({ selector, property }) => {
    type Rgba = [number, number, number, number];
    const parse = (value: string): Rgba => {
      const m = value.match(/rgba?\(([^)]+)\)/);
      if (!m || !m[1]) return [0, 0, 0, 0];
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
      return [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 1];
    };
    const over = (top: Rgba, bottom: Rgba): Rgba => {
      const a = top[3] + bottom[3] * (1 - top[3]);
      if (a === 0) return [0, 0, 0, 0];
      const c = (i: number) => (top[i]! * top[3] + bottom[i]! * bottom[3] * (1 - top[3])) / a;
      return [c(0), c(1), c(2), a];
    };
    const luminance = ([r, g, b]: Rgba) => {
      const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    return Array.from(document.querySelectorAll<HTMLElement>(selector))
      .filter((el) => el.checkVisibility())
      .map((el) => {
        const layers: Rgba[] = [];
        for (let node = el.parentElement; node; node = node.parentElement) {
          layers.push(parse(getComputedStyle(node).backgroundColor));
        }
        const bg = layers.reverse().reduce<Rgba>((acc, layer) => over(layer, acc), [255, 255, 255, 1]);
        const fg = over(parse(getComputedStyle(el)[property]), bg);
        const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a) as [number, number];
        return (hi + 0.05) / (lo + 0.05);
      });
  }, { selector, property });
}
