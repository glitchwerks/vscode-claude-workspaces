import * as assert from "node:assert/strict";
import { chromium, type Browser } from "playwright";
import type { RecoveryDraftRow } from "../../src/composer/composerTypes";
import type { HostMessage, WebviewMessage } from "../../src/panel/protocol";
import { box, horizontalOverflow, inside } from "./assertions";
import { documentId } from "./composerFixtures";
import { fixtureUuid, hydrate, liveSession, resumableSession } from "./fixtures";
import { DARK, THEMES } from "./themes";
import { assertBundleBuilt, openWebview, type ViewportName, type WebviewHarness } from "./webviewPage";

/**
 * Automates the renderer side of saved-draft recovery: prompt-composer.md step 3
 * and bottom-bar-layout.md "Restore Draft…". The host side (fresh UUID at the exact
 * original root, refusal when the root changed, source kept when storage fails)
 * is covered by composerController / composerRuntime / sessionResumeController unit tests.
 */

const ofType = <T extends WebviewMessage["type"]>(messages: readonly WebviewMessage[], type: T) =>
  messages.filter((m): m is Extract<WebviewMessage, { type: T }> => m.type === type);

const DRAFTS_TRIGGER = "#session-actions [data-session-popup=drafts]";
const DRAFT_ROWS = "#restore-drafts .saved-drafts-list > li";

function draftRow(index: number, overrides: Partial<RecoveryDraftRow> = {}): RecoveryDraftRow {
  return {
    claudeSessionId: fixtureUuid(5000 + index),
    rootId: `file:///workspace/root-${index % 3}`,
    rootPath: `C:\\workspace\\root-${index % 3}`,
    displayName: `Draft ${index + 1}`,
    draftRevision: 1 + (index % 7),
    ...overrides
  };
}

/**
 * Announces a recovery revision and answers each page request the webview makes,
 * 100 rows at a time, exactly as the host's paged store would.
 */
async function serveRecovery(h: WebviewHarness, rows: readonly RecoveryDraftRow[], revision = 1): Promise<number> {
  const doc = await documentId(h);
  await h.post({ type: "composerRecoveryInvalidated", documentId: doc, revision } as HostMessage);
  let pages = 0;
  for (let offset = 0; ; offset += 100) {
    const request = ofType(await h.sent(), "composerRequestRecovery").at(-1);
    assert.ok(request, "webview did not request a recovery page");
    const slice = rows.slice(offset, offset + 100);
    const last = slice.at(-1);
    const more = offset + 100 < rows.length && last !== undefined;
    await h.post({
      type: "composerRecoveryPage", documentId: doc, requestId: request.requestId,
      page: { revision, rows: slice, ...(more ? { nextCursor: { revision, afterUuid: last.claudeSessionId } } : {}) },
      actions: slice.map(() => "restoreDraft")
    } as HostMessage);
    pages++;
    if (!more) return pages;
  }
}

async function openDrafts(h: WebviewHarness): Promise<void> {
  await h.page.click("[data-session-popup=actions]");
  await h.page.click(DRAFTS_TRIGGER);
  await h.page.waitForSelector("#restore-drafts:not([hidden])");
}

