import type { HostMessage, ResumableSessionView, TerminalFontMetrics } from "../../src/panel/protocol";
import type { ManagedSessionSnapshot, SessionActivity } from "../../src/sessions/sessionTypes";

/** Synthetic host messages for the visual harness. No real paths or project data. */

export const TERMINAL_FONT: TerminalFontMetrics = {
  fontFamily: "\"DejaVu Sans Mono\", Consolas, monospace",
  fontSize: 13,
  letterSpacing: 0,
  lineHeight: 1
};

export function liveSession(
  index: number,
  overrides: Partial<ManagedSessionSnapshot> = {}
): ManagedSessionSnapshot {
  const root = `root-${String.fromCharCode(97 + (index % 26))}`;
  return {
    id: `session-${index}`,
    claudeSessionId: null,
    rootId: `file:///workspace/${root}`,
    displayName: `${root} ${index + 1}`,
    ordinalWithinRoot: 1 + Math.floor(index / 26),
    state: "running",
    activity: "idle" as SessionActivity,
    hasUnreadResponse: false,
    launchedImportIds: [],
    launchedAddDirPaths: [],
    launchedRootLabel: root,
    launchedRootPath: `C:\\workspace\\${root}`,
    launchedAt: 1_700_000_000_000 + index,
    ...overrides
  };
}

/** Deterministic canonical UUID (v4 layout) for record `index`. */
export function fixtureUuid(index: number): string {
  const hex = index.toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

export function resumableSession(index: number, overrides: Partial<ResumableSessionView> = {}): ResumableSessionView {
  const day = String(1 + (index % 28)).padStart(2, "0");
  return {
    claudeSessionId: fixtureUuid(index + 1),
    displayName: `Saved session ${index + 1}`,
    rootId: `file:///workspace/root-${index % 5}`,
    rootLabel: `root-${index % 5}`,
    rootPath: `C:\\workspace\\root-${index % 5}`,
    createdAt: `2026-11-${day}T10:00:00Z`,
    lastLaunchedAt: `2026-11-${day}T12:${String(index % 60).padStart(2, "0")}:00Z`,
    ...overrides
  };
}

export function hydrate(
  sessions: readonly ManagedSessionSnapshot[],
  resumableSessions: readonly ResumableSessionView[] = [],
  activeSessionId: string | undefined = sessions[0]?.id
): HostMessage {
  return { type: "hydrate", sessions, resumableSessions, activeSessionId, terminalFont: TERMINAL_FONT };
}

/** Two sessions in different roots, one waiting — bottom-bar step 1. */
export function twoRootSessions(): readonly ManagedSessionSnapshot[] {
  return [
    liveSession(0),
    liveSession(1, { activity: "waiting", hasUnreadResponse: true })
  ];
}

/** Enough tabs to overflow any of the documented webview sizes. */
export function manySessions(count = 12): readonly ManagedSessionSnapshot[] {
  return Array.from({ length: count }, (_, index) => liveSession(index, {
    activity: index % 4 === 1 ? "waiting" : index % 4 === 2 ? "working" : "idle"
  }));
}

/** A long Windows path with spaces and Unicode, for wrap checks. */
export const LONG_PATH = "C:\\Users\\synthetic\\Documents\\Very Long Project Folder Name\\" +
  "packages\\deeply\\nested\\module-with-a-long-name\\src\\components\\Ünïcödé fixtures\\final";

/** 250 saved records, including two identical names with distinct paths — bottom-bar step 2. */
export function resumeRecords(count = 250): readonly ResumableSessionView[] {
  return Array.from({ length: count }, (_, index) => {
    if (index === 3 || index === 4) {
      return resumableSession(index, {
        displayName: "Duplicate name",
        rootPath: `C:\\workspace\\duplicate-${index}`
      });
    }
    return resumableSession(index);
  });
}
