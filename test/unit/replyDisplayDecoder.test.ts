import assert from "node:assert/strict";
import { decodeCompanionDisplay } from "../../src/panel/replyDisplayDecoder";

// Saved-reply limits (src/panel/savedReplyProtocol.ts): 128 KiB source, 2 MiB serialized display.
const SOURCE_BYTES = 128 * 1024;
const DISPLAY_BYTES = 2 * 1024 * 1024;

type Json = Record<string, unknown>;

function decode(value: unknown, sourceBytes = SOURCE_BYTES, displayBytes = DISPLAY_BYTES) {
  return decodeCompanionDisplay(value, sourceBytes, displayBytes);
}

function accepted(value: unknown, sourceBytes = SOURCE_BYTES, displayBytes = DISPLAY_BYTES): void {
  const result = decode(value, sourceBytes, displayBytes);
  assert.equal(result.ok, true, "expected the display to be accepted");
}

function rejected(value: unknown, sourceBytes = SOURCE_BYTES, displayBytes = DISPLAY_BYTES): void {
  const result = decode(value, sourceBytes, displayBytes);
  assert.equal(result.ok, false, "expected the display to be rejected");
}

const span = (start: number, end: number) => ({ start, end });

const textNode = (nodeId = "n", end = 4, text = "text"): Json => ({
  kind: "text",
  nodeId,
  sourceSpan: span(0, end),
  text
});

function display(patch: Json = {}): Json {
  return { groupId: "g", sourceText: "text", nodes: [textNode()], targets: [], ...patch };
}

function target(patch: Json = {}): Json {
  return {
    targetId: "t",
    targetRevision: 1,
    groupId: "g",
    sourceStart: 0,
    sourceEnd: 4,
    kind: "command",
    action: "copy",
    accessibleLabel: "Copy command",
    displayLabel: "Command",
    ...patch
  };
}

function code(patch: Json = {}): Json {
  return {
    kind: "code",
    nodeId: "c",
    sourceSpan: span(0, 4),
    text: "text",
    language: null,
    block: true,
    targetId: null,
    ...patch
  };
}

function link(patch: Json = {}): Json {
  return { kind: "link", nodeId: "l", sourceSpan: span(0, 4), href: "https://example.com/path", children: [], ...patch };
}

function paragraph(nodeId: string, children: Json[], end = 4): Json {
  return { kind: "paragraph", nodeId, sourceSpan: span(0, end), children };
}

/** A chain of `depth` nested paragraphs; the innermost holds `leaf`. */
function nest(depth: number, leaf: Json[]): Json {
  let node = paragraph("d1", leaf);
  for (let level = 2; level <= depth; level++) node = paragraph("d" + level, [node]);
  return node;
}

describe("reply display decoder: accepted shapes", () => {
  it("accepts a valid display and returns it unchanged", () => {
    const value = display();
    assert.deepEqual(decode(value), { ok: true, value });
  });

  it("accepts a display with no nodes and no targets", () => {
    accepted(display({ nodes: [], targets: [] }));
  });

  it("accepts a Copy command target backed by a code node with the exact literal", () => {
    const sourceText = "printf '%s\\n' 'C4 fixture'";
    accepted({
      groupId: "g",
      sourceText,
      nodes: [code({ sourceSpan: span(0, 26), text: sourceText, language: "bash", targetId: "t" })],
      targets: [target({ sourceEnd: 26 })]
    });
  });

  it("accepts every node kind in the node union", () => {
    const text = textNode("text-node");
    const containers = (["paragraph", "emphasis", "strong", "blockquote", "listItem"] as const).map((kind, i) => ({
      kind,
      nodeId: "c" + i,
      sourceSpan: span(0, 4),
      children: [textNode("child" + i)]
    }));
    const nodes: Json[] = [
      text,
      ...containers,
      { kind: "list", nodeId: "list", sourceSpan: span(0, 4), ordered: true, startNumber: 1, children: [] },
      { kind: "list", nodeId: "list2", sourceSpan: span(0, 4), ordered: false, startNumber: null, children: [] },
      { kind: "heading", nodeId: "head", sourceSpan: span(0, 4), level: 6, children: [] },
      code({ nodeId: "code" }),
      { kind: "softBreak", nodeId: "soft", sourceSpan: span(0, 4) },
      { kind: "hardBreak", nodeId: "hard", sourceSpan: span(0, 4) },
      { kind: "thematicBreak", nodeId: "rule", sourceSpan: span(0, 4) },
      link({ nodeId: "link" }),
      { kind: "imagePlaceholder", nodeId: "image", sourceSpan: span(0, 4), alt: "alt" },
      { kind: "notice", nodeId: "notice", sourceSpan: null, reason: "GAP", text: "Capture notice" }
    ];
    accepted(display({ nodes }));
  });

  it("accepts every notice reason", () => {
    for (const reason of ["GAP", "HISTORY_EVICTED", "CAPTURE_UNAVAILABLE", "UNSUPPORTED_CONTENT", "RENDER_LIMIT"]) {
      accepted(display({ nodes: [{ kind: "notice", nodeId: "n", sourceSpan: null, reason, text: "x" }] }));
    }
  });

  it("accepts a list start number of zero for saved replies", () => {
    accepted(display({ nodes: [{ kind: "list", nodeId: "l", sourceSpan: span(0, 4), ordered: true, startNumber: 0, children: [] }] }));
  });
});

