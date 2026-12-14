import { createReadStream } from "node:fs";
import { resolve } from "node:path";

import type { LaunchSpec } from "../launch/launchPlanner";
import { claudeConfigDirectory } from "../sessions/conversationEligibility";

const MAX_KEYBINDINGS_BYTES = 64 * 1024;

interface ClaudeBackspaceBinding {
  readonly context: string;
  readonly key: string;
  readonly action: string | null;
}

interface ClaudeShortcutTrace {
  readonly status: "read" | "missing" | "unreadable" | "invalid" | "too-large";
  readonly backspaceBindings: readonly ClaudeBackspaceBinding[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function startsWithBackspace(key: string): boolean {
  return /^backspace(?:\s|$)/iu.test(key.trimStart());
}

/** Collects only the Claude overrides that the previous clear check considered. */
export async function readClaudeBackspaceBindings(launch: Pick<LaunchSpec, "cwd" | "env">): Promise<ClaudeShortcutTrace> {
  const directory = claudeConfigDirectory(launch.env, process.platform, launch.env.USERPROFILE || launch.env.HOME);
  const file = resolve(launch.cwd, directory, "keybindings.json");
  let content: Buffer;
  try {
    const chunks: Buffer[] = [];
    const stream = createReadStream(file, { start: 0, end: MAX_KEYBINDINGS_BYTES });
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    content = Buffer.concat(chunks);
  } catch (error) {
    const missing = isRecord(error) && error.code === "ENOENT";
    return { status: missing ? "missing" : "unreadable", backspaceBindings: [] };
  }
  if (content.length > MAX_KEYBINDINGS_BYTES) return { status: "too-large", backspaceBindings: [] };

  const invalid: ClaudeShortcutTrace = { status: "invalid", backspaceBindings: [] };
  let config: unknown;
  try {
    config = JSON.parse(content.toString("utf8"));
  } catch {
    return invalid;
  }
  if (!isRecord(config) || !Array.isArray(config.bindings)) return invalid;

  const backspaceBindings: ClaudeBackspaceBinding[] = [];
  for (const block of config.bindings) {
    if (!isRecord(block) || typeof block.context !== "string" || !isRecord(block.bindings)) return invalid;
    for (const [key, action] of Object.entries(block.bindings)) {
      if (!startsWithBackspace(key)) continue;
      backspaceBindings.push({
        context: /^[\w-]{1,64}$/u.test(block.context) ? block.context : "[redacted]",
        key: /^[\w+\-\s.,;/'`=[\]\\]{1,80}$/u.test(key) ? key : "[redacted]",
        action: action === null || (typeof action === "string" && /^[\w:.-]{1,100}$/u.test(action))
          ? action : "[redacted]"
      });
    }
  }
  return { status: "read", backspaceBindings };
}

/** Reads the platform-specific defaults contributed by this extension. */
export function composerShortcutDefaults(manifest: unknown): readonly { command: string; key: string; when?: string }[] {
  if (!isRecord(manifest) || !isRecord(manifest.contributes) || !Array.isArray(manifest.contributes.keybindings)) {
    return [];
  }
  const platformKey = process.platform === "win32" ? "win" : process.platform === "darwin" ? "mac" : "linux";
  const defaults: { command: string; key: string; when?: string }[] = [];
  for (const binding of manifest.contributes.keybindings) {
    if (!isRecord(binding) || typeof binding.command !== "string") continue;
    const key = binding[platformKey] ?? binding.key;
    if (typeof key !== "string") continue;
    if (binding.command === "claudeWorkspaces.composer.toggle" ||
      binding.command === "claudeWorkspaces.composer.focus" || startsWithBackspace(key)) {
      const { command, when } = binding;
      defaults.push({ command, key, ...(typeof when === "string" ? { when } : {}) });
    }
  }
  return defaults;
}
