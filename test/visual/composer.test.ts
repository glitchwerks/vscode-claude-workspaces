import * as assert from "node:assert/strict";
import { chromium, type Browser } from "playwright";
import type { HostMessage, WebviewMessage } from "../../src/panel/protocol";
import { box, horizontalOverflow, inside, lowContrastControls } from "./assertions";
import { CATALOG, composerSession, composerTarget, documentId, openComposer } from "./composerFixtures";
import { hydrate } from "./fixtures";
import { DARK, HIGH_CONTRAST, LIGHT, THEMES } from "./themes";
import { applyTheme, assertBundleBuilt, openWebview, type ViewportName, type WebviewHarness } from "./webviewPage";

/**
 * Automates renderer-level steps of docs/manual-verification/prompt-composer.md
 * (tier B in docs/manual-verification/AUTOMATION.md). Physical keyboard routing,
 * IME, the real Claude queue and the physical clipboard stay manual.
 */

const COMPOSER_SCOPE = ".composer-pane *, .composer-divider";
const COMPOSER_CONTROLS = ".composer-pane button";

const ofType = <T extends WebviewMessage["type"]>(messages: readonly WebviewMessage[], type: T) =>
  messages.filter((m): m is Extract<WebviewMessage, { type: T }> => m.type === type);

describe("visual: prompt composer", function () {
  this.timeout(60_000);
  let browser: Browser;

  before(async () => {
    assertBundleBuilt();
    browser = await chromium.launch();
  });
  after(async () => browser?.close());

  async function withComposer(
    viewport: ViewportName,
    text: string,
    run: (h: WebviewHarness) => Promise<void>,
    theme = DARK
  ): Promise<void> {
    const h = await openWebview(browser, theme, viewport);
    try {
      const session = composerSession();
      await h.post(hydrate([session]));
      await openComposer(h, session, text);
      await run(h);
    } finally {
      await h.close();
    }
  }

  for (const theme of THEMES) {
    for (const viewport of ["bottom", "side", "constrained"] as const) {
      it(`${theme.name} / ${viewport}: toolbar, editor and Send fit`, async () => {
        await withComposer(viewport, "Refactor /review the @\"src/my file.ts\" module\nsecond line", async (h) => {
          await h.screenshot(`composer-${theme.name}-${viewport}`);
          assert.deepEqual(await horizontalOverflow(h.page, COMPOSER_SCOPE), []);
          inside(viewport, await box(h.page, "[data-composer=send]"), "Send");
          inside(viewport, await box(h.page, ".composer-pane .cm-content"), "editor");
          for (const control of ["commands", "file", "recent", "preview", "expand"]) {
            const locator = h.page.locator(`[data-composer=${control}]`);
            if (await locator.isVisible()) inside(viewport, await box(h.page, `[data-composer=${control}]`), control);
          }
        }, theme);
      });
    }

    it(`${theme.name}: composer controls meet 4.5:1 text contrast`, async () => {
      await withComposer("bottom", "Synthetic draft", async (h) => {
        assert.deepEqual(await lowContrastControls(h.page, 4.5, COMPOSER_CONTROLS), []);
      }, theme);
    });
  }

  describe("divider", () => {
    it("steps 5% with arrow keys, clamps with Home / End and saves each change", async () => {
      await withComposer("bottom", "", async (h) => {
        const divider = h.page.locator(".composer-divider");
        const value = async () => Number(await divider.getAttribute("aria-valuenow"));
        assert.equal(await value(), 50);
        await divider.focus();
        await h.page.keyboard.press("ArrowUp");
        assert.equal(await value(), 55);
        await h.page.keyboard.press("ArrowDown");
        await h.page.keyboard.press("ArrowDown");
        assert.equal(await value(), 45);
        await h.page.keyboard.press("Home");
        assert.equal(await value(), 15);
        await h.page.keyboard.press("ArrowDown");
        assert.equal(await value(), 15, "ArrowDown below the minimum must clamp");
        await h.page.keyboard.press("End");
        assert.equal(await value(), 75);
        await h.page.keyboard.press("ArrowUp");
        assert.equal(await value(), 75, "ArrowUp above the maximum must clamp");
        const ratios = ofType(await h.sent(), "composerLayoutChanged").map((m) => m.splitRatio);
        assert.ok(ratios.length > 0, "keyboard resizing should request a layout save");
        assert.ok(ratios.every((r) => r >= 0.15 && r <= 0.75), `saved ratios out of range: ${ratios.join(", ")}`);
      });
    });

    it("follows the pointer without lag or backward jumps, clamps at 75%, and saves once on release", async () => {
      await withComposer("bottom", "", async (h) => {
        const frames = () => h.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const centre = async () => { const b = await box(h.page, ".composer-divider"); return b.y + b.height / 2; };
        const before = ofType(await h.sent(), "composerLayoutChanged").length;
        const start = await box(h.page, ".composer-divider");
        const x = start.x + start.width / 2;
        let y = start.y + start.height / 2;
        await h.page.mouse.move(x, y);
        await h.page.mouse.down();
        let previous = await centre();
        // Within range (50% -> ~70%) the divider must sit under the pointer every frame.
        for (let step = 0; step < 8; step++) {
          y -= 8;
          await h.page.mouse.move(x, y);
          await frames();
          const now = await centre();
          assert.ok(Math.abs(now - y) <= 2, `divider ${now.toFixed(1)} lags pointer ${y} at step ${step}`);
          assert.ok(now <= previous + 0.5, `divider jumped backwards: ${previous} -> ${now}`);
          previous = now;
        }
        // Past the maximum it must stop at 75% and stay there, not snap back.
        for (let step = 0; step < 6; step++) {
          y -= 16;
          await h.page.mouse.move(x, y);
          await frames();
          const now = await centre();
          assert.ok(now <= previous + 0.5, `divider moved back while over-dragging: ${previous} -> ${now}`);
          previous = now;
        }
        assert.equal(await h.page.locator(".composer-divider").getAttribute("aria-valuenow"), "75");
        await h.page.mouse.up();
        await frames();
        const saves = ofType(await h.sent(), "composerLayoutChanged").slice(before);
        assert.equal(saves.length, 1, `expected one save on release, got ${saves.length}`);
        assert.equal(saves[0]!.splitRatio, 0.75);
        await h.screenshot("composer-dragged-dark-bottom");
      });
    });
  });

  describe("divider races", () => {
    const frames = (h: WebviewHarness) =>
      h.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const valueNow = async (h: WebviewHarness) => Number(await h.page.locator(".composer-divider").getAttribute("aria-valuenow"));
    /** Dispatches a pointer sequence synchronously, i.e. all inside one frame. */
    const burst = (h: WebviewHarness, steps: readonly { type: string; dy: number }[]) =>
      h.page.evaluate((steps) => {
        const divider = document.querySelector<HTMLElement>(".composer-divider")!;
        const b = divider.getBoundingClientRect();
        const x = b.x + b.width / 2, y = b.y + b.height / 2;
        for (const step of steps) {
          divider.dispatchEvent(new PointerEvent(step.type, {
            bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true,
            button: step.type === "pointermove" ? -1 : 0, buttons: step.type === "pointerup" || step.type === "pointercancel" ? 0 : 1,
            clientX: x, clientY: y + step.dy
          }));
        }
      }, steps);
    const pxPerPercent = async (h: WebviewHarness) =>
      h.page.evaluate(() => (document.querySelector(".composer-divider")!.parentElement!.getBoundingClientRect().height) / 100);

    it("release before the next frame still applies the last move and saves exactly that split", async () => {
      await withComposer("bottom", "", async (h) => {
        const unit = await pxPerPercent(h);
        const before = ofType(await h.sent(), "composerLayoutChanged").length;
        await burst(h, [
          { type: "pointerdown", dy: 0 },
          { type: "pointermove", dy: -5 * unit },
          { type: "pointermove", dy: -12 * unit },
          { type: "pointerup", dy: -12 * unit }
        ]);
        await frames(h);
        const saves = ofType(await h.sent(), "composerLayoutChanged").slice(before);
        assert.equal(saves.length, 1, `expected one save, got ${saves.length}`);
        assert.ok(Math.abs(saves[0]!.splitRatio - 0.62) < 0.02, `saved ${saves[0]!.splitRatio}, expected ~0.62`);
        assert.ok(Math.abs(await valueNow(h) - 62) <= 2, `divider shows ${await valueNow(h)}, expected ~62`);
      });
    });

    it("pointercancel ends the drag with one save; later moves do nothing", async () => {
      await withComposer("bottom", "", async (h) => {
        const unit = await pxPerPercent(h);
        const before = ofType(await h.sent(), "composerLayoutChanged").length;
        await burst(h, [{ type: "pointerdown", dy: 0 }, { type: "pointermove", dy: -10 * unit }]);
        await frames(h);
        await burst(h, [{ type: "pointercancel", dy: -10 * unit }]);
        const settled = await valueNow(h);
        await burst(h, [{ type: "pointermove", dy: -20 * unit }]);
        await frames(h);
        assert.equal(await valueNow(h), settled, "divider moved after pointercancel");
        assert.equal(ofType(await h.sent(), "composerLayoutChanged").slice(before).length, 1);
      });
    });

    it("a stale save result during a new drag never snaps the divider back", async () => {
      await withComposer("bottom", "", async (h) => {
        const unit = await pxPerPercent(h);
        const doc = await documentId(h);
        const before = ofType(await h.sent(), "composerLayoutChanged").length;
        await burst(h, [{ type: "pointerdown", dy: 0 }, { type: "pointermove", dy: -10 * unit }, { type: "pointerup", dy: -10 * unit }]);
        await frames(h);
        const first = ofType(await h.sent(), "composerLayoutChanged")[before]!;

        // Second drag starts while the first save is still pending; then the first result arrives.
        await burst(h, [{ type: "pointerdown", dy: 0 }, { type: "pointermove", dy: 8 * unit }]);
        await frames(h);
        const midDrag = await valueNow(h);
        await h.post({ type: "composerLayoutStatus", documentId: doc, requestId: first.requestId,
          layout: { splitRatio: first.splitRatio }, status: "saved" } as HostMessage);
        assert.equal(await valueNow(h), midDrag, "stale save result moved the divider mid-drag");

        await burst(h, [{ type: "pointerup", dy: 8 * unit }]);
        await frames(h);
        const saves = ofType(await h.sent(), "composerLayoutChanged").slice(before);
        assert.equal(saves.length, 2);
        const second = saves[1]!;
        // A late duplicate of the first result is ignored; the second result confirms the final split.
        await h.post({ type: "composerLayoutStatus", documentId: doc, requestId: first.requestId,
          layout: { splitRatio: first.splitRatio }, status: "saved" } as HostMessage);
        await h.post({ type: "composerLayoutStatus", documentId: doc, requestId: second.requestId,
          layout: { splitRatio: second.splitRatio }, status: "saved" } as HostMessage);
        assert.equal(await valueNow(h), Math.round(second.splitRatio * 100), "final split is not the last drag");
        assert.notEqual(Math.round(second.splitRatio * 100), Math.round(first.splitRatio * 100));
      });
    });
  });

  describe("editor keys", () => {
    it("Tab / Shift+Tab indent and outdent when no suggestion is open", async () => {
      await withComposer("bottom", "item", async (h) => {
        await h.page.click(".composer-pane .cm-content");
        await h.page.keyboard.press("Control+Home");
        await h.page.keyboard.press("Tab");
        const indented = await h.page.locator(".composer-pane .cm-content").textContent() ?? "";
        assert.match(indented, /^\s+item$/, `Tab did not indent: ${JSON.stringify(indented)}`);
        assert.ok(await h.page.evaluate(() => document.activeElement?.closest(".cm-editor") !== null), "Tab left the editor");
        await h.page.keyboard.press("Shift+Tab");
        assert.equal(await h.page.locator(".composer-pane .cm-content").textContent(), "item", "Shift+Tab did not outdent");
      });
    });

    it("Escape then Tab moves focus out of the editor without inserting a tab", async () => {
      await withComposer("bottom", "item", async (h) => {
        await h.page.click(".composer-pane .cm-content");
        await h.page.keyboard.press("Escape");
        await h.page.keyboard.press("Tab");
        assert.ok(await h.page.evaluate(() => document.activeElement?.closest(".cm-editor") === null), "focus stayed in the editor");
        assert.equal(await h.page.locator(".composer-pane .cm-content").textContent(), "item");
        assert.ok(await h.page.locator(".composer-pane").isVisible(), "Escape inside the draft must not close the pane");
      });
    });

    // Ctrl+Z / Ctrl+Shift+Z / Ctrl+F / Ctrl+H reach the editor as host composerActions from
    // VS Code keybindings (the editor keymap drops modifier chords), so drive them that way.
    const action = async (h: WebviewHarness, name: "undo" | "redo" | "find" | "replace") =>
      h.post({ type: "composerAction", documentId: await documentId(h), action: name,
        target: composerTarget(composerSession()) } as HostMessage);

    it("undo and redo step over an accepted suggestion", async () => {
      await withComposer("bottom", "", async (h) => {
        await h.page.click(".composer-pane .cm-content");
        await h.page.keyboard.type("/rev");
        await h.page.locator(".cm-tooltip-autocomplete").waitFor();
        await h.page.keyboard.press("Tab");
        const content = h.page.locator(".composer-pane .cm-content");
        const accepted = await content.textContent() ?? "";
        assert.match(accepted, /^\/review\b/);
        await action(h, "undo");
        assert.equal(await content.textContent(), "/rev", "undo did not restore the typed prefix");
        await action(h, "redo");
        assert.equal(await content.textContent(), accepted, "redo did not reapply the suggestion");
        assert.equal(ofType(await h.sent(), "composerSubmit").length, 0);
      });
    });

    it("Find and Replace open inside the composer, fit, and closing returns to the draft", async () => {
      await withComposer("constrained", "alpha beta alpha", async (h) => {
        await action(h, "find");
        const panel = h.page.locator(".composer-pane .cm-search");
        await panel.waitFor();
        assert.ok(await h.page.evaluate(() => document.activeElement?.closest(".cm-search") !== null), "find field not focused");
        await action(h, "replace");
        inside("constrained", await box(h.page, ".composer-pane .cm-search"), "find / replace panel");
        assert.deepEqual(await horizontalOverflow(h.page, ".composer-pane .cm-search *"), []);
        await h.screenshot("composer-find-replace-dark-constrained");
        await h.page.keyboard.press("Escape");
        assert.ok(await panel.isHidden(), "Escape did not dismiss find");
        assert.ok(await h.page.evaluate(() => document.activeElement?.closest(".cm-content") !== null), "focus did not return to the draft");
        assert.ok(await h.page.locator(".composer-pane").isVisible(), "Escape in find also closed the prompt pane");
        assert.equal(await h.page.locator(".composer-pane .cm-content").textContent(), "alpha beta alpha");
      });
    });
  });

  describe("send semantics", () => {
    it("Enter inserts a newline and never submits", async () => {
      await withComposer("bottom", "first line", async (h) => {
        await h.page.click(".composer-pane .cm-content");
        await h.page.keyboard.press("Control+End");
        await h.page.keyboard.press("Enter");
        await h.page.keyboard.type("second line");
        await h.page.waitForTimeout(300);
        const sent = await h.sent();
        assert.equal(ofType(sent, "composerSubmit").length, 0);
        const last = ofType(sent, "composerDraftChanged").pop();
        assert.equal(last?.draft.text, "first line\nsecond line");
      });
    });

    it("sends once per explicit send and never resends an unconfirmed prompt", async () => {
      await withComposer("bottom", "Synthetic prompt", async (h) => {
        const session = composerSession();
        const target = composerTarget(session);
        const doc = await documentId(h);
        const submit: HostMessage = { type: "composerAction", documentId: doc, action: "submit", target } as HostMessage;
        await h.post(submit);
        await h.post(submit);
        const submits = ofType(await h.sent(), "composerSubmit");
        assert.equal(submits.length, 1, "a held or repeated send must not submit twice while one is pending");
        assert.equal(await h.page.locator("[data-composer=send]").isDisabled(), true, "Send should be disabled while pending");

        await h.post({
          type: "composerSubmitResult", target,
          result: { status: "unconfirmed", submissionId: submits[0]!.request.submissionId }
        } as HostMessage);
        await h.page.waitForTimeout(300);
        assert.equal(ofType(await h.sent(), "composerSubmit").length, 1, "an unconfirmed result must not trigger a resend");
        assert.match(await h.page.locator(".composer-delivery-status").textContent() ?? "", /not confirmed/i);
        assert.equal(await h.page.locator(".composer-pane .cm-content").textContent(), "Synthetic prompt",
          "the draft must be retained after an unconfirmed send");
        await h.screenshot("composer-unconfirmed-dark-bottom");
      });
    });
  });

  describe("/command suggestions", () => {
    for (const theme of THEMES) {
      it(`${theme.name}: list is legible, fits, and Tab accepts without submitting`, async () => {
        await withComposer("side", "", async (h) => {
          await h.page.click(".composer-pane .cm-content");
          await h.page.keyboard.type("/rev");
          const tooltip = h.page.locator(".cm-tooltip-autocomplete");
          await tooltip.waitFor();
          await h.screenshot(`composer-suggest-${theme.name}-side`);
          inside("side", await box(h.page, ".cm-tooltip-autocomplete"), "suggestion list");
          assert.deepEqual(await lowContrastControls(h.page, 4.5, ".cm-tooltip-autocomplete li"), []);
          await h.page.keyboard.press("Tab");
          await h.page.waitForTimeout(200);
          assert.match(await h.page.locator(".composer-pane .cm-content").textContent() ?? "", /^\/review\b/);
          assert.equal(await h.page.evaluate(() => document.activeElement?.closest(".cm-editor") !== null), true,
            "Tab acceptance must keep editor focus");
          assert.equal(ofType(await h.sent(), "composerSubmit").length, 0, "selecting a suggestion must not submit");
        }, theme);
      });
    }
  });

  it("suggestions stay legible and usable across a live theme change", async () => {
    await withComposer("side", "", async (h) => {
      await h.page.click(".composer-pane .cm-content");
      await h.page.keyboard.type("/rev");
      const list = h.page.locator(".cm-tooltip-autocomplete");
      await list.waitFor();
      for (const theme of [LIGHT, HIGH_CONTRAST, DARK]) {
        await applyTheme(h.page, theme);
        assert.ok(await list.isVisible(), `suggestions closed on switch to ${theme.name}`);
        assert.deepEqual(await lowContrastControls(h.page, 4.5, ".cm-tooltip-autocomplete li"), [], `${theme.name} contrast`);
        inside("side", await box(h.page, ".cm-tooltip-autocomplete"), `suggestion list in ${theme.name}`);
        await h.screenshot(`composer-suggest-live-${theme.name}`);
      }
      await h.page.keyboard.press("Tab");
      assert.match(await h.page.locator(".composer-pane .cm-content").textContent() ?? "", /^\/review\b/);
    });
  });

  describe("picker detail tooltip", () => {
    for (const viewport of ["side", "constrained"] as const) {
      for (const theme of THEMES) {
        it(`${theme.name} / ${viewport}: hover and keyboard focus show a readable detail that fits`, async () => {
          await withComposer(viewport, "", async (h) => {
            await h.page.click("[data-composer=commands]");
            const picker = h.page.locator(".composer-picker:not([hidden])").first();
            await picker.waitFor();
            const longest = [...CATALOG].sort((a, b) => b.invocation.length - a.invocation.length)[0]!.invocation;
            const row = picker.locator(`[data-invocation="${longest}"]`);
            const detail = picker.locator("li", { has: h.page.locator(`[data-invocation="${longest}"]`) })
              .locator(".composer-command-detail");

            await row.hover();
            await detail.waitFor();
            const width = await h.page.evaluate(() => Math.min(420, innerWidth - 16));
            const b = await detail.boundingBox();
            assert.ok(b !== null);
            inside(viewport, b, "command detail");
            assert.ok(b.width <= width + 1, `detail is ${b.width}px, max ${width}`);
            assert.equal(await row.getAttribute("aria-describedby"), await detail.getAttribute("id"));
            assert.match(await detail.textContent() ?? "", new RegExp(longest.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
            assert.deepEqual(await lowContrastControls(h.page, 4.5, ".composer-command-detail"), []);
            await h.screenshot(`composer-detail-${theme.name}-${viewport}`);

            // Keyboard: focus alone (no hover) shows the detail for that row.
            await h.page.mouse.move(0, 0);
            const first = picker.locator("[data-invocation]").first();
            await first.focus();
            const firstId = await first.getAttribute("data-invocation");
            const firstDetail = picker.locator("li", { has: h.page.locator(`[data-invocation="${firstId}"]`) })
              .locator(".composer-command-detail");
            assert.ok(await firstDetail.isVisible(), "detail not shown on keyboard focus");
            const fb = await firstDetail.boundingBox();
            assert.ok(fb !== null);
            inside(viewport, fb, "command detail (focus)");
          }, theme);
        });
      }
    }
  });

  describe("Skills / commands picker", () => {
    for (const viewport of ["side", "constrained"] as const) {
      it(`${viewport}: long names stay inside the panel and every entry is reachable`, async () => {
        await withComposer(viewport, "", async (h) => {
          await h.page.click("[data-composer=commands]");
          const picker = h.page.locator(".composer-picker:not([hidden])").first();
          await picker.waitFor();
          await h.screenshot(`composer-picker-dark-${viewport}`);
          inside(viewport, await box(h.page, ".composer-picker:not([hidden])"), "picker");
          assert.deepEqual(await horizontalOverflow(h.page, ".composer-picker:not([hidden]) *"), []);
          const rows = picker.locator("[data-invocation]");
          const invocations = await rows.evaluateAll((els) => els.map((el) => el.getAttribute("data-invocation")));
          for (const command of CATALOG) {
            assert.ok(invocations.includes(command.invocation), `picker is missing ${command.invocation}`);
          }
          await picker.locator("input[type=search]").fill("exceptionally");
          assert.equal(await picker.locator("[data-invocation]:visible").count(), 1, "full-text search should isolate the long entry");
        });
      });
    }
  });

  for (const viewport of ["side", "constrained"] as const) {
    it(`${viewport}: expanded More tools fit the panel`, async () => {
      await withComposer(viewport, "Synthetic draft", async (h) => {
        await h.page.click(".composer-more > summary");
        await h.page.locator(".composer-more-tools").waitFor();
        await h.screenshot(`composer-more-dark-${viewport}`);
        assert.deepEqual(await horizontalOverflow(h.page, COMPOSER_SCOPE), []);
        for (const control of ["shortcuts", "find", "hide"]) {
          const locator = h.page.locator(`.composer-more-tools [data-composer=${control}]`);
          if (await locator.count() > 0 && await locator.isVisible()) {
            inside(viewport, await box(h.page, `.composer-more-tools [data-composer=${control}]`), control);
          }
        }
      });
    });
  }

  it("Preview renders Markdown inertly: no script, no remote fetch, no live HTML", async () => {
    const hostile = [
      "# Heading",
      "<script>window.__pwned = true</script>",
      "<img src=\"https://example.invalid/tracker.png\" onerror=\"window.__pwned = true\">",
      "![remote](https://example.invalid/image.png)",
      "[link](https://example.invalid/page)"
    ].join("\n\n");
    await withComposer("bottom", hostile, async (h) => {
      const remote: string[] = [];
      h.page.on("request", (request) => {
        if (/^https?:/.test(request.url())) remote.push(request.url());
      });
      await h.page.click("[data-composer=preview]");
      const preview = h.page.locator(".composer-preview");
      await preview.waitFor();
      await h.page.waitForTimeout(300);
      await h.screenshot("composer-preview-dark-bottom");
      assert.equal(await h.page.evaluate(() => (window as unknown as { __pwned?: boolean }).__pwned), undefined,
        "preview executed embedded script");
      assert.equal(await preview.locator("script, img, iframe, object, embed").count(), 0, "preview created live HTML");
      assert.deepEqual(remote, [], "preview fetched remote content");
      assert.equal(await preview.locator("h1").count(), 1, "Markdown heading should render");
      const draftNow = await h.page.evaluate(() => document.querySelector(".composer-pane .cm-content")?.textContent ?? "");
      assert.ok(draftNow.includes("<script>"), "preview must not alter the draft");
    });
  });
});
