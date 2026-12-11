/** Immutable managed-session identity and the closed display records shared by saved-reply extraction and rendering. */
export interface ManagedCaptureIdentity {
  readonly sessionId: string;
  readonly claudeSessionId: string;
  readonly generation: string;
}
/** Extraction bounds; only the limits consumed by `companionContent` remain. */
export const captureLimits = Object.freeze({
  sourceBytes:1048576, outputBytes:262144, sessionNodes:20000, sessionTargets:2000
});

/** Local extraction spans never identify a retained model revision. */
export interface CompanionSourceSpan { readonly start:number; readonly end:number }
export type CompanionContentNotice = "UNSUPPORTED_CONTENT"|"RENDER_LIMIT";
/** Closed pre-identity VW node shapes; the model replaces local targetIndex with targetId. */
export type CompanionContentNode = {readonly sourceSpan:CompanionSourceSpan|null} & (
  {readonly kind:"text";readonly text:string} |
  {readonly kind:"paragraph"|"emphasis"|"strong"|"blockquote"|"listItem";readonly children:readonly CompanionContentNode[]} |
  {readonly kind:"list";readonly children:readonly CompanionContentNode[];readonly ordered:boolean;readonly startNumber:number|null} |
  {readonly kind:"heading";readonly level:number;readonly children:readonly CompanionContentNode[]} |
  {readonly kind:"code";readonly text:string;readonly language:string|null;readonly block:boolean;readonly targetIndex:number|null} |
  {readonly kind:"softBreak"|"hardBreak"|"thematicBreak"} |
  {readonly kind:"link";readonly children:readonly CompanionContentNode[];readonly href:string|null} |
  {readonly kind:"imagePlaceholder";readonly alt:string} |
  {readonly kind:"notice";readonly reason:CompanionContentNotice;readonly text:string}
);
/** Host-local literal value; never serialize this as a VW target descriptor. */
export interface CompanionLiteralCandidate {
  readonly sourceStart:number;readonly sourceEnd:number;readonly literal:string;readonly utf8Bytes:number;
  readonly kind:"command"|"code"|"path";readonly action:"copy"|"review";
  readonly provenanceStatus:"suggested"|"example"|"code"|"none";
  readonly displayLabel:string;readonly accessibleLabel:string;
}
export interface CompanionExtractedContent {
  /** Bytes of returned sourceText only; rejected input is not retained. */
  readonly sourceText:string;readonly sourceBytes:number;readonly derivedBytes:number;
  /** derivedBytes conservatively counts serialized nodes and literal candidates, including labels. */
  readonly nodes:readonly CompanionContentNode[];readonly targets:readonly CompanionLiteralCandidate[];
  readonly unavailableReason:null|"SOURCE_TOO_LARGE"|"INVALID_SOURCE"|"UNSUPPORTED_CONTENT"|"RENDER_LIMIT"|"CANDIDATE_TOO_LARGE";
}

/** Host-issued closed VW records; native IDs, evidence and literal values stay private. */
export type CompanionProvenance = "none"|"suggested"|"example"|"code"|"pending"|"completed"|"backgrounded"|"interrupted"|"denied"|"tool-error"|"unknown"|"notice";
export interface CompanionTarget {
  readonly targetId:string;readonly targetRevision:number;readonly groupId:string;
  readonly sourceStart:number;readonly sourceEnd:number;readonly kind:"command"|"code"|"path";
  readonly action:"copy"|"review";readonly accessibleLabel:string;readonly displayLabel:string;
}
export type CompanionNode = {readonly nodeId:string;readonly sourceSpan:CompanionSourceSpan|null} & (
  {readonly kind:"text";readonly text:string} |
  {readonly kind:"paragraph"|"emphasis"|"strong"|"blockquote"|"listItem";readonly children:readonly CompanionNode[]} |
  {readonly kind:"list";readonly children:readonly CompanionNode[];readonly ordered:boolean;readonly startNumber:number|null} |
  {readonly kind:"heading";readonly level:number;readonly children:readonly CompanionNode[]} |
  {readonly kind:"code";readonly text:string;readonly language:string|null;readonly block:boolean;readonly targetId:string|null} |
  {readonly kind:"softBreak"|"hardBreak"|"thematicBreak"} |
  {readonly kind:"link";readonly children:readonly CompanionNode[];readonly href:string|null} |
  {readonly kind:"imagePlaceholder";readonly alt:string} |
  {readonly kind:"notice";readonly reason:CompanionContentNotice|"GAP"|"HISTORY_EVICTED"|"CAPTURE_UNAVAILABLE";readonly text:string}
);
export interface CompanionGroup {
  readonly groupId:string;readonly captureEpoch:string|null;readonly sourceRevision:number;
  readonly speaker:"assistant"|"tool"|"notice";readonly sourceText:string;readonly nodes:readonly CompanionNode[];
  readonly targets:readonly CompanionTarget[];readonly provenanceStatus:CompanionProvenance;readonly statusLabel:string|null;
}