describe("reply display decoder: malformed and unknown shapes", () => {
  it("rejects values that are not a plain object", () => {
    for (const value of [null, undefined, "display", 7, true, [], [display()]]) rejected(value);
  });

  it("rejects a display with an extra top-level key", () => {
    for (const extra of [{ captureEpoch: "a".repeat(32) }, { run: true }, { speaker: "assistant" }, { provenanceStatus: "none" }]) {
      rejected(display(extra));
    }
  });

  it("rejects a display missing any required top-level key", () => {
    for (const key of ["groupId", "sourceText", "nodes", "targets"]) {
      const value = display();
      delete value[key];
      rejected(value);
    }
  });

  it("rejects non-array nodes and targets", () => {
    rejected(display({ nodes: "none" }));
    rejected(display({ nodes: { length: 0 } }));
    rejected(display({ targets: null }));
    rejected(display({ targets: {} }));
  });

  it("rejects sparse node and target arrays", () => {
    rejected(display({ nodes: new Array(1) }));
    rejected(display({ targets: new Array(1) }));
  });

  it("rejects an invalid group id", () => {
    for (const groupId of ["", 1, null, "a\0b", "x".repeat(129), "é".repeat(65), "\ud800"]) {
      rejected(display({ groupId, targets: [] }));
    }
    accepted(display({ groupId: "x".repeat(128), targets: [] }));
    accepted(display({ groupId: "é".repeat(64), targets: [] }));
  });

  it("rejects source text that is not a string, has a lone surrogate, or contains NUL", () => {
    rejected(display({ sourceText: 4, nodes: [] }));
    rejected(display({ sourceText: "\ud800", nodes: [] }));
    rejected(display({ sourceText: "\udc00", nodes: [] }));
    rejected(display({ sourceText: "a\0b", nodes: [] }));
  });

  it("rejects source text over the source byte limit and accepts it at the limit", () => {
    accepted(display({ sourceText: "x".repeat(16), nodes: [] }), 16);
    rejected(display({ sourceText: "x".repeat(17), nodes: [] }), 16);
    // The limit is in UTF-8 bytes, not UTF-16 code units.
    accepted(display({ sourceText: "é".repeat(8), nodes: [] }), 16);
    rejected(display({ sourceText: "é".repeat(9), nodes: [] }), 16);
  });

  it("rejects a serialized display over the display byte limit and accepts it at the limit", () => {
    const value = display({ sourceText: "x".repeat(100), nodes: [] });
    const size = Buffer.byteLength(JSON.stringify(value));
    accepted(value, SOURCE_BYTES, size);
    rejected(value, SOURCE_BYTES, size - 1);
  });

  it("counts JSON escaping toward the display byte limit", () => {
    const value = display({ sourceText: "\u0001".repeat(50), nodes: [] });
    const size = Buffer.byteLength(JSON.stringify(value));
    assert.ok(size > 50 * 6, "control characters serialize as six-byte escapes");
    accepted(value, SOURCE_BYTES, size);
    rejected(value, SOURCE_BYTES, size - 1);
  });
});

