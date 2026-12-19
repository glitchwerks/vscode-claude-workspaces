import * as assert from "node:assert/strict";
import { chromium, type Browser } from "playwright";
import type { HostMessage, WebviewMessage } from "../../src/panel/protocol";
import { box, horizontalOverflow, inside, lowContrastControls } from "./assertions";
import { hydrate } from "./fixtures";
import { buildReply, capture, LINK_URL, replySession, respond, WIDE_COMMAND } from "./replyFixtures";
import { DARK, THEMES } from "./themes";
import { assertBundleBuilt, openWebview, type ViewportName, type WebviewHarness } from "./webviewPage";

/**
 * Automates the renderer-level cases of docs/manual-verification/215-companion.md
 * (tier B in docs/manual-verification/AUTOMATION.md). The physical clipboard
 * read-back (C02–C08, C16), native questions / permissions behind Raw (C11) and
 * installed-hook capture stay manual.
 */

const REPLY_SCOPE = "#reply-bottom-pane *";
const READING = "#reply-bottom-pane .companion-reading";

const ofType = <T extends WebviewMessage["type"]>(messages: readonly WebviewMessage[], type: T) =>
  messages.filter((m): m is Extract<WebviewMessage, { type: T }> => m.type === type);

describe("visual: reply capture", function () {
  this.timeout(60_000);
  let browser: Browser;

  before(async () => {
    assertBundleBuilt();
    browser = await chromium.launch();
  });
  after(async () => browser?.close());

  async function withReply(
    viewport: ViewportName,
    run: (h: WebviewHarness) => Promise<void>,
    options: { theme?: typeof DARK; captured?: boolean } = {}
  ): Promise<void> {
    const h = await openWebview(browser, options.theme ?? DARK, viewport);
    try {
      const session = replySession();
      await h.post(hydrate([session]));
      await h.page.click("[data-bottom-pane=reply]");
      if (options.captured ?? true) {
        await capture(h, session, "captured", buildReply(session));
        await h.page.locator(".saved-reply-title").waitFor();
      }
      await run(h);
    } finally {
      await h.close();
    }
  }

  const targets = (h: WebviewHarness) => h.page.locator(`${READING} .companion-target button`);

  for (const theme of THEMES) {
    for (const viewport of ["bottom", "side", "constrained"] as const) {
      it(`${theme.name} / ${viewport}: reply, toolbar and copy buttons fit (C03)`, async () => {
        await withReply(viewport, async (h) => {
          await h.screenshot(`reply-${theme.name}-${viewport}`);
          assert.deepEqual(await horizontalOverflow(h.page, REPLY_SCOPE), []);
          inside(viewport, await box(h.page, "#reply-bottom-pane .companion-toolbar"), "reply toolbar");
          const count = await targets(h).count();
          for (let i = 0; i < count; i++) {
            const target = targets(h).nth(i);
            await target.scrollIntoViewIfNeeded();
            const b = await target.boundingBox();
            assert.ok(b, `target ${i} not rendered`);
            inside(viewport, b, `target ${i}`);
          }
        }, { theme });
      });
    }

    it(`${theme.name}: reply controls meet 4.5:1 text contrast`, async () => {
      await withReply("bottom", async (h) => {
        assert.deepEqual(await lowContrastControls(h.page, 4.5, "#reply-bottom-pane button"), []);
      }, { theme });
    });
  }

  it("C01: shows the full reply under \"Last captured reply\" with Markdown rendered", async () => {
    await withReply("bottom", async (h) => {
      assert.equal(await h.page.locator(".saved-reply-title").textContent(), "Last captured reply");
      const text = await h.page.locator(READING).innerText();
      for (const fragment of ["I ran the build", "A command wider than the panel", "Generic code", "const answer = 42;", "Edit"]) {
        assert.ok(text.includes(fragment), `reply is missing "${fragment}"`);
      }
      assert.equal(await h.page.locator(`${READING} pre`).count(), 4, "each fenced block renders as a code block");
    });
  });

  it("C05 / C09: labels code honestly and adds no path button to URLs, words or code paths", async () => {
    await withReply("bottom", async (h) => {
      const text = (await h.page.locator(READING).innerText()).toLowerCase();
      assert.ok(!/\bexecuted\b/.test(text.replace("i ran the build", "")), "no target may be labelled executed");
      const labels = await targets(h).evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? ""));
      assert.ok(labels.some((l) => /^Copy code/.test(l)), `generic code should offer "Code in reply" copy: ${labels.join(" | ")}`);
      assert.ok(labels.every((l) => !/executed/i.test(l)));
      assert.ok(labels.every((l) => !l.includes("example.invalid")), "URLs must not get path buttons");
      const pathLabels = labels.filter((l) => /path/i.test(l));
      assert.ok(pathLabels.length >= 2, `expected a clear and an ambiguous path target: ${labels.join(" | ")}`);
      assert.ok(pathLabels.every((l) => !/\bsrc\b\.?$/.test(l)), "the bare word src must not become a path");
    });
  });

  it("C10: every Copy targets its own value, including repeated identical commands", async () => {
    await withReply("bottom", async (h) => {
      const copies = targets(h).filter({ hasText: /^Copy$/ });
      const count = await copies.count();
      assert.ok(count >= 4, `expected at least four Copy targets, got ${count}`);
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        const clicked = await copies.nth(i).getAttribute("data-target-id");
        await copies.nth(i).click();
        const copy = ofType(await h.sent(), "savedReplyCopy").pop();
        assert.ok(copy, `Copy ${i} posted nothing`);
        assert.equal(copy.targetId, clicked, `Copy ${i} posted another target's id`);
        assert.equal(copy.editedValue, undefined, "a direct Copy must not send an edited value");
        ids.push(copy.targetId);
        await respond(h, replySession(), { feedback: "copied" });
      }
      assert.equal(new Set(ids).size, ids.length, `Copy targets collided: ${ids.join(", ")}`);
      const expected = buildReply(replySession()).targets.filter((t) => t.action === "copy").map((t) => t.targetId);
      assert.deepEqual([...ids].sort(), [...expected].sort(), "posted ids do not match the reply's copy targets");
      assert.match(await h.page.locator("#reply-bottom-pane .companion-live").textContent() ?? "", /Copied/);
    });
  });

  it("C08: Review opens the exact candidate; Copy sends the edit; Cancel sends nothing", async () => {
    await withReply("side", async (h) => {
      const reply = buildReply(replySession());
      const firstReview = reply.targets.find((t) => t.action === "review")!;
      const expected = reply.sourceText.slice(firstReview.sourceStart, firstReview.sourceEnd);
      const review = targets(h).filter({ hasText: /^Review$/ }).first();
      await review.click();
      const dialog = h.page.locator(".companion-review");
      await dialog.waitFor();
      await h.screenshot("reply-review-dark-side");
      inside("side", await box(h.page, ".companion-review"), "Review dialog");
      const value = h.page.locator(".companion-review textarea");
      const candidate = await value.inputValue();
      assert.equal(candidate, expected, "Review must open with exactly the target's source text");

      const before = ofType(await h.sent(), "savedReplyCopy").length;
      await h.page.click(".companion-review-actions button:has-text('Cancel')");
      assert.equal(ofType(await h.sent(), "savedReplyCopy").length, before, "Cancel must not copy");
      assert.ok(await dialog.isHidden(), "Cancel did not close the dialog");
      assert.equal(await review.evaluate((el) => el === document.activeElement), true, "focus did not return to Review");

      await review.click();
      await value.fill("notes/edited.md");
      await h.page.click("[aria-label='Copy reviewed value']");
      const copy = ofType(await h.sent(), "savedReplyCopy").pop();
      assert.equal(copy?.editedValue, "notes/edited.md");
    });
  });

  it("C12: import shows an unverified title; empty and oversize clipboards keep the previous reply", async () => {
    await withReply("bottom", async (h) => {
      const session = replySession();
      const importButton = h.page.locator("#reply-bottom-pane .companion-toolbar button", { hasText: "Import copied reply" });
      await importButton.click();
      assert.equal(ofType(await h.sent(), "savedReplyImport").length, 1);
      await respond(h, session, { imported: buildReply(session, "Imported synthetic reply.") });
      assert.equal(await h.page.locator(".saved-reply-title").textContent(), "Imported reply — unverified");

      for (const [status, message] of [["empty", /no reply text/], ["oversize", /exceeds the import size limit/]] as const) {
        await importButton.click();
        await respond(h, session, { feedback: status });
        assert.match(await h.page.locator("#reply-bottom-pane .companion-live").textContent() ?? "", message);
        assert.ok((await h.page.locator(READING).innerText()).includes("Imported synthetic reply."),
          `${status} import discarded the previous reply`);
      }
    }, { captured: false });
  });

  it("C13: unavailable capture shows the notice and keeps Raw and manual import usable", async () => {
    await withReply("bottom", async (h) => {
      await capture(h, replySession(), "unavailable", null);
      await h.screenshot("reply-unavailable-dark-bottom");
      assert.match(await h.page.locator("#reply-bottom-pane").innerText(), /Automatic capture is unavailable for this launch\./);
      for (const label of ["Import copied reply", /^(Raw|Respond in terminal)$/]) {
        const button = h.page.locator("#reply-bottom-pane .companion-toolbar button", { hasText: label });
        assert.equal(await button.isEnabled(), true, `${String(label)} should stay enabled`);
      }
    }, { captured: false });
  });

  it("C14: a stale copy says so, and a switched-away session never shows the other session's reply", async () => {
    const h = await openWebview(browser, DARK, "bottom");
    try {
      const first = replySession(0);
      const second = replySession(1);
      await h.post(hydrate([first, second], [], first.id));
      await h.page.click("[data-bottom-pane=reply]");
      await capture(h, first, "captured", buildReply(first));
      await targets(h).first().click();
      await respond(h, first, { feedback: "stale" });
      assert.match(await h.page.locator("#reply-bottom-pane .companion-live").textContent() ?? "",
        /The selected reply changed\. Use the current reply\./);

      await h.post({ type: "activeSessionChanged", activeSessionId: second.id } as HostMessage);
      await capture(h, first, "captured", buildReply(first, "Late reply for the first session."));
      const shown = await h.page.locator("#reply-bottom-pane").innerText();
      assert.ok(!shown.includes("Late reply for the first session."), "second session shows the first session's reply");
      assert.ok(!shown.includes("I ran the build"), "second session still shows the first session's earlier reply");
    } finally {
      await h.close();
    }
  });

  it("C15: links open intact through the host; HTML-like text renders inertly", async () => {
    await withReply("bottom", async (h) => {
      assert.equal(await h.page.locator(`${READING} b, ${READING} img, ${READING} script`).count(), 0, "reply HTML became live");
      assert.ok((await h.page.locator(READING).innerText()).includes("<b>not bold</b>"), "HTML-like text should show literally");
      await h.page.locator(`${READING} a`, { hasText: "the docs" }).click();
      const open = ofType(await h.sent(), "openExternal").pop();
      assert.equal(open?.uri, LINK_URL, "query and fragment must survive");
    });
  });

  it("C03: wrapping the wide command adds nothing to what Copy sends", async () => {
    await withReply("constrained", async (h) => {
      const block = h.page.locator(`${READING} pre`, { hasText: "a-really-long-command-name" });
      await block.scrollIntoViewIfNeeded();
      await h.screenshot("reply-wide-command-dark-constrained");
      const wide = targets(h).filter({ hasText: /^Copy$/ }).nth(1);
      await wide.click();
      const copy = ofType(await h.sent(), "savedReplyCopy").pop();
      assert.ok(copy && copy.editedValue === undefined, "Copy must send only the target id, never displayed text");
      assert.equal((await block.textContent())?.replace(/\s+/g, " ").includes(WIDE_COMMAND.replace(/\s+/g, " ")), true);
    });
  });
});
