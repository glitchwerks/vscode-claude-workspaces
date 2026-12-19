import * as assert from "node:assert/strict";
import { chromium, type Browser } from "playwright";
import { box, inside, markerContrast } from "./assertions";
import { hydrate, liveSession, resumeRecords, twoRootSessions } from "./fixtures";
import { THEMES } from "./themes";
import { assertBundleBuilt, openWebview, type WebviewHarness } from "./webviewPage";

/**
 * Keyboard and context-menu rows of docs/manual-verification/bottom-bar-layout.md
 * (tier B in AUTOMATION.md): tab context menu, focus restore, resume-row ×, and
 * tab marker legibility.
 */

const TAB = (id: string) => `.session-tabs .session-tab[data-session-id="${id}"]`;
const MENU = "[data-session-context-menu]";
const RENAME = "[data-context-action=renameSession]";
const CLOSE = "[data-context-action=closeSession]";

async function focusedMatches(h: WebviewHarness, selector: string): Promise<boolean> {
  return h.page.evaluate((s) => document.activeElement?.matches(s) ?? false, selector);
}

describe("visual: session controls", function () {
  this.timeout(60_000);
  let browser: Browser;

  before(async () => {
    assertBundleBuilt();
    browser = await chromium.launch();
  });
  after(async () => browser?.close());

  describe("tab context menu", () => {
    for (const theme of THEMES) {
      it(`${theme.name}: right-click Rename posts requestRenameSession and returns focus to the tab`, async () => {
        const h = await openWebview(browser, theme, "bottom");
        try {
          await h.post(hydrate(twoRootSessions()));
          await h.page.click(TAB("session-1"), { button: "right" });
          await h.page.waitForSelector(`${MENU}:not([hidden])`);
          inside("bottom", await box(h.page, MENU), "context menu");
          assert.ok(await focusedMatches(h, RENAME), "Rename is not focused when the menu opens");
          assert.equal(await h.page.getAttribute(TAB("session-1"), "aria-expanded"), "true");
          await h.screenshot(`context-menu-${theme.name}`);

          await h.page.click(RENAME);
          assert.ok(await h.page.locator(MENU).isHidden(), "menu stayed open after Rename");
          assert.ok(await focusedMatches(h, TAB("session-1")), "focus did not return to the tab");
          const posted = (await h.sent()).filter((m) => m.type === "requestRenameSession" || m.type === "closeSession");
          assert.deepEqual(posted, [{ type: "requestRenameSession", sessionId: "session-1" }]);

          // The host's rename comes back as sessionUpdated; the tab relabels in place.
          await h.post({ type: "sessionUpdated", session: liveSession(1, { displayName: "Renamed review" }) });
          assert.match(await h.page.locator(TAB("session-1")).innerText(), /Renamed review/);
        } finally {
          await h.close();
        }
      });
    }

    it("Shift+F10 / ContextMenu open it; arrows, Home and End move; Escape restores focus without posting", async () => {
      const h = await openWebview(browser, THEMES[0]!, "bottom");
      try {
        await h.post(hydrate(twoRootSessions()));
        await h.page.focus(TAB("session-0"));
        await h.page.keyboard.press("Shift+F10");
        await h.page.waitForSelector(`${MENU}:not([hidden])`);
        assert.ok(await focusedMatches(h, RENAME));
        await h.page.keyboard.press("ArrowDown");
        assert.ok(await focusedMatches(h, CLOSE), "ArrowDown did not reach Close");
        await h.page.keyboard.press("ArrowDown");
        assert.ok(await focusedMatches(h, RENAME), "ArrowDown did not wrap to Rename");
        await h.page.keyboard.press("ArrowUp");
        assert.ok(await focusedMatches(h, CLOSE), "ArrowUp did not wrap to Close");
        await h.page.keyboard.press("Home");
        assert.ok(await focusedMatches(h, RENAME), "Home did not reach Rename");
        await h.page.keyboard.press("End");
        assert.ok(await focusedMatches(h, CLOSE), "End did not reach Close");
        assert.equal(await h.page.getAttribute(CLOSE, "tabindex"), "0", "roving tabindex not on the focused item");
        assert.equal(await h.page.getAttribute(RENAME, "tabindex"), "-1");

        await h.page.keyboard.press("Escape");
        assert.ok(await h.page.locator(MENU).isHidden(), "Escape did not close the menu");
        assert.ok(await focusedMatches(h, TAB("session-0")), "Escape did not return focus to the tab");
        assert.equal(await h.page.getAttribute(TAB("session-0"), "aria-expanded"), "false");

        await h.page.keyboard.press("ContextMenu");
        await h.page.waitForSelector(`${MENU}:not([hidden])`);
        await h.page.keyboard.press("End");
        await h.page.keyboard.press("Enter");
        const posted = (await h.sent()).filter((m) => m.type === "requestRenameSession" || m.type === "closeSession");
        assert.deepEqual(posted, [{ type: "closeSession", sessionId: "session-0" }]);
        assert.ok(await focusedMatches(h, TAB("session-0")), "focus did not return to the tab after Close");
      } finally {
        await h.close();
      }
    });

    it("Close is disabled and skipped for a closing session", async () => {
      const h = await openWebview(browser, THEMES[0]!, "bottom");
      try {
        await h.post(hydrate([liveSession(0), liveSession(1, { state: "closing" })]));
        await h.page.focus(TAB("session-1"));
        await h.page.keyboard.press("Shift+F10");
        await h.page.waitForSelector(`${MENU}:not([hidden])`);
        assert.equal(await h.page.locator(CLOSE).isDisabled(), true);
        await h.page.keyboard.press("ArrowDown");
        assert.ok(await focusedMatches(h, RENAME), "ArrowDown landed on a disabled Close");
        await h.page.click(CLOSE, { force: true });
        assert.ok(!(await h.sent()).some((m) => m.type === "closeSession"), "disabled Close posted closeSession");
      } finally {
        await h.close();
      }
    });

    it("opened at the right edge of the constrained size, it stays in view", async () => {
      const h = await openWebview(browser, THEMES[0]!, "constrained");
      try {
        await h.post(hydrate([liveSession(0)]));
        await h.page.dispatchEvent(TAB("session-0"), "contextmenu", { clientX: 318, clientY: 318 });
        await h.page.waitForSelector(`${MENU}:not([hidden])`);
        inside("constrained", await box(h.page, MENU), "context menu");
        await h.screenshot("context-menu-constrained-edge");
      } finally {
        await h.close();
      }
    });
  });

  describe("keyboard tab navigation", () => {
    it("Tab moves across session tabs; Enter selects one and hands focus to its terminal", async () => {
      const h = await openWebview(browser, THEMES[0]!, "bottom");
      try {
        await h.post(hydrate(twoRootSessions()));
        await h.page.focus(TAB("session-0"));
        await h.page.keyboard.press("Tab");
        assert.ok(await focusedMatches(h, TAB("session-1")), "Tab did not move to the next session tab");
        await h.page.keyboard.press("Enter");
        assert.ok((await h.sent()).some((m) => m.type === "selectSession" && m.sessionId === "session-1"));
        assert.equal(await h.page.getAttribute(TAB("session-1"), "aria-selected"), "true");
        assert.ok(await focusedMatches(h, ".terminal-stage .xterm-helper-textarea"), "terminal did not take focus");
        await h.page.focus(TAB("session-1"));
        await h.page.keyboard.press("Shift+Tab");
        assert.ok(await focusedMatches(h, TAB("session-0")), "Shift+Tab did not move back");
      } finally {
        await h.close();
      }
    });

    it("a focused tab hidden by a resize hands focus to Sessions, never to the body", async () => {
      const sessions = Array.from({ length: 6 }, (_, i) => liveSession(i));
      const h = await openWebview(browser, THEMES[0]!, "bottom");
      try {
        await h.post(hydrate(sessions));
        await h.page.focus(TAB("session-5"));
        await h.page.setViewportSize({ width: 320, height: 320 });
        await h.page.waitForFunction(() => document.querySelector("[data-session-popup=sessions]:not([hidden])"));
        await h.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const focused = await h.page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          return el === null || el === document.body ? "body" :
            el.checkVisibility() ? el.dataset.sessionPopup ?? el.dataset.sessionId ?? el.tagName : "hidden element";
        });
        assert.ok(focused === "sessions" || focused === "session-5", `focus went to ${focused}`);

        // Growing back keeps focus on a visible control.
        await h.page.setViewportSize({ width: 960, height: 420 });
        await h.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        assert.ok(await h.page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          return el !== null && el !== document.body && el.checkVisibility();
        }), "focus lost after growing the panel again");
      } finally {
        await h.close();
      }
    });
  });

  describe("Resume Session ×", () => {
    let h: WebviewHarness;
    beforeEach(async () => {
      h = await openWebview(browser, THEMES[0]!, "side");
      await h.post(hydrate(twoRootSessions(), resumeRecords(250)));
      await h.page.click("[data-session-popup=actions]");
      await h.page.click("[data-session-popup=resume]");
      await h.page.waitForSelector("#resume-sessions:not([hidden])");
      await h.page.fill("[data-resume-search]", "root-3");
    });
    afterEach(async () => h.close());

    const visibleForget = () => h.page.locator("#resume-sessions [data-forget-session-id]:visible");

    it("on a filtered row posts forgetSession for that row and moves focus to the next result", async () => {
      const ids = await visibleForget().evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.forgetSessionId!));
      assert.ok(ids.length > 3);
      await visibleForget().nth(1).focus();
      await h.page.keyboard.press("Enter");
      const forgets = (await h.sent()).filter((m) => m.type === "forgetSession");
      assert.deepEqual(forgets, [{ type: "forgetSession", claudeSessionId: ids[1] }]);

      // The host removes it; focus lands on the × of what was the next result.
      const remaining = resumeRecords(250).filter((r) => r.claudeSessionId !== ids[1]);
      await h.post({ type: "resumableSessionsChanged", sessions: remaining });
      assert.equal(await h.page.inputValue("[data-resume-search]"), "root-3", "search query was lost");
      assert.equal(await h.page.evaluate(() => (document.activeElement as HTMLElement).dataset.forgetSessionId), ids[2]);
      await h.screenshot("resume-forget-filtered");
    });

    it("a panel resize (docking change) while searching keeps the query, results and focus", async () => {
      await h.page.focus("[data-resume-search]");
      const before = await visibleForget().count();
      for (const size of [{ width: 960, height: 420 }, { width: 320, height: 320 }, { width: 360, height: 640 }]) {
        await h.page.setViewportSize(size);
        await h.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        assert.equal(await h.page.inputValue("[data-resume-search]"), "root-3", `query lost at ${size.width}x${size.height}`);
        assert.ok(await focusedMatches(h, "[data-resume-search]"), `focus lost at ${size.width}x${size.height}`);
        assert.ok(await h.page.locator("#resume-sessions").isVisible(), "Resume popup closed on resize");
      }
      assert.equal(await visibleForget().count(), before);
    });

    it("forgetting the only match returns focus to the search field", async () => {
      await h.page.fill("[data-resume-search]", "duplicate-4");
      assert.equal(await visibleForget().count(), 1);
      const id = await visibleForget().first().getAttribute("data-forget-session-id");
      await visibleForget().first().click();
      await h.post({ type: "resumableSessionsChanged", sessions: resumeRecords(250).filter((r) => r.claudeSessionId !== id) });
      assert.ok(await focusedMatches(h, "[data-resume-search]"), "focus did not return to the search field");
    });
  });

  for (const theme of THEMES) {
    it(`${theme.name}: working and unread tab markers meet 3:1 non-text contrast`, async () => {
      const h = await openWebview(browser, theme, "bottom");
      try {
        await h.post(hydrate([
          liveSession(0, { activity: "working", hasUnreadResponse: true }),
          liveSession(1, { activity: "working", hasUnreadResponse: true })
        ]));
        const working = await markerContrast(h.page, ".session-tabs .session-tab-working-marker", "borderTopColor");
        const unread = await markerContrast(h.page, ".session-tabs .session-tab-unread-marker", "backgroundColor");
        assert.equal(working.length, 2);
        assert.equal(unread.length, 2);
        const low = [...working.map((r) => `working ${r.toFixed(2)}`), ...unread.map((r) => `unread ${r.toFixed(2)}`)]
          .filter((s) => Number(s.split(" ")[1]) < 3);
        assert.deepEqual(low, [], "markers below 3:1");
        await h.screenshot(`tab-markers-${theme.name}`);
      } finally {
        await h.close();
      }
    });
  }
});
