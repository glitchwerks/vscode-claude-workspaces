import * as assert from "node:assert/strict";
import { chromium, type Browser } from "playwright";
import { box, horizontalOverflow, inside, lowContrastControls } from "./assertions";
import { hydrate, liveSession, LONG_PATH, manySessions, resumeRecords, twoRootSessions } from "./fixtures";
import { THEMES } from "./themes";
import { assertBundleBuilt, openWebview, VIEWPORTS, type ViewportName, type WebviewHarness } from "./webviewPage";

/**
 * Automates the renderer-only parts of docs/manual-verification/bottom-bar-layout.md
 * (tier B in docs/manual-verification/AUTOMATION.md). Native docking, real
 * keyboard routing and the live terminal stay manual.
 */

describe("visual: bottom bar layout", function () {
  this.timeout(60_000);
  let browser: Browser;

  before(async () => {
    assertBundleBuilt();
    browser = await chromium.launch();
  });
  after(async () => browser?.close());

  const scenarios: readonly { viewport: ViewportName; sessions: () => ReturnType<typeof manySessions>; sessionsButton: boolean }[] = [
    { viewport: "bottom", sessions: twoRootSessions, sessionsButton: false },
    { viewport: "bottom", sessions: () => manySessions(12), sessionsButton: true },
    { viewport: "side", sessions: () => manySessions(12), sessionsButton: true },
    { viewport: "constrained", sessions: () => manySessions(12), sessionsButton: true }
  ];

  for (const theme of THEMES) {
    for (const scenario of scenarios) {
      const count = scenario.sessions().length;
      it(`${theme.name} / ${scenario.viewport} / ${count} sessions: header, actions and bottom bar fit`, async () => {
        const h = await openWebview(browser, theme, scenario.viewport);
        try {
          await h.post(hydrate(scenario.sessions()));
          await h.screenshot(`layout-${theme.name}-${scenario.viewport}-${count}`);

          assert.deepEqual(await horizontalOverflow(h.page), []);

          // New Session, Actions and Configure stay on the right of one row.
          const actions = await Promise.all([
            box(h.page, "[data-action=newSession]"),
            box(h.page, "[data-session-popup=actions]"),
            box(h.page, "[data-action=configureWorkspace]")
          ]);
          actions.forEach((b, i) => inside(scenario.viewport, b, ["New Session", "Actions", "Configure"][i]!));
          const tops = actions.map((b) => Math.round(b.y));
          assert.equal(new Set(tops).size, 1, `header actions are not on one row: ${tops.join(", ")}`);
          assert.ok(actions[0]!.x < actions[1]!.x && actions[1]!.x < actions[2]!.x, "header actions are out of order");
          const right = actions[2]!.x + actions[2]!.width;
          assert.ok(VIEWPORTS[scenario.viewport].width - right < 24, `Configure is not right-aligned (right edge ${right})`);

          // Sessions appears only when tabs overflow.
          const sessionsVisible = await h.page.locator("[data-session-popup=sessions]").isVisible();
          assert.equal(sessionsVisible, scenario.sessionsButton,
            `Sessions button visible=${sessionsVisible}, expected ${scenario.sessionsButton}`);

          // Bottom bar controls fit.
          inside(scenario.viewport, await box(h.page, "[data-bottom-pane=prompt]"), "Prompt editor");
          inside(scenario.viewport, await box(h.page, "[data-bottom-pane=reply]"), "Reply capture");
        } finally {
          await h.close();
        }
      });
    }

    it(`${theme.name}: visible controls meet 4.5:1 text contrast`, async () => {
      const h = await openWebview(browser, theme, "bottom");
      try {
        await h.post(hydrate(twoRootSessions()));
        assert.deepEqual(await lowContrastControls(h.page, 4.5), []);
      } finally {
        await h.close();
      }
    });
  }

  it("Sessions picker lists every live session when tabs overflow", async () => {
    const h = await openWebview(browser, THEMES[0]!, "side");
    try {
      const sessions = manySessions(12);
      await h.post(hydrate(sessions));
      await h.page.click("[data-session-popup=sessions]");
      await h.screenshot("picker-dark-side");
      const picker = h.page.locator("#session-picker");
      assert.ok(await picker.isVisible(), "picker did not open");
      inside("side", await box(h.page, "#session-picker"), "Sessions picker");
      const labels = await picker.locator("[role=tab]").allTextContents();
      for (const session of sessions) {
        assert.ok(labels.some((l) => l.includes(session.displayName)), `picker is missing ${session.displayName}`);
      }
    } finally {
      await h.close();
    }
  });

  describe("Resume Session with 250 records", () => {
    let h: WebviewHarness;
    beforeEach(async () => {
      h = await openWebview(browser, THEMES[0]!, "side");
      await h.post(hydrate(twoRootSessions(), resumeRecords(250)));
      await h.page.click("[data-session-popup=actions]");
      await h.page.click("[data-session-popup=resume]");
      await h.page.waitForSelector("#resume-sessions:not([hidden])");
    });
    afterEach(async () => h.close());

    it("finds records by name, root label and full path, including duplicate names", async () => {
      const search = h.page.locator("[data-resume-search]");
      const rows = h.page.locator("#resume-sessions .resume-sessions-list > li:visible");

      await search.fill("Duplicate name");
      assert.equal(await rows.count(), 2, "both identically named records should match");
      const paths = await rows.locator(".resume-session-path").allTextContents();
      assert.equal(new Set(paths).size, 2, `duplicate records should show distinct paths: ${paths.join(" | ")}`);

      await search.fill("duplicate-4");
      assert.equal(await rows.count(), 1, "full-path search should isolate one record");

      await search.fill("root-3");
      assert.ok(await rows.count() >= 40, "root label search should match its records");
      await h.screenshot("resume-search-dark-side");
    });

    it("keeps the search field in view after scrolling to the oldest row", async () => {
      const list = h.page.locator("#resume-sessions .resume-sessions-list > li");
      assert.ok(await list.count() >= 250, `expected 250 rows, got ${await list.count()}`);
      await list.last().scrollIntoViewIfNeeded();
      assert.ok(await list.last().isVisible(), "oldest row is not reachable");
      inside("side", await box(h.page, "[data-resume-search]"), "Resume search field");
      assert.ok(await h.page.locator("[data-resume-search]").isVisible(), "search field scrolled away");
      await h.screenshot("resume-oldest-dark-side");
    });
  });

  it("Launch details at the constrained size wraps long paths and returns focus on Escape", async () => {
    const h = await openWebview(browser, THEMES[0]!, "constrained");
    try {
      const session = liveSession(0, {
        launchedRootPath: LONG_PATH,
        launchedAddDirPaths: [LONG_PATH + "\\extra one", LONG_PATH + "\\extra two"]
      });
      await h.post(hydrate([session]));
      const trigger = h.page.locator("[data-session-popup=details]");
      await trigger.click();
      await h.page.waitForSelector("#launch-details:not([hidden])");
      await h.screenshot("launch-details-dark-constrained");

      inside("constrained", await box(h.page, "#launch-details"), "Launch details popup");
      const clipped = await h.page.evaluate(() => Array.from(
        document.querySelectorAll<HTMLElement>("#launch-details code, #launch-details li, #launch-details dd"))
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => `${el.tagName.toLowerCase()} ${el.scrollWidth}>${el.clientWidth}`));
      assert.deepEqual(clipped, [], "long paths should wrap rather than overflow");

      await h.page.keyboard.press("Escape");
      assert.ok(await h.page.locator("#launch-details").isHidden(), "Escape did not close Launch details");
      assert.equal(await trigger.evaluate((el) => el === document.activeElement), true,
        "focus did not return to Launch details");
    } finally {
      await h.close();
    }
  });
});
