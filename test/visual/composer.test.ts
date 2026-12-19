import * as assert from "node:assert/strict";
import { chromium, type Browser } from "playwright";
import type { HostMessage, WebviewMessage } from "../../src/panel/protocol";
import { box, horizontalOverflow, inside, lowContrastControls } from "./assertions";
import { CATALOG, composerSession, composerTarget, documentId, openComposer } from "./composerFixtures";
import { hydrate } from "./fixtures";
import { DARK, THEMES } from "./themes";
import { assertBundleBuilt, openWebview, type ViewportName, type WebviewHarness } from "./webviewPage";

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