describe("reply display decoder: node validation", () => {
  it("rejects an unknown node kind", () => {
    rejected(display({ nodes: [{ kind: "script", nodeId: "n", sourceSpan: span(0, 4) }] }));
    rejected(display({ nodes: [{ kind: "image", nodeId: "n", sourceSpan: span(0, 4), src: "https://a" }] }));
  });

  it("rejects nodes that are not objects", () => {
    for (const node of [null, "text", 3, []]) rejected(display({ nodes: [node] }));
  });

  it("rejects extra or missing node keys", () => {
    rejected(display({ nodes: [{ ...textNode(), extra: true }] }));
    rejected(display({ nodes: [{ kind: "text", nodeId: "n", text: "text" }] }));
    rejected(display({ nodes: [{ kind: "text", sourceSpan: span(0, 4), text: "text" }] }));
    rejected(display({ nodes: [{ kind: "text", nodeId: "n", sourceSpan: span(0, 4) }] }));
    rejected(display({ nodes: [{ kind: "softBreak", nodeId: "n", sourceSpan: span(0, 4), extra: 1 }] }));
    rejected(display({ nodes: [{ kind: "imagePlaceholder", nodeId: "n", sourceSpan: span(0, 4), alt: "a", src: "https://a" }] }));
  });

  it("rejects invalid node ids", () => {
    for (const nodeId of ["", 1, null, "a\0b", "x".repeat(129)]) rejected(display({ nodes: [textNode(nodeId as string)] }));
  });

  it("rejects duplicate node ids, including across nesting levels", () => {
    rejected(display({ nodes: [textNode("n"), textNode("n")] }));
    rejected(display({ nodes: [paragraph("p", [textNode("p")])] }));
    rejected(display({ nodes: [paragraph("a", [textNode("dup")]), paragraph("b", [textNode("dup")])] }));
  });

  it("allows a null source span only on a notice node", () => {
    rejected(display({ nodes: [{ ...textNode(), sourceSpan: null }] }));
    rejected(display({ nodes: [{ kind: "softBreak", nodeId: "n", sourceSpan: null }] }));
    accepted(display({ nodes: [{ kind: "notice", nodeId: "n", sourceSpan: null, reason: "GAP", text: "x" }] }));
  });

  it("rejects out-of-range heading levels and non-integer list start numbers", () => {
    for (const level of [0, 7, 1.5, "1", null]) {
      rejected(display({ nodes: [{ kind: "heading", nodeId: "h", sourceSpan: span(0, 4), level, children: [] }] }));
    }
    for (const startNumber of [-1, 1.5, "1", Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      rejected(display({ nodes: [{ kind: "list", nodeId: "l", sourceSpan: span(0, 4), ordered: true, startNumber, children: [] }] }));
    }
    rejected(display({ nodes: [{ kind: "list", nodeId: "l", sourceSpan: span(0, 4), ordered: "yes", startNumber: null, children: [] }] }));
  });

  it("rejects container nodes whose children are not an array", () => {
    rejected(display({ nodes: [{ kind: "paragraph", nodeId: "p", sourceSpan: span(0, 4), children: null }] }));
    rejected(display({ nodes: [{ kind: "paragraph", nodeId: "p", sourceSpan: span(0, 4), children: new Array(1) }] }));
  });

  it("rejects text, labels, languages and notices that exceed their bounds", () => {
    rejected(display({ nodes: [textNode("n", 4, "x".repeat(17))] }), 16);
    accepted(display({ nodes: [textNode("n", 4, "x".repeat(4))] }), 16);
    rejected(display({ nodes: [{ kind: "imagePlaceholder", nodeId: "i", sourceSpan: span(0, 4), alt: "a".repeat(257) }] }));
    accepted(display({ nodes: [{ kind: "imagePlaceholder", nodeId: "i", sourceSpan: span(0, 4), alt: "a".repeat(256) }] }));
    rejected(display({ nodes: [code({ language: "x".repeat(257) })] }));
    accepted(display({ nodes: [code({ language: "x".repeat(256) })] }));
    rejected(display({ nodes: [{ kind: "notice", nodeId: "n", sourceSpan: null, reason: "GAP", text: "x".repeat(257) }] }));
    rejected(display({ nodes: [{ kind: "notice", nodeId: "n", sourceSpan: null, reason: "arbitrary", text: "notice" }] }));
  });

  it("rejects an unpaired surrogate in node text", () => {
    rejected(display({ nodes: [textNode("n", 4, "\ud800")] }));
  });

  it("rejects more than 20000 nodes in one list and accepts exactly 20000", () => {
    const make = (count: number) => Array.from({ length: count }, (_, i) => textNode("n" + i));
    accepted(display({ nodes: make(20000) }));
    rejected(display({ nodes: make(20001) }));
  });

  it("counts nested nodes toward the aggregate node limit", () => {
    const children = Array.from({ length: 20000 }, (_, i) => textNode("c" + i));
    rejected(display({ nodes: [paragraph("p", children)] }));
    accepted(display({ nodes: [paragraph("p", children.slice(1))] }));
  });
});

describe("reply display decoder: spans and offsets", () => {
  it("rejects malformed node spans", () => {
    const bad = [
      { start: -1, end: 4 },
      { start: 0, end: 5 },
      { start: 3, end: 2 },
      { start: 0.5, end: 4 },
      { start: 0, end: "4" },
      { start: 0, end: Number.NaN },
      { start: 0 },
      { start: 0, end: 4, extra: 1 },
      [0, 4],
      "0-4"
    ];
    for (const sourceSpan of bad) rejected(display({ nodes: [{ ...textNode(), sourceSpan }] }));
  });

  it("accepts empty and boundary node spans", () => {
    accepted(display({ nodes: [{ ...textNode(), sourceSpan: span(0, 0) }] }));
    accepted(display({ nodes: [{ ...textNode(), sourceSpan: span(4, 4) }] }));
    accepted(display({ nodes: [{ ...textNode(), sourceSpan: span(1, 3) }] }));
  });

  it("rejects a child span that falls outside its parent span", () => {
    const child = (s: number, e: number) => ({ ...textNode("child"), sourceSpan: span(s, e) });
    accepted(display({ nodes: [{ ...paragraph("p", [child(1, 3)]), sourceSpan: span(1, 3) }] }));
    rejected(display({ nodes: [{ ...paragraph("p", [child(0, 3)]), sourceSpan: span(1, 3) }] }));
    rejected(display({ nodes: [{ ...paragraph("p", [child(1, 4)]), sourceSpan: span(1, 3) }] }));
    rejected(display({ nodes: [paragraph("p", [paragraph("q", [child(0, 4)], 3)], 4)] }));
  });

  it("accepts a node span covering a whole surrogate pair", () => {
    accepted(display({ sourceText: "😀", nodes: [{ ...textNode("n", 2, "😀"), sourceSpan: span(0, 2) }] }));
  });

  it("rejects node span offsets that split a surrogate pair", () => {
    for (const sourceSpan of [span(1, 2), span(0, 1), span(1, 1)]) {
      rejected(display({ sourceText: "😀", nodes: [{ ...textNode("n", 2, "😀"), sourceSpan }] }));
    }
    rejected(display({ sourceText: "a😀b", nodes: [{ ...textNode("n", 4, "x"), sourceSpan: span(0, 2) }] }));
    accepted(display({ sourceText: "a😀b", nodes: [{ ...textNode("n", 4, "x"), sourceSpan: span(1, 3) }] }));
  });

  it("rejects target offsets that split a surrogate pair and accepts whole pairs", () => {
    const emoji = (patch: Json) => display({ sourceText: "😀", nodes: [], targets: [target(patch)] });
    accepted(emoji({ sourceStart: 0, sourceEnd: 2 }));
    rejected(emoji({ sourceStart: 1, sourceEnd: 2 }));
    rejected(emoji({ sourceStart: 0, sourceEnd: 1 }));
    rejected(emoji({ sourceStart: 1, sourceEnd: 1 }));
  });
});

describe("reply display decoder: target validation", () => {
  const withTarget = (patch: Json = {}) => display({ nodes: [], targets: [target(patch)] });

  it("accepts a well-formed target for every kind and action", () => {
    for (const kind of ["command", "code", "path"]) {
      for (const action of ["copy", "review"]) accepted(withTarget({ kind, action }));
    }
  });

  it("rejects an extra or missing target key", () => {
    rejected(withTarget({ literal: "injected" }));
    rejected(withTarget({ run: true }));
    for (const key of Object.keys(target())) {
      const bad = target();
      delete bad[key];
      rejected(display({ nodes: [], targets: [bad] }));
    }
  });

  it("rejects targets that are not objects", () => {
    for (const bad of [null, "t", 3, []]) rejected(display({ nodes: [], targets: [bad] }));
  });

  it("rejects a target whose group id differs from the display group id", () => {
    rejected(withTarget({ groupId: "other" }));
  });

  it("rejects an invalid target revision", () => {
    for (const targetRevision of [0, -1, 1.5, "1", null, Number.MAX_SAFE_INTEGER + 1]) rejected(withTarget({ targetRevision }));
    accepted(withTarget({ targetRevision: Number.MAX_SAFE_INTEGER }));
  });

  it("rejects an unknown target kind or action", () => {
    rejected(withTarget({ kind: "url" }));
    rejected(withTarget({ kind: "Command" }));
    rejected(withTarget({ action: "run" }));
    rejected(withTarget({ action: "execute" }));
    rejected(withTarget({ action: "open" }));
  });

  it("rejects out-of-range or inverted target spans", () => {
    for (const patch of [
      { sourceStart: -1 },
      { sourceEnd: 5 },
      { sourceStart: 3, sourceEnd: 2 },
      { sourceStart: 0.5 },
      { sourceEnd: "4" },
      { sourceStart: null }
    ]) {
      rejected(withTarget(patch));
    }
  });

  it("rejects invalid target ids", () => {
    for (const targetId of ["", 1, null, "a\0b", "x".repeat(129)]) rejected(withTarget({ targetId }));
  });

  it("rejects duplicate target ids", () => {
    rejected(display({ nodes: [], targets: [target(), target()] }));
    rejected(display({ nodes: [], targets: [target(), target({ sourceStart: 1, sourceEnd: 2 })] }));
    accepted(display({ nodes: [], targets: [target(), target({ targetId: "u" })] }));
  });

  it("bounds accessible and display labels in UTF-8 bytes", () => {
    for (const key of ["accessibleLabel", "displayLabel"]) {
      accepted(withTarget({ [key]: "é".repeat(128) }));
      rejected(withTarget({ [key]: "é".repeat(129) }));
      rejected(withTarget({ [key]: 5 }));
      rejected(withTarget({ [key]: "\ud800" }));
    }
  });

  it("rejects a target literal that contains NUL", () => {
    rejected(display({ sourceText: "a\0b", nodes: [], targets: [target({ sourceStart: 0, sourceEnd: 3 })] }));
    rejected(display({ sourceText: "a\0b", nodes: [], targets: [target({ sourceStart: 0, sourceEnd: 1 })] }));
  });

  it("limits Review and path literals to 32768 UTF-8 bytes", () => {
    const literal = (bytes: number) => "x".repeat(bytes);
    const big = (bytes: number, patch: Json) =>
      display({ sourceText: literal(bytes), nodes: [], targets: [target({ sourceStart: 0, sourceEnd: bytes, ...patch })] });
    accepted(big(32768, { kind: "command", action: "review" }));
    rejected(big(32769, { kind: "command", action: "review" }));
    rejected(big(32769, { kind: "code", action: "review" }));
    accepted(big(32768, { kind: "path", action: "copy" }));
    rejected(big(32769, { kind: "path", action: "copy" }));
    rejected(big(32769, { kind: "path", action: "review" }));
    // The limit is in UTF-8 bytes: 16385 two-byte characters are 32770 bytes.
    rejected(display({ sourceText: "é".repeat(16385), nodes: [], targets: [target({ kind: "path", sourceEnd: 16385 })] }));
    accepted(display({ sourceText: "é".repeat(16384), nodes: [], targets: [target({ kind: "path", sourceEnd: 16384 })] }));
  });

  it("does not apply the Review byte limit to non-path Copy targets", () => {
    const text = "x".repeat(40000);
    accepted(display({ sourceText: text, nodes: [], targets: [target({ kind: "command", action: "copy", sourceEnd: 40000 })] }));
    accepted(display({ sourceText: text, nodes: [], targets: [target({ kind: "code", action: "copy", sourceEnd: 40000 })] }));
  });

  it("rejects more than 2000 targets and accepts exactly 2000", () => {
    const make = (count: number) => Array.from({ length: count }, (_, i) => target({ targetId: "t" + i }));
    accepted(display({ nodes: [], targets: make(2000) }));
    rejected(display({ nodes: [], targets: make(2001) }));
  });
});

describe("reply display decoder: depth limit", () => {
  it("accepts nesting down to depth 32", () => {
    accepted(display({ nodes: [nest(31, [textNode("leaf")])] }));
  });

  it("rejects a node at depth 33", () => {
    rejected(display({ nodes: [nest(33, [textNode("leaf")])] }));
    rejected(display({ nodes: [nest(32, [textNode("leaf")])] }));
  });

  it("accepts an empty child list at depth 33 but no node there", () => {
    accepted(display({ nodes: [nest(32, [])] }));
    rejected(display({ nodes: [nest(33, [])] }));
  });

  it("applies the depth limit through link children as well", () => {
    const deep = nest(31, [link({ nodeId: "lk", children: [textNode("leaf")] })]);
    rejected(display({ nodes: [deep] }));
    const ok = nest(30, [link({ nodeId: "lk", children: [textNode("leaf")] })]);
    accepted(display({ nodes: [ok] }));
  });
});

describe("reply display decoder: links are inert data", () => {
  const withHref = (href: unknown) => display({ nodes: [link({ href })] });

  it("accepts http and https links and a null href", () => {
    accepted(withHref("https://example.com/path?q=1#frag"));
    accepted(withHref("http://example.com/a"));
    accepted(withHref(null));
  });

  it("decodes an accepted link as unchanged inert data", () => {
    const value = display({ nodes: [link()] });
    assert.deepEqual(decode(value), { ok: true, value });
  });

  it("rejects executable and local-resource schemes", () => {
    for (const href of [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "data:text/plain,x",
      "file:///C:/x",
      "vscode://file/C:/x",
      "command:workbench.action.reloadWindow",
      "mailto:a@example.com",
      "ftp://example.com/x"
    ]) {
      rejected(withHref(href));
    }
  });

  it("rejects hrefs with credentials, NUL, empty or unparsable text, and non-strings", () => {
    for (const href of [
      "https://user:password@example.com",
      "https://user@example.com",
      "https://example.com/a\0b",
      "",
      "not a url",
      "/relative/path",
      undefined,
      7,
      {}
    ]) {
      rejected(withHref(href));
    }
  });

  it("bounds an href at 2048 UTF-8 bytes", () => {
    const prefix = "https://host/";
    accepted(withHref(prefix + "a".repeat(2048 - prefix.length)));
    rejected(withHref(prefix + "a".repeat(2049 - prefix.length)));
  });

  it("rejects executable or action fields on a link node", () => {
    for (const extra of [{ action: "open" }, { onClick: "run()" }, { command: "x" }, { target: "_blank" }, { url: "https://a" }]) {
      rejected(display({ nodes: [link(extra)] }));
    }
  });

  it("rejects a link without an href key", () => {
    const node = link();
    delete node.href;
    rejected(display({ nodes: [node] }));
  });

  it("keeps image placeholders free of resource fields", () => {
    rejected(display({ nodes: [{ kind: "imagePlaceholder", nodeId: "i", sourceSpan: span(0, 4), alt: "a", href: "https://a" }] }));
  });
});

describe("reply display decoder: code nodes and copy literals", () => {
  const sourceText = "echo safe";
  const copyTarget = (patch: Json = {}) => target({ targetId: "t", sourceStart: 0, sourceEnd: 9, ...patch });
  const codeNode = (patch: Json = {}) => code({ sourceSpan: span(0, 9), text: "echo safe", language: "sh", targetId: "t", ...patch });
  const build = (nodePatch: Json = {}, targetPatch: Json = {}, text = sourceText) =>
    display({ sourceText: text, nodes: [codeNode(nodePatch)], targets: [copyTarget(targetPatch)] });

  it("accepts a code node whose text is exactly the Copy literal", () => {
    accepted(build());
  });

  it("rejects code display that disagrees with the exact retained Copy literal", () => {
    rejected(build({ text: "echo something entirely different" }));
    rejected(build({ text: "echo safe " }));
    rejected(build({ text: "echo" }));
  });

  it("rejects an unrelated slice substituted for a Copy target inside a broader node span", () => {
    const text = "echo safe\necho other";
    rejected(build({ sourceSpan: span(0, 20), text: "echo other" }, {}, text));
    accepted(build({ sourceSpan: span(0, 20), text: "echo safe" }, {}, text));
  });

  it("rejects a Copy literal whose retained display differs by trailing whitespace or line endings", () => {
    rejected(build({ sourceSpan: span(0, 10), text: "echo safe\n" }, {}, "echo safe\n"));
    rejected(build({ sourceSpan: span(0, 11), text: "echo safe\r\n" }, {}, "echo safe\r\n"));
  });

  it("rejects code text that is not within its own source span, with or without a target", () => {
    rejected(display({ sourceText, nodes: [code({ sourceSpan: span(0, 9), text: "injected", targetId: null })], targets: [] }));
    rejected(display({ sourceText, nodes: [code({ sourceSpan: span(0, 4), text: "safe", targetId: null })], targets: [] }));
    accepted(display({ sourceText, nodes: [code({ sourceSpan: span(0, 9), text: "echo safe", targetId: null })], targets: [] }));
    accepted(display({ sourceText, nodes: [code({ sourceSpan: span(5, 9), text: "safe", targetId: null })], targets: [] }));
  });

  it("rejects a code node that references a target that does not exist", () => {
    rejected(display({ sourceText, nodes: [codeNode({ targetId: "missing" })], targets: [] }));
    rejected(display({ sourceText, nodes: [codeNode({ targetId: "missing" })], targets: [copyTarget()] }));
  });

  it("rejects an invalid code target id value", () => {
    for (const targetId of ["", 1, "a\0b", "x".repeat(129)]) rejected(build({ targetId }));
  });

  it("rejects a code node whose source span does not contain the referenced target", () => {
    rejected(build({ sourceSpan: span(1, 9), text: "cho safe" }));
    rejected(build({ sourceSpan: span(0, 8), text: "echo saf" }));
    rejected(build({ sourceSpan: span(2, 4), text: "ho" }));
  });

  it("rejects extra, missing or mistyped code fields", () => {
    rejected(build({ extra: true }));
    rejected(build({ block: "yes" }));
    rejected(build({ text: 4 }));
    rejected(build({ language: 4 }));
    const missing = codeNode();
    delete missing.language;
    rejected(display({ sourceText, nodes: [missing], targets: [copyTarget()] }));
  });

  it("keeps raw retained display for Review targets inside a broader node span", () => {
    const raw = "`echo safe`";
    const reviewTarget = target({ targetId: "t", sourceStart: 1, sourceEnd: 10, action: "review" });
    const node = (text: string) => code({ sourceSpan: span(0, 11), text, targetId: "t" });
    accepted(display({ sourceText: raw, nodes: [node(raw)], targets: [reviewTarget] }));
    accepted(display({ sourceText: raw, nodes: [node("echo safe")], targets: [reviewTarget] }));
    rejected(display({ sourceText: raw, nodes: [node("injected")], targets: [reviewTarget] }));
  });

  it("does not require the code text to match a Review target literal exactly, only its own span", () => {
    // Review targets are display-only: the node may show the whole retained spelling.
    accepted(build({ text: "echo safe" }, { action: "review" }));
    rejected(build({ text: "not in source" }, { action: "review" }));
  });

  it("accepts a Copy target with a multi-byte literal that matches exactly", () => {
    const literal = "echo café 😀";
    accepted(
      display({
        sourceText: literal,
        nodes: [code({ sourceSpan: span(0, literal.length), text: literal, targetId: "t" })],
        targets: [target({ sourceStart: 0, sourceEnd: literal.length })]
      })
    );
    rejected(
      display({
        sourceText: literal,
        nodes: [code({ sourceSpan: span(0, literal.length), text: "echo cafe 😀", targetId: "t" })],
        targets: [target({ sourceStart: 0, sourceEnd: literal.length })]
      })
    );
  });
});