describe("visual: saved drafts", function () {
  this.timeout(60_000);
  let browser: Browser;

  before(async () => {
    assertBundleBuilt();
    browser = await chromium.launch();
  });
  after(async () => browser?.close());

  async function withPanel(
    viewport: ViewportName,
    run: (h: WebviewHarness) => Promise<void>,
    theme = DARK
  ): Promise<void> {
    const h = await openWebview(browser, theme, viewport);
    try {
      await run(h);
    } finally {
      await h.close();
    }
  }

  it("pages past 100 drafts and lists every one, with the oldest reachable", async () => {
    await withPanel("side", async (h) => {
      await h.post(hydrate([liveSession(0), liveSession(1)]));
      const rows = Array.from({ length: 250 }, (_, i) => draftRow(i));
      const pages = await serveRecovery(h, rows);
      assert.equal(pages, 3, "250 drafts should arrive in three pages");
      await openDrafts(h);
      const listed = h.page.locator(DRAFT_ROWS);
      assert.equal(await listed.count(), 250);
      await listed.last().scrollIntoViewIfNeeded();
      assert.ok(await listed.last().isVisible(), "the oldest draft is not reachable");
      assert.match(await listed.last().innerText(), /Draft 250/);
      inside("side", await box(h.page, "#restore-drafts"), "Restore Draft popup");
      await h.screenshot("drafts-oldest-dark-side");
    });
  });

  it("offers Restore Draft… even when every live tab fits (bottom-bar step 3)", async () => {
    await withPanel("bottom", async (h) => {
      await h.post(hydrate([liveSession(0), liveSession(1)]));
      assert.equal(await h.page.locator("[data-session-popup=sessions]").isVisible(), false, "tabs should fit");
      await serveRecovery(h, [draftRow(0)]);
      await h.page.click("[data-session-popup=actions]");
      assert.ok(await h.page.locator(DRAFTS_TRIGGER).isVisible(), "Restore Draft… is hidden although a draft exists");
    });
  });

  it("hides Restore Draft… when there are no retained drafts", async () => {
    await withPanel("bottom", async (h) => {
      await h.post(hydrate([liveSession(0)]));
      await serveRecovery(h, []);
      await h.page.click("[data-session-popup=actions]");
      assert.equal(await h.page.locator(DRAFTS_TRIGGER).isVisible(), false);
    });
  });

  it("lists no saved row for a live UUID and only a Resume row for a resumable conversation", async () => {
    await withPanel("side", async (h) => {
      const liveUuid = fixtureUuid(7001);
      const resumable = resumableSession(0, { claudeSessionId: fixtureUuid(7002), displayName: "Resumable chat" });
      await h.post(hydrate([liveSession(0, { claudeSessionId: liveUuid })], [resumable]));
      await serveRecovery(h, [
        draftRow(0, { claudeSessionId: liveUuid, displayName: "Live draft" }),
        draftRow(1, { claudeSessionId: resumable.claudeSessionId, displayName: "Resumable draft" }),
        draftRow(2, { displayName: "Retained only" })
      ]);
      await openDrafts(h);
      const names = await h.page.locator(DRAFT_ROWS).allInnerTexts();
      assert.equal(names.length, 1, `expected only the draft-only row: ${names.join(" | ")}`);
      assert.match(names[0]!, /Retained only/);

      await h.page.click("[data-session-popup=actions]");
      await h.page.click("[data-session-popup=resume]");
      const resumeRows = h.page.locator(`#resume-sessions [data-resume-session-id='${resumable.claudeSessionId}']`);
      assert.equal(await resumeRows.count(), 1, "the resumable conversation should have exactly one Resume row");
    });
  });

  it("Restore sends the row's UUID and revision, closes the popup and sends no prompt", async () => {
    await withPanel("side", async (h) => {
      await h.post(hydrate([liveSession(0)]));
      const target = draftRow(42, { draftRevision: 9, displayName: "Draft to restore" });
      await serveRecovery(h, [draftRow(1), target, draftRow(2)]);
      await openDrafts(h);
      await h.page.locator(`[data-restore-draft='${target.claudeSessionId}']`).click();
      const restore = ofType(await h.sent(), "composerRestoreDraft").at(-1);
      assert.deepEqual(
        restore && { claudeSessionId: restore.claudeSessionId, expectedRevision: restore.expectedRevision },
        { claudeSessionId: target.claudeSessionId, expectedRevision: 9 });
      assert.ok(await h.page.locator("#restore-drafts").isHidden(), "popup should close after Restore");
      const sent = await h.sent();
      assert.equal(ofType(sent, "composerSubmit").length + ofType(sent, "input").length, 0, "Restore must not send");
    });
  });

  it("Forget sends forgetDraft for that row only", async () => {
    await withPanel("side", async (h) => {
      await h.post(hydrate([liveSession(0)]));
      const rows = [draftRow(1), draftRow(2), draftRow(3)];
      await serveRecovery(h, rows);
      await openDrafts(h);
      await h.page.locator(`[data-forget-draft='${rows[1]!.claudeSessionId}']`).click();
      const forgets = ofType(await h.sent(), "forgetDraft");
      assert.deepEqual(forgets.map((m) => m.claudeSessionId), [rows[1]!.claudeSessionId]);
      assert.equal(ofType(await h.sent(), "composerRestoreDraft").length, 0);
    });
  });

  it("ignores a recovery page for a stale revision or request", async () => {
    await withPanel("side", async (h) => {
      await h.post(hydrate([liveSession(0)]));
      await serveRecovery(h, [draftRow(1)], 2);
      const doc = await documentId(h);
      await h.post({
        type: "composerRecoveryPage", documentId: doc, requestId: fixtureUuid(9999),
        page: { revision: 1, rows: [draftRow(2), draftRow(3)] }, actions: ["restoreDraft", "restoreDraft"]
      } as HostMessage);
      await openDrafts(h);
      assert.equal(await h.page.locator(DRAFT_ROWS).count(), 1, "a stale page replaced the current list");
    });
  });

  for (const theme of THEMES) {
    for (const viewport of ["side", "constrained"] as const) {
      it(`${theme.name} / ${viewport}: the popup, long names and buttons fit`, async () => {
        await withPanel(viewport, async (h) => {
          await h.post(hydrate([liveSession(0)]));
          await serveRecovery(h, Array.from({ length: 6 }, (_, i) => draftRow(i, {
            displayName: i === 0 ? "A very long draft session name that keeps going past the panel edge" : `Draft ${i + 1}`,
            rootPath: "C:\\Users\\synthetic\\Documents\\Very Long Project Folder Name\\packages\\deeply\\nested\\module"
          })));
          await openDrafts(h);
          await h.screenshot(`drafts-${theme.name}-${viewport}`);
          inside(viewport, await box(h.page, "#restore-drafts"), "Restore Draft popup");
          assert.deepEqual(await horizontalOverflow(h.page, "#restore-drafts *"), []);
          const first = h.page.locator(DRAFT_ROWS).first();
          for (const control of ["[data-restore-draft]", "[data-forget-draft]"]) {
            const b = await first.locator(control).boundingBox();
            assert.ok(b, `${control} not rendered`);
            inside(viewport, b, control);
          }
        }, theme);
      });
    }
  }
});
