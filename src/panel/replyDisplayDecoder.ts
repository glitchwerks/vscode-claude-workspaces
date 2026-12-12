import type { DecodeResult } from "./protocol";
import type { CompanionGroup } from "../companion/companionTypes";

/** Display limits shared with the saved-reply protocol; transfer and capture limits are gone with the legacy stack. */
const limits=Object.freeze({targets:2000,nodes:20000,reviewBytes:32768,idBytes:128,labelBytes:256,hrefBytes:2048,depth:32});
type Dictionary=Record<string,unknown>;
const encoder=new TextEncoder();
function record(value:unknown):value is Dictionary {return value!==null&&typeof value==="object"&&!Array.isArray(value);}
function exact(value:unknown,keys:readonly string[]):value is Dictionary {
  return record(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
}
function integer(value:unknown,min=0,max=Number.MAX_SAFE_INTEGER):value is number {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>=min&&value<=max;
}
function scalar(value:string):boolean {return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value);}
function bounded(value:unknown,max:number,min=0):value is string {
  return typeof value==="string"&&value.length<=max&&scalar(value)&&encoder.encode(value).length>=min&&encoder.encode(value).length<=max;
}
function opaque(value:unknown):value is string {return bounded(value,limits.idBytes,1)&&!value.includes("\0");}
function member(value:unknown,values:readonly unknown[]):boolean {return values.includes(value);}
function requireValid(valid:unknown):asserts valid {if(!valid)throw new Error("Invalid companion schema or content bounds.");}
function array(value:unknown,max:number):asserts value is unknown[] {
  requireValid(Array.isArray(value)&&value.length<=max);
  for(let i=0;i<value.length;i++)requireValid(Object.hasOwn(value,i));
}
/** Count exact JSON bytes incrementally; never allocate a second unbounded logical history. */
function serializedBound(value:unknown,max:number):void {
  let total=0;
  const add=(amount:number)=>{total+=amount;requireValid(total<=max);};
  const visit=(entry:unknown,depth:number):void=>{
    requireValid(depth<=96);
    if(entry===null||typeof entry==="boolean"||typeof entry==="number"||typeof entry==="string"){
      requireValid(typeof entry!=="number"||Number.isFinite(entry));
      add(encoder.encode(JSON.stringify(entry)).length);return;
    }
    requireValid(record(entry)||Array.isArray(entry));
    add(2);
    if(Array.isArray(entry))for(let i=0;i<entry.length;i++){if(i)add(1);visit(entry[i],depth+1);}
    else {let first=true;for(const [key,child] of Object.entries(entry)){if(!first)add(1);first=false;add(encoder.encode(JSON.stringify(key)).length+1);visit(child,depth+1);}}
  };
  visit(value,0);
}
function decode<T>(value:unknown,validate:(v:unknown)=>void):DecodeResult<T> {
  try {validate(value);return {ok:true,value:value as T};}
  catch {return {ok:false,error:"Invalid companion schema or content bounds."};}
}
interface Counts {nodes:number;targets:number;groups:Set<string>;nodeIds:Set<string>;targetIds:Set<string>;readonly minimumListStart:number}
function counts(minimumListStart=1):Counts {return {nodes:0,targets:0,groups:new Set(),nodeIds:new Set(),targetIds:new Set(),minimumListStart};}
function unique(value:unknown,seen:Set<string>):asserts value is string {requireValid(opaque(value)&&!seen.has(value));seen.add(value);}
/** UTF16 source offsets may not cut a Unicode scalar in half. */
function offset(value:number,text:string):boolean {return value===0||value===text.length||!(/[\uD800-\uDBFF]/.test(text[value-1]!)&&/[\uDC00-\uDFFF]/.test(text[value]!));}
function span(value:unknown,text:string,parent:{start:number;end:number}|null):value is {start:number;end:number} {
  return exact(value,["start","end"])&&integer(value.start,0,text.length)&&integer(value.end,value.start,text.length)&&offset(value.start,text)&&offset(value.end,text)&&
    (parent===null||(value.start>=parent.start&&value.end<=parent.end));
}
function allowedLink(value:unknown):boolean {
  if(value===null)return true;
  if(!bounded(value,limits.hrefBytes,1)||value.includes("\0"))return false;
  try{const url=new URL(value);return member(url.protocol,["http:","https:"])&&!url.username&&!url.password;}catch{return false;}
}
function nodes(value:unknown,sourceText:string,sourceBytes:number,state:Counts,depth:number,parent:{start:number;end:number}|null,targetSpans:Map<string,{start:number;end:number;copy:boolean}>):void {
  array(value,limits.nodes);requireValid(value.length===0||depth<=limits.depth);
  for(const node of value){
    requireValid(record(node));unique(node.nodeId,state.nodeIds);requireValid(++state.nodes<=limits.nodes);
    requireValid(node.sourceSpan===null?node.kind==="notice":span(node.sourceSpan,sourceText,parent));
    const keys=["kind","nodeId","sourceSpan"];
    const children=()=>nodes(node.children,sourceText,sourceBytes,state,depth+1,node.sourceSpan as {start:number;end:number},targetSpans);
    switch(node.kind){
      case "text":requireValid(exact(node,[...keys,"text"])&&bounded(node.text,sourceBytes));break;
      case "paragraph":case "emphasis":case "strong":case "blockquote":case "listItem":requireValid(exact(node,[...keys,"children"]));children();break;
      case "list":requireValid(exact(node,[...keys,"children","ordered","startNumber"])&&typeof node.ordered==="boolean"&&(node.startNumber===null||integer(node.startNumber,state.minimumListStart)));children();break;
      case "heading":requireValid(exact(node,[...keys,"children","level"])&&integer(node.level,1,6));children();break;
      case "code":{requireValid(exact(node,[...keys,"text","language","block","targetId"])&&bounded(node.text,sourceBytes)&&
        (node.language===null||bounded(node.language,limits.labelBytes))&&typeof node.block==="boolean"&&(node.targetId===null||opaque(node.targetId)&&targetSpans.has(node.targetId)));
        // Code keeps a raw retained slice: inline delimiters and structural fence newlines
        // may surround it. Review may display that complete raw spelling, without parsing it again.
        requireValid(record(node.sourceSpan));
        const sourceSpan=node.sourceSpan as {start:number;end:number};
        requireValid(sourceText.slice(sourceSpan.start,sourceSpan.end).includes(node.text as string));
        if(node.targetId!==null){
          const target=targetSpans.get(node.targetId as string)!;
          requireValid(sourceSpan.start<=target.start&&sourceSpan.end>=target.end);
          if(target.copy)requireValid(node.text===sourceText.slice(target.start,target.end));
        }break;}
      case "softBreak":case "hardBreak":case "thematicBreak":requireValid(exact(node,keys));break;
      case "link":requireValid(exact(node,[...keys,"children","href"])&&allowedLink(node.href));children();break;
      case "imagePlaceholder":requireValid(exact(node,[...keys,"alt"])&&bounded(node.alt,limits.labelBytes));break;
      case "notice":requireValid(exact(node,[...keys,"reason","text"])&&member(node.reason,["GAP","HISTORY_EVICTED","CAPTURE_UNAVAILABLE","UNSUPPORTED_CONTENT","RENDER_LIMIT"])&&bounded(node.text,limits.labelBytes));break;
      default:requireValid(false);
    }
  }
}
function validateDisplay(value:Dictionary,state:Counts,sourceBytes:number):void {
  unique(value.groupId,state.groups);
  requireValid(bounded(value.sourceText,sourceBytes));
  array(value.targets,limits.targets);
  const localTargets=new Map<string,{start:number;end:number;copy:boolean}>();
  for(const target of value.targets){
    requireValid(exact(target,["targetId","targetRevision","groupId","sourceStart","sourceEnd","kind","action","accessibleLabel","displayLabel"]));
    unique(target.targetId,state.targetIds);requireValid(++state.targets<=limits.targets);
    requireValid(integer(target.targetRevision,1)&&target.groupId===value.groupId&&span({start:target.sourceStart,end:target.sourceEnd},value.sourceText,null)&&
      member(target.kind,["command","code","path"])&&member(target.action,["copy","review"])&&
      bounded(target.accessibleLabel,limits.labelBytes)&&bounded(target.displayLabel,limits.labelBytes));
    localTargets.set(target.targetId,{start:target.sourceStart as number,end:target.sourceEnd as number,copy:target.action==="copy"});
    const literal=value.sourceText.slice(target.sourceStart as number,target.sourceEnd as number);
    requireValid(!literal.includes("\0")&&(target.kind!=="path"&&target.action!=="review"||bounded(literal,limits.reviewBytes)));
  }
  nodes(value.nodes,value.sourceText,sourceBytes,state,1,null,localTargets);
}
/** Validate the display-only shape without assigning capture provenance or authority. */
export function decodeCompanionDisplay(value:unknown,sourceBytes:number,displayBytes:number):DecodeResult<Pick<CompanionGroup,"groupId"|"sourceText"|"nodes"|"targets">> {
  return decode(value,v=>{
    requireValid(exact(v,["groupId","sourceText","nodes","targets"]));
    validateDisplay(v,counts(0),sourceBytes);
    requireValid(!(v.sourceText as string).includes("\0"));
    serializedBound(v,displayBytes);
  });
}
