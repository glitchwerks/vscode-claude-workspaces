import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ComposerController, type ComposerSessionContext } from "../../src/composer/composerController";
import { ComposerStore } from "../../src/composer/composerStore";
import { createComposerView } from "../../src/panel/webview/composer/view";
import type { ComposerEditor, ComposerEditorOptions } from "../../src/panel/webview/composer/editor";
import type { ComposerHostMessage, ComposerWebviewMessage } from "../../src/panel/composerProtocol";
import type { DraftState } from "../../src/composer/composerTypes";
import type { ComposerReferenceContext } from "../../src/panel/webview/composer/referenceDecorations";
import { composerFirstUuid as id, composerSecondUuid as second, composerSession, ComposerMemento } from "../support/composerHarness";

const target={sessionId:"pty-one",claudeSessionId:id,generation:second};
const hydration:Extract<ComposerHostMessage,{type:"composerHydrate"}>={type:"composerHydrate",capability:{status:"available",target},session:composerSession(),visible:true,layout:{splitRatio:0.4},favorites:[],canSubmit:true};
function harness(initial=hydration,newRequestId:()=>string=()=>second,requestVisibility?:(visible:boolean)=>void){
  const dom=new JSDOM('<div id="parent"></div><button id="terminal">Terminal</button>');const document=dom.window.document;
  const messages:ComposerWebviewMessage[]=[];const links:string[]=[];let options!:ComposerEditorOptions;let draft!:DraftState;let composing=false;let completing=false;let commands=0;
  const input=document.createElement("textarea");
  const contexts:ComposerReferenceContext[]=[];
  const editor:ComposerEditor={isCompleting:()=>completing,setReferenceContext:context=>contexts.push(context),setDraft:(value)=>{draft=value;input.value=value.text;},getDraft:()=>draft,focus:()=>input.focus(),isComposing:()=>composing,
    find:()=>{commands++;},replace:()=>{commands++;},undo:()=>{commands++;},redo:()=>{commands++;},dispose:()=>input.remove()};
  const parent=document.querySelector<HTMLElement>("#parent")!;
  const divider=document.createElement("div");
  const hosted=requestVisibility===undefined?undefined:{
    layoutHost:parent, divider, requestVisibility,
    activePane:()=>parent.querySelector<HTMLElement>("section.test-bottom-pane:not([hidden])") ?? undefined
  };
  if(hosted)parent.append(divider);
  const view=createComposerView({parent,documentId:id,postMessage:m=>messages.push(m),focusTerminal:()=>document.querySelector<HTMLButtonElement>("#terminal")!.focus(),
    createEditor:o=>{options=o;draft=o.initialDraft;o.parent.append(input);return editor;},newRequestId,openExternal:(_target,uri)=>links.push(uri),...{hosted}});
  view.hydrate(initial);
  return {dom,document,parent,input,view,messages,editor,links,contexts,
    fileReference:(from:number,to:number)=>(Reflect.get(options,"onFileReference") as ((from:number,to:number)=>void)|undefined)?.(from,to),setComposing:(value:boolean)=>{composing=value;},setCompleting:(value:boolean)=>{completing=value;},edit:(text:string,revision:number)=>{draft={revision,text,selection:{anchor:0,head:text.length}};input.value=text;options.onChange(draft);},get commands(){return commands;}};
}
function catalogClock(h:ReturnType<typeof harness>){
  let id=0;const pending=new Map<number,{callback:()=>void;delay:number}>();
  h.dom.window.setTimeout=((callback:()=>void,delay=0)=>{pending.set(++id,{callback,delay});return id;}) as typeof h.dom.window.setTimeout;
  h.dom.window.clearTimeout=(timer:number|undefined)=>{if(timer!==undefined)pending.delete(timer);};
  return {pending,next(){const entry=pending.entries().next().value;assert.ok(entry,"Expected a scheduled discovery retry");pending.delete(entry[0]);return entry[1];}};
}
function dragHarness(h:ReturnType<typeof harness>){
  const divider=h.parent.querySelector<HTMLElement>('[role="separator"]')!;
  h.parent.getBoundingClientRect=()=>({top:0,bottom:500,height:500,left:0,right:500,width:500,x:0,y:0,toJSON:()=>({})});
  let frameId=0;const frames=new Map<number,FrameRequestCallback>();const captured=new Set<number>();
  h.dom.window.requestAnimationFrame=callback=>{frames.set(++frameId,callback);return frameId;};
  h.dom.window.cancelAnimationFrame=id=>{frames.delete(id);};
  divider.setPointerCapture=id=>{captured.add(id);};divider.hasPointerCapture=id=>captured.has(id);divider.releasePointerCapture=id=>{captured.delete(id);};
  return {divider,frames,captured,frame(){const callbacks=[...frames.values()];frames.clear();callbacks.forEach(callback=>callback(0));},
    pointer(type:string,clientY:number,pointerId=1,button=0){const event=new h.dom.window.MouseEvent(type,{clientY,button,bubbles:true,cancelable:true});Object.defineProperty(event,"pointerId",{value:pointerId});divider.dispatchEvent(event);},
    ratio:()=>Number(h.parent.style.getPropertyValue("--composer-ratio")),writes:()=>h.messages.filter((m):m is Extract<ComposerWebviewMessage,{type:"composerLayoutChanged"}>=>m.type==="composerLayoutChanged")};
}

describe("embedded composer view",()=>{
  it("keeps secondary composer tools in More and restores focus on Escape",()=>{
    const h=harness(hydration,()=>second,()=>{});
    try{
      const more=h.parent.querySelector<HTMLDetailsElement>(".composer-more");
      assert.ok(more);
      assert.equal(more.open,false);
      const summary=more.querySelector("summary")!;
      const find=more.querySelector<HTMLButtonElement>('[data-composer="find"]')!;
      summary.click();
      assert.equal(more.open,true);
      find.focus();
      for (const composition of [{isComposing:true}, {keyCode:229}]) {
        const imeEscape=new h.dom.window.KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true,...composition});
        find.dispatchEvent(imeEscape);
        assert.equal(imeEscape.defaultPrevented,false);
        assert.equal(more.open,true);
        assert.equal(h.document.activeElement,find);
      }
      const escape=new h.dom.window.KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true});
      find.dispatchEvent(escape);
      assert.equal(escape.defaultPrevented,true);
      assert.equal(more.open,false);
      assert.equal(h.document.activeElement,summary);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("hydrates a hosted draft without reopening its pane",()=>{
    const intents:boolean[]=[];
    const h=harness(hydration,()=>second,visible=>intents.push(visible));
    try{
      const panel=h.parent.querySelector<HTMLElement>(".composer-pane")!;
      assert.equal(panel.hidden,true);
      const present=Reflect.get(h.view,"setPanelVisible");
      assert.ok(typeof present==="function");
      present(true,{focus:true,notifyHost:false});
      assert.equal(h.document.activeElement,h.input);
      h.edit("Retain this draft",2);
      h.parent.querySelector<HTMLButtonElement>('[data-composer="hide"]')!.click();
      assert.deepEqual(intents,[false]);
      present(false,{focus:false,notifyHost:true});
      h.view.hydrate(hydration);
      assert.equal(panel.hidden,true);
      assert.equal(h.input.value,"Retain this draft");
      assert.deepEqual(h.messages.filter(message=>message.type==="composerVisibilityChanged"),[
        {type:"composerVisibilityChanged",documentId:id,visible:false}
      ]);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("requests native draft import when expanding without moving editor focus",()=>{
    const h=harness();try{
      h.input.focus();h.messages.length=0;const expand=h.parent.querySelector<HTMLButtonElement>('[data-composer="expand"]')!;
      expand.click();assert.equal(h.messages.filter(m=>m.type==="composerVisibilityChanged" && m.visible).length,1);assert.equal(h.document.activeElement,h.input);
      expand.click();assert.equal(h.messages.filter(m=>m.type==="composerVisibilityChanged" && m.visible).length,1);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("shows native transfer outcomes only for the current draft and session",()=>{
    const h=harness();try{
      h.view.handleHostMessage({type:"composerImportStatus",target,revision:1,status:"retained"});assert.match(h.parent.textContent??"",/terminal still has input/);
      h.view.handleHostMessage({type:"composerImportStatus",target,revision:0,status:"moved"});assert.doesNotMatch(h.parent.textContent??"",/Moved Claude input/);
      h.view.handleHostMessage({type:"composerImportStatus",target:{...target,generation:id},revision:1,status:"moved"});assert.doesNotMatch(h.parent.textContent??"",/Moved Claude input/);
      h.view.handleHostMessage({type:"composerImportStatus",target,revision:1,status:"moved"});assert.match(h.parent.textContent??"",/Moved Claude input/);
      h.view.handleHostMessage({type:"composerImportStatus",target,revision:1,status:"unsaved"});assert.match(h.parent.textContent??"",/could not be saved/);
      h.view.handleHostMessage({type:"composerImportStatus",target,revision:1,status:"incomplete"});
      assert.match(h.parent.textContent ?? "", /Claude kept the original paste/);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("returns focus to Claude when the native toggle hides an editor while focus is outside its pane",()=>{
    const h=harness();try{
      h.input.focus();h.input.blur();
      h.view.handleHostMessage({type:"composerAction",documentId:id,action:"toggle"});
      assert.equal(h.parent.querySelector<HTMLElement>(".composer-pane")!.hidden,true);
      assert.equal(h.document.activeElement,h.document.querySelector("#terminal"));
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("coalesces pointer moves into one precise frame and saves only the final split",()=>{
    const h=harness();const d=dragHarness(h);try{
      h.input.focus();const draft=h.editor.getDraft();
      d.pointer("pointerdown",300);d.pointer("pointermove",299);d.pointer("pointermove",298);d.pointer("pointermove",297);
      assert.equal(d.frames.size,1);assert.equal(d.ratio(),0.4);assert.equal(d.writes().length,0);
      d.frame();assert.ok(Math.abs(d.ratio()-0.406)<1e-10);assert.equal(d.writes().length,0);
      d.pointer("pointerup",297);assert.equal(d.writes().length,1);assert.equal(d.writes()[0]?.splitRatio,d.ratio());
      assert.equal(d.frames.size,0);assert.equal(d.captured.size,0);assert.deepEqual(h.editor.getDraft(),draft);assert.equal(h.document.activeElement,h.input);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("flushes a release before the scheduled frame and ignores unrelated pointer movement",()=>{
    const h=harness();const d=dragHarness(h);try{
      d.pointer("pointerdown",300);d.pointer("pointermove",100,2);assert.equal(d.frames.size,0);
      d.pointer("pointermove",299);d.pointer("pointerup",299);assert.ok(Math.abs(d.ratio()-0.402)<1e-10);
      assert.equal(d.frames.size,0);assert.equal(d.writes().length,1);d.frame();assert.equal(d.writes().length,1);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("does not let old layout success/error replies rewind a newer drag or settled intent",()=>{
    let next=0;const h=harness(hydration,()=>`${String(++next).padStart(8,"0")}-1111-4111-8111-111111111111`);const d=dragHarness(h);
    try{
      d.pointer("pointerdown",300);d.pointer("pointermove",290);d.pointer("pointerup",290);const old=d.writes()[0]!;
      d.pointer("pointerdown",290);d.pointer("pointermove",280);d.frame();const current=d.ratio();
      h.view.handleHostMessage({type:"composerLayoutStatus",documentId:id,requestId:old.requestId,layout:{splitRatio:old.splitRatio},status:"saved"});assert.equal(d.ratio(),current);
      d.pointer("pointerup",280);const latest=d.writes()[1]!;assert.notEqual(latest.requestId,old.requestId);
      h.view.handleHostMessage({type:"composerLayoutStatus",documentId:id,requestId:old.requestId,layout:{splitRatio:0.4},status:"error"});
      assert.equal(d.ratio(),current);assert.doesNotMatch(h.parent.textContent??"",/split.*not saved/i);
      h.view.handleHostMessage({type:"composerLayoutStatus",documentId:id,requestId:latest.requestId,layout:{splitRatio:current},status:"saved"});assert.equal(d.ratio(),current);
      h.view.handleHostMessage({type:"composerLayoutStatus",documentId:id,requestId:old.requestId,layout:{splitRatio:0.4},status:"saved"});assert.equal(d.ratio(),current);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("keeps local layout through hydration until its final save settles",()=>{
    const h=harness();const d=dragHarness(h);try{
      d.pointer("pointerdown",300);d.pointer("pointermove",290);d.frame();const ratio=d.ratio();
      h.view.hydrate({...hydration,layout:{splitRatio:0.3}});assert.equal(d.ratio(),ratio);
      d.pointer("pointerup",290);h.view.hydrate({...hydration,layout:{splitRatio:0.35}});assert.equal(d.ratio(),ratio);
      h.view.handleHostMessage({type:"composerLayoutStatus",documentId:id,requestId:d.writes()[0]!.requestId,layout:{splitRatio:ratio},status:"saved"});
      h.view.hydrate({...hydration,layout:{splitRatio:0.6}});assert.equal(d.ratio(),0.6);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  for(const ending of ["pointercancel","lostpointercapture","blur"]){
    it(`flushes and saves the final pointer ratio on ${ending}`,()=>{
      const h=harness();const d=dragHarness(h);try{
        d.pointer("pointerdown",300);d.pointer("pointermove",285);
        if(ending==="blur")h.dom.window.dispatchEvent(new h.dom.window.Event("blur"));else d.pointer(ending,285);
        assert.ok(Math.abs(d.ratio()-0.43)<1e-10);assert.equal(d.writes().length,1);assert.equal(d.frames.size,0);
        d.pointer("pointermove",100);assert.ok(Math.abs(d.ratio()-0.43)<1e-10);
      }finally{h.view.dispose();h.dom.window.close();}
    });
  }
  it("cancels pending drag work on disposal without sending a late layout",()=>{
    const h=harness();const d=dragHarness(h);d.pointer("pointerdown",300);d.pointer("pointermove",299);
    h.view.dispose();assert.equal(d.frames.size,0);const count=h.messages.length;d.frame();assert.equal(h.messages.length,count);h.dom.window.close();
  });
  it("preserves the grab offset, ignores secondary pointers and retains keyboard steps and bounds",()=>{
    const h=harness();const d=dragHarness(h);try{
      d.pointer("pointerdown",303,1,2);d.pointer("pointermove",200);assert.equal(d.frames.size,0);assert.equal(d.writes().length,0);
      d.pointer("pointerdown",303);d.pointer("pointermove",302);d.frame();assert.ok(Math.abs(d.ratio()-0.402)<1e-10);
      d.pointer("pointerdown",200,2);d.pointer("pointermove",100,2);assert.equal(d.frames.size,0);d.pointer("pointerup",302);
      d.divider.dispatchEvent(new h.dom.window.KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true,cancelable:true}));assert.ok(Math.abs(d.ratio()-0.352)<1e-10);
      for(const [key,ratio] of [["Home",0.15],["End",0.75]] as const){d.divider.dispatchEvent(new h.dom.window.KeyboardEvent("keydown",{key,bubbles:true,cancelable:true}));assert.equal(d.ratio(),ratio);}
      const count=d.writes().length;d.divider.dispatchEvent(new h.dom.window.KeyboardEvent("keydown",{key:"End",bubbles:true,cancelable:true}));assert.equal(d.writes().length,count);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("anchors dragging to the visible pane when its minimum height exceeds the saved ratio",()=>{
    const h=harness({...hydration,layout:{splitRatio:0.15}});const d=dragHarness(h);try{
      h.parent.querySelector<HTMLElement>(".composer-pane")!.getBoundingClientRect=()=>({top:360,bottom:500,height:140,left:0,right:500,width:500,x:0,y:360,toJSON:()=>({})});
      d.pointer("pointerdown",358);d.pointer("pointermove",338);d.frame();
      assert.ok(Math.abs(d.ratio()-0.32)<1e-10,"A 20px upward move must grow the visible 140px pane to 160px");
      d.pointer("pointerup",338);assert.ok(Math.abs(d.writes()[0]!.splitRatio-0.32)<1e-10);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("anchors hosted dragging to Reply Capture while the Prompt editor is hidden",()=>{
    const h=harness({...hydration,layout:{splitRatio:0.15}},()=>second,()=>{});
    const d=dragHarness(h);
    try {
      const prompt=h.document.createElement("section");
      const reply=h.document.createElement("section");
      reply.className="test-bottom-pane";
      prompt.hidden=true;
      d.divider.after(prompt,reply);
      reply.getBoundingClientRect=()=>({top:360,bottom:500,height:140,left:0,right:500,width:500,x:0,y:360,toJSON:()=>({})});
      d.pointer("pointerdown",358);d.pointer("pointermove",338);d.pointer("pointerup",338);
      assert.ok(Math.abs(d.writes()[0]!.splitRatio-0.32)<1e-10,"A 20px upward move grows the visible Reply Capture pane to 160px");
    } finally {h.view.dispose();h.dom.window.close();}
  });
  it("returns an expanded drag to the normal split bounds",()=>{
    const h=harness();const d=dragHarness(h);try{
      const expand=h.parent.querySelector<HTMLButtonElement>('[data-composer="expand"]')!;expand.click();
      h.parent.querySelector<HTMLElement>(".composer-pane")!.getBoundingClientRect=()=>({top:50,bottom:500,height:450,left:0,right:500,width:500,x:0,y:50,toJSON:()=>({})});
      d.pointer("pointerdown",48);d.pointer("pointermove",68);d.pointer("pointerup",68);
      assert.equal(d.ratio(),0.75);assert.equal(expand.textContent,"Expand");assert.equal(d.writes().length,1);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("reports terminal focus even when the session has no composer identity",()=>{
    const h=harness();try{
      h.view.hydrate({type:"composerHydrate",capability:{status:"unavailable",sessionId:"legacy",generation:second,reason:"unsupported-identity"},visible:true,layout:{splitRatio:0.4},favorites:[],canSubmit:false});
      h.document.querySelector<HTMLButtonElement>("#terminal")!.focus();
      const message=h.messages.filter(m=>m.type==="composerFocusChanged").at(-1);
      assert.deepEqual(message,{type:"composerFocusChanged",documentId:id,focused:false,pickerFocused:false,viewFocused:true});
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("tracks whole-webview focus and clears native shortcut scope on window blur",async()=>{
    const h=harness();
    const latest=()=>h.messages.filter(m=>m.type==="composerFocusChanged").at(-1) as {focused:boolean;viewFocused?:boolean}|undefined;
    try{
      h.input.focus();assert.equal(latest()?.focused,true);assert.equal(latest()?.viewFocused,true);
      h.document.querySelector<HTMLButtonElement>("#terminal")!.focus();await Promise.resolve();
      assert.equal(latest()?.focused,false);assert.equal(latest()?.viewFocused,true);
      h.dom.window.dispatchEvent(new h.dom.window.Event("blur"));
      assert.equal(latest()?.focused,false);assert.equal(latest()?.viewFocused,false);
      h.dom.window.dispatchEvent(new h.dom.window.Event("focus"));await Promise.resolve();
      assert.equal(latest()?.viewFocused,true);
      h.view.dispose();const count=h.messages.length;
      h.dom.window.dispatchEvent(new h.dom.window.Event("blur"));h.input.focus();
      assert.equal(h.messages.length,count);
    }finally{h.dom.window.close();}
  });
  it("recovers a cold-start catalog without opening the browser or sending the draft",()=>{
    const h=harness();const clock=catalogClock(h);
    try{
      h.input.focus();h.edit("/con",2);const draft=h.editor.getDraft();
      h.view.handleHostMessage({type:"composerCatalog",target,requestId:second,status:"unavailable",commands:[]});
      h.view.hydrate({...hydration,session:{...hydration.session,draft}});
      assert.equal(h.messages.filter(m=>m.type==="composerRequestCatalog").length,1);
      const retry=clock.next();assert.ok(retry.delay>0);retry.callback();
      assert.equal(h.messages.filter(m=>m.type==="composerRequestCatalog").length,2);
      h.view.handleHostMessage({type:"composerCatalog",target,requestId:second,status:"ready",commands:[{invocation:"/context",description:"Context",source:"builtin"}]});
      assert.equal(h.contexts.at(-1)?.commands?.[0]?.invocation,"/context");
      assert.equal(h.parent.querySelector<HTMLElement>(".composer-picker")!.hidden,true);
      assert.deepEqual(h.editor.getDraft(),draft);assert.equal(h.document.activeElement,h.input);
      assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,0);assert.equal(clock.pending.size,0);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("bounds unavailable-catalog retries and lets explicit Refresh start a new attempt",()=>{
    const h=harness();const clock=catalogClock(h);
    try{
      for(let attempt=1;attempt<=6;attempt++){
        h.view.handleHostMessage({type:"composerCatalog",target,requestId:second,status:"unavailable",commands:[]});
        if(attempt<6)clock.next().callback();
      }
      assert.equal(h.messages.filter(m=>m.type==="composerRequestCatalog").length,6);
      assert.equal(clock.pending.size,0);assert.match(h.parent.textContent??"",/Refresh/);
      h.parent.querySelector<HTMLButtonElement>('[data-composer="refreshCatalog"]')!.click();
      assert.equal(h.messages.filter(m=>m.type==="composerRequestCatalog").length,7);
      h.view.handleHostMessage({type:"composerCatalog",target,requestId:second,status:"unavailable",commands:[]});
      clock.next().callback();assert.equal(h.messages.filter(m=>m.type==="composerRequestCatalog").length,8);
      assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,0);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("cancels queued discovery for reset, session changes, unavailable bridges and disposal",()=>{
    for(const change of ["reset","session","unavailable","dispose"]){
      const h=harness();const clock=catalogClock(h);
      try{
        h.view.handleHostMessage({type:"composerCatalog",target,requestId:second,status:"unavailable",commands:[]});
        const retry=clock.next();
        if(change==="reset")h.view.handleHostMessage({type:"composerReset",documentId:id});
        else if(change==="session")h.view.hydrate({...hydration,capability:{status:"available",target:{...target,sessionId:"other",claudeSessionId:second}},session:composerSession(second)});
        else if(change==="unavailable")h.view.hydrate({...hydration,canSubmit:false});
        else h.view.dispose();
        const before=h.messages.filter(m=>m.type==="composerRequestCatalog").length;
        retry.callback();assert.equal(h.messages.filter(m=>m.type==="composerRequestCatalog").length,before,change);
      }finally{if(change!=="dispose")h.view.dispose();h.dom.window.close();}
    }
  });
  it("cancels a queued retry on manual Refresh and never overlaps catalog requests",()=>{
    const h=harness();const clock=catalogClock(h);
    try{
      const refresh=h.parent.querySelector<HTMLButtonElement>('[data-composer="refreshCatalog"]')!;
      refresh.click();assert.equal(h.messages.filter(m=>m.type==="composerRequestCatalog").length,1);
      h.view.handleHostMessage({type:"composerCatalog",target,requestId:second,status:"unavailable",commands:[]});
      const retry=clock.next();refresh.click();
      assert.equal(h.messages.filter(m=>m.type==="composerRequestCatalog").length,2);
      retry.callback();assert.equal(h.messages.filter(m=>m.type==="composerRequestCatalog").length,2);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("does not retry authenticated empty catalogs",()=>{
    const h=harness();const clock=catalogClock(h);
    try{
      h.view.handleHostMessage({type:"composerCatalog",target,requestId:second,status:"ready",commands:[]});
      assert.deepEqual(h.contexts.at(-1)?.commands,[]);assert.equal(clock.pending.size,0);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("ignores a delayed reply from an older discovery attempt in the same session",()=>{
    const requestIds=[id,second];const h=harness(hydration,()=>requestIds.shift()!);const clock=catalogClock(h);
    try{
      h.view.handleHostMessage({type:"composerCatalog",target,requestId:id,status:"unavailable",commands:[]});
      clock.next().callback();
      h.view.handleHostMessage({type:"composerCatalog",target,requestId:id,status:"ready",commands:[{invocation:"/stale",description:"Stale",source:"builtin"}]});
      assert.equal(h.contexts.at(-1)?.commands,undefined);assert.equal(h.parent.querySelectorAll("[data-invocation]").length,0);
      h.view.handleHostMessage({type:"composerCatalog",target,requestId:second,status:"ready",commands:[{invocation:"/context",description:"Context",source:"builtin"}]});
      assert.equal(h.contexts.at(-1)?.commands?.[0]?.invocation,"/context");assert.equal(clock.pending.size,0);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("defers automatic catalog discovery until provisional hydration becomes usable",()=>{
    const h=harness({...hydration,canSubmit:false});
    h.parent.querySelector<HTMLButtonElement>('[data-composer="commands"]')!.click();
    h.parent.querySelector<HTMLButtonElement>('[data-composer="refreshCatalog"]')!.click();
    h.view.hydrate({...hydration,canSubmit:false});
    assert.equal(h.messages.filter(m=>m.type==="composerRequestCatalog").length,0);
    h.view.hydrate(hydration);
    const catalog=h.messages.filter(m=>m.type==="composerRequestCatalog");
    assert.equal(catalog.length,1);assert.ok(catalog[0]?.type==="composerRequestCatalog");
    h.view.handleHostMessage({type:"composerCatalog",target,requestId:catalog[0].requestId,status:"ready",commands:[{invocation:"/review",description:"Review",source:"builtin"}]});
    assert.equal(h.contexts.at(-1)?.commands?.[0]?.invocation,"/review");
    h.view.hydrate(hydration);
    assert.equal(h.messages.filter(m=>m.type==="composerRequestCatalog").length,1);
  });
  it("keeps unsupported sessions editable and saved without automatic catalog attempts",()=>{
    const h=harness({...hydration,canSubmit:false});h.edit("legacy draft",2);
    h.view.hydrate({...hydration,canSubmit:false});
    assert.equal(h.editor.getDraft().text,"legacy draft");
    assert.equal(h.messages.filter(m=>m.type==="composerDraftChanged").length,1);
    assert.equal(h.messages.filter(m=>m.type==="composerRequestCatalog").length,0);
    assert.equal(h.parent.querySelector<HTMLButtonElement>('[data-composer="send"]')!.disabled,true);
  });
  it("does not issue extra catalog requests on background hydration and allows explicit refresh",()=>{
    const h=harness();h.view.handleHostMessage({type:"composerCatalog",target,requestId:second,status:"unavailable",commands:[]});
    h.view.hydrate(hydration);h.view.hydrate(hydration);
    assert.equal(h.messages.filter(m=>m.type==="composerRequestCatalog").length,1);
    h.parent.querySelector<HTMLButtonElement>('[data-composer="commands"]')!.click();
    h.parent.querySelector<HTMLButtonElement>('[data-composer="refreshCatalog"]')!.click();
    assert.equal(h.messages.filter(m=>m.type==="composerRequestCatalog").length,2);
  });
  it("never submits a prompt while a completion interaction is active",()=>{
    const h=harness();h.setCompleting(true);
    h.view.handleHostMessage({type:"composerAction",documentId:id,target,action:"submit"});
    h.parent.querySelector<HTMLButtonElement>('[data-composer="send"]')!.click();
    assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,0);
    h.setCompleting(false);h.view.handleHostMessage({type:"composerAction",documentId:id,target,action:"submit"});
    assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,1);
  });
  it("shares the active catalog with the editor while the browser is closed and ignores stale validation",()=>{
    const h=harness();
    const request=h.messages.find(m=>m.type==="composerRequestCatalog");assert.ok(request?.type==="composerRequestCatalog");
    h.view.handleHostMessage({type:"composerCatalog",target,requestId:request.requestId,status:"ready",commands:[{invocation:"/review",description:"Review",source:"builtin"}]});
    assert.equal(h.contexts.at(-1)?.commands?.[0]?.invocation,"/review");
    h.view.handleHostMessage({type:"composerReferenceValidation",documentId:id,target,requestId:second,revision:0,results:[{value:"gone.ts",status:"missing"}]});
    assert.deepEqual(h.contexts.at(-1)?.files,[]);
    h.view.hydrate({...hydration,capability:{status:"available",target:{...target,sessionId:"other",claudeSessionId:second}},session:composerSession(second)});
    assert.equal(h.contexts.at(-1)?.commands,undefined);
  });
  it("debounces explicit file validation and rejects results from an older edit",()=>{
    const h=harness();const callbacks:Array<()=>void>=[];
    h.dom.window.setTimeout=((callback:()=>void)=>{callbacks.push(callback);return callbacks.length;}) as typeof h.dom.window.setTimeout;
    h.edit('@"gone.ts"',2);assert.equal(h.messages.filter(m=>m.type==="composerValidateReferences").length,0);
    callbacks.at(-1)!();const request=h.messages.filter(m=>m.type==="composerValidateReferences").at(-1);assert.ok(request?.type==="composerValidateReferences");
    h.view.handleHostMessage({type:"composerReferenceValidation",documentId:id,target,requestId:request.requestId,revision:2,results:[{value:"gone.ts",status:"missing"}]});
    assert.equal(h.contexts.at(-1)?.files[0]?.status,"missing");h.edit('@"new.ts"',3);
    h.view.handleHostMessage({type:"composerReferenceValidation",documentId:id,target,requestId:request.requestId,revision:2,results:[{value:"gone.ts",status:"missing"}]});
    assert.deepEqual(h.contexts.at(-1)?.files,[]);
  });
  it("uses the shared button dimensions for composer toolbar and send actions",()=>{
    const h=harness();const style=h.document.createElement("style");
    style.textContent=readFileSync(resolve("src/panel/webview/styles.css"),"utf8")+readFileSync(resolve("src/panel/webview/composer/styles.css"),"utf8");h.document.head.append(style);
    const reference=h.document.createElement("button");reference.textContent="Existing action";h.document.body.append(reference);
    const expected=h.dom.window.getComputedStyle(reference);
    for(const selector of ['[data-composer="expand"]','[data-composer="send"]']){
      const actual=h.dom.window.getComputedStyle(h.parent.querySelector(selector)!);
      assert.equal(actual.borderRadius,expected.borderRadius);assert.equal(actual.paddingBlockStart,expected.paddingBlockStart);
      assert.equal(actual.lineHeight,expected.lineHeight);
    }
  });
  it("keeps complete long skill labels available for search, hover, focus and insertion",()=>{
    const h=harness();h.parent.querySelector<HTMLButtonElement>('[data-composer="commands"]')!.click();
    const invocation="/plugin:"+"long-name-".repeat(20)+"unique-tail";
    const description="Very long description ".repeat(40);
    h.view.handleHostMessage({type:"composerCatalog",target,requestId:second,status:"ready",commands:[{invocation,description,source:"plugin",plugin:"long-plugin"}]});
    const search=h.parent.querySelector<HTMLInputElement>(".composer-picker input")!;search.value="unique-tail";search.dispatchEvent(new h.dom.window.Event("input"));
    const choose=h.parent.querySelector<HTMLButtonElement>("[data-invocation]")!;
    assert.ok(choose.title.includes(invocation));assert.ok(choose.title.includes(description));
    const detail=h.document.getElementById(choose.getAttribute("aria-describedby")!);
    assert.equal(detail?.getAttribute("role"),"tooltip");assert.ok(detail?.textContent?.includes(description));
    Object.defineProperty(h.dom.window,"innerWidth",{value:260});Object.defineProperty(h.dom.window,"innerHeight",{value:720});
    choose.getBoundingClientRect=()=>({top:480,bottom:505,left:8,right:230,width:222,height:25,x:8,y:480,toJSON:()=>({})});
    choose.focus();assert.equal(h.document.activeElement,choose);
    assert.ok(Number.parseFloat(detail!.style.top)+Number.parseFloat(detail!.style.maxBlockSize)<480,"Tooltip must not cover its row or favorite");
    Object.defineProperty(h.dom.window,"innerWidth",{value:200});h.dom.window.dispatchEvent(new h.dom.window.Event("resize"));
    assert.ok(Number.parseFloat(detail!.style.inlineSize)<=184,"Open tooltip must track viewport resizing");
    choose.click();
    assert.equal(h.editor.getDraft().text,invocation+" first draft");assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,0);
  });
  it("reports actual focus for the new target after session hydration",()=>{
    const h=harness();h.input.focus();h.messages.length=0;
    const next={...target,sessionId:"pty-two",claudeSessionId:second};
    h.view.hydrate({...hydration,capability:{status:"available",target:next},session:composerSession(second)});
    const focus=h.messages.filter(message=>message.type==="composerFocusChanged").at(-1);
    assert.ok(focus);assert.deepEqual(focus.target,next);assert.equal(focus.focused,true);assert.equal(focus.pickerFocused,false);
  });
  it("sends once through the native command, suppresses repeat/IME and keeps Enter local",()=>{
    const h=harness();h.view.handleHostMessage({type:"composerAction",documentId:id,target,action:"submit"});
    h.view.handleHostMessage({type:"composerAction",documentId:id,target,action:"submit"});
    assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,1);
    h.view.handleHostMessage({type:"composerSubmitResult",target,result:{status:"rejected",submissionId:second,reason:"dialog"}});
    h.setComposing(true);h.view.handleHostMessage({type:"composerAction",documentId:id,target,action:"submit"});
    assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,1);
    const event=new h.dom.window.KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true});h.input.dispatchEvent(event);
    assert.equal(event.defaultPrevented,false);assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,1);
  });
  it("hides and shows without changing the draft, and rejects stale command documents",()=>{
    const h=harness();h.edit("keep me",2);
    h.view.handleHostMessage({type:"composerAction",documentId:second,action:"toggle"});assert.equal(h.parent.querySelector<HTMLElement>(".composer-pane")!.hidden,false);
    h.view.handleHostMessage({type:"composerAction",documentId:id,action:"toggle"});assert.equal(h.parent.querySelector<HTMLElement>(".composer-pane")!.hidden,true);
    h.view.handleHostMessage({type:"composerAction",documentId:id,action:"toggle"});assert.equal(h.editor.getDraft().text,"keep me");
  });
  it("leaves a visible Show prompt editor action while hidden",()=>{
    const h=harness();h.input.focus();h.view.handleHostMessage({type:"composerAction",documentId:id,action:"toggle"});
    const show=h.parent.querySelector<HTMLButtonElement>('[data-composer="show"]');assert.ok(show);assert.equal(show.hidden,false);
    assert.equal(h.document.activeElement?.id,"terminal");show.click();assert.equal(show.hidden,true);
    assert.equal(h.document.activeElement,h.input);assert.equal(h.editor.getDraft().text,"first draft");
  });
  it("does not pull focus or rebuild the editor for status and background messages",()=>{
    const h=harness();h.input.focus();h.view.handleHostMessage({type:"composerDraftStatus",target,revision:1,status:"saved"});
    assert.equal(h.document.activeElement,h.input);assert.equal(h.input.isConnected,true);
    h.document.querySelector<HTMLButtonElement>("#terminal")!.focus();h.view.hydrate(hydration);
    assert.equal(h.document.activeElement?.id,"terminal");
  });
  it("keeps an in-transit edit when a higher-revision draft is copied after clear", async () => {
    const h = harness();
    const store = new ComposerStore(new ComposerMemento());
    const source = composerSession(id, "previous conversation", 50);
    const current = { ...target, claudeSessionId: second, generation: id };
    const context: ComposerSessionContext = { ...current, rootId: source.rootId, rootPath: source.rootPath,
      displayName: source.displayName, canSubmit: false };
    const controller = new ComposerController({
      store,
      adapter: { listCommands: async () => [], submit: async () => { throw new Error("Unexpected native submit."); },
        disposeSession: async () => undefined },
      resolveSession: () => context,
      liveSessions: () => [context],
      documentId: () => id,
      emit: message => { if (message.type === "composerHydrate") h.view.hydrate(message); },
      validateRestore: async () => false,
      launchRestore: async () => undefined
    });
    try {
      await store.saveDraft(source);
      await controller.select(current.sessionId, current.generation, false);
      h.edit("typed before the host received this edit", 1);
      await controller.carryForwardDraft(source.claudeSessionId, context);

      assert.equal(h.editor.getDraft().text, "typed before the host received this edit");
      const changes = h.messages.filter(message => message.type === "composerDraftChanged");
      assert.deepEqual(changes.map(message => message.draft.revision), [1, 2]);
      const saves = changes.map(message => controller.updateDraft(message.target, message.draft));
      await controller.flush();
      assert.deepEqual(await Promise.all(saves), ["stale", "saved"]);
      assert.deepEqual(store.get(second)?.draft, changes.at(-1)?.draft);
      assert.deepEqual(store.getRecoverable(source.claudeSessionId), source);
    } finally {
      controller.dispose();
      store.dispose();
      h.view.dispose();
      h.dom.window.close();
    }
  });

  it("retains newer edits and rebases an equal-revision host clear conflict",()=>{
    const h=harness();h.edit("new local text",2);
    h.view.hydrate({...hydration,session:composerSession(id,"",2)});
    assert.equal(h.editor.getDraft().text,"new local text");assert.equal(h.editor.getDraft().revision,3);
    assert.ok(h.messages.some(m=>m.type==="composerDraftChanged" && m.draft.revision===3 && m.draft.text==="new local text"));
  });
  it("isolates stale targets and disables send for unsupported capability",()=>{
    const h=harness();h.view.hydrate({...hydration,canSubmit:false});
    h.view.handleHostMessage({type:"composerAction",documentId:id,target,action:"submit"});assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,0);
    assert.match(h.parent.textContent??"",/2\.1\.299/);
    h.view.hydrate({type:"composerHydrate",capability:{status:"unavailable",sessionId:"no-id",generation:second,reason:"unsupported-identity"},visible:true,layout:{splitRatio:0.4},favorites:[],canSubmit:false});
    h.view.handleHostMessage({type:"composerDraftStatus",target,revision:1,status:"saved"});
    assert.match(h.parent.textContent??"",/terminal/i);assert.equal(h.parent.querySelector<HTMLButtonElement>('[data-composer="send"]')!.disabled,true);
  });
  it("resizes with the keyboard, reports failed persistence and restores the normal split after expansion",()=>{
    const h=harness();const divider=h.parent.querySelector<HTMLElement>('[role="separator"]')!;
    divider.dispatchEvent(new h.dom.window.KeyboardEvent("keydown",{key:"ArrowUp",bubbles:true,cancelable:true}));
    const layout=h.messages.find(m=>m.type==="composerLayoutChanged");assert.ok(layout?.type==="composerLayoutChanged");assert.equal(layout.splitRatio,0.45);
    h.view.handleHostMessage({type:"composerLayoutStatus",documentId:id,requestId:second,layout:{splitRatio:0.4},status:"error"});assert.match(h.parent.textContent??"",/split.*not saved/i);
    const expand=h.parent.querySelector<HTMLButtonElement>('[data-composer="expand"]')!;
    assert.equal(expand.textContent,"Expand");expand.click();
    assert.equal(expand.textContent,"Collapse");assert.match(expand.title,/Collapse/);assert.equal(expand.getAttribute("aria-pressed"),"true");
    h.view.setVisible(false);h.view.setVisible(true);assert.equal(expand.textContent,"Collapse");expand.click();
    assert.equal(expand.textContent,"Expand");assert.match(expand.title,/Expand/);assert.equal(expand.getAttribute("aria-pressed"),"false");
    assert.equal(h.parent.style.getPropertyValue("--composer-ratio"),"0.4");
    h.view.hydrate({...hydration,layout:{splitRatio:0.6}});assert.equal(h.parent.style.getPropertyValue("--composer-ratio"),"0.6");
  });
  it("keeps unconfirmed delivery visible and does not change or retry the text",()=>{
    const h=harness();h.view.handleHostMessage({type:"composerSubmitResult",target,result:{status:"unconfirmed",submissionId:second}});
    assert.match(h.parent.textContent??"",/not confirmed/i);assert.equal(h.editor.getDraft().text,"first draft");
    assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,0);
  });
  it("does not let a held native send shortcut retry unconfirmed delivery",()=>{
    const h=harness();h.view.handleHostMessage({type:"composerAction",documentId:id,target,action:"submit"});
    h.view.handleHostMessage({type:"composerSubmitResult",target,result:{status:"unconfirmed",submissionId:second}});
    h.view.handleHostMessage({type:"composerAction",documentId:id,target,action:"submit"});
    assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,1);
    h.parent.querySelector<HTMLButtonElement>('[data-composer="send"]')!.click();
    assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,2);
  });
  it("routes writing commands without submitting and reports picker/editor focus",()=>{
    const h=harness();h.input.focus();
    for(const action of ["find","replace","undo","redo"] as const)h.view.handleHostMessage({type:"composerAction",documentId:id,target,action});
    assert.equal(h.commands,4);assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,0);
    assert.ok(h.messages.some(m=>m.type==="composerFocusChanged" && m.focused && !m.pickerFocused));
  });
  it("bounds pointer resizing and stops changing the split after the drag ends",()=>{
    const h=harness();const {pointer}=dragHarness(h);
    pointer("pointerdown",250);pointer("pointermove",-100);pointer("pointerup",-100);pointer("pointermove",490);
    const layouts=h.messages.filter(m=>m.type==="composerLayoutChanged");assert.equal(layouts.length,1);
    assert.equal(layouts[0]?.splitRatio,0.75);
  });
  it("searches namespaced skills/commands and inserts one at the beginning without sending",()=>{
    const h=harness();h.parent.querySelector<HTMLButtonElement>('[data-composer="commands"]')!.click();
    const request=h.messages.find(m=>m.type==="composerRequestCatalog");assert.ok(request?.type==="composerRequestCatalog");
    h.view.handleHostMessage({type:"composerCatalog",target,requestId:request.requestId,status:"ready",commands:[
      {invocation:"/one:review",description:"Review",source:"plugin",plugin:"one"},{invocation:"/two:review",description:"Review",source:"plugin",plugin:"two"}]});
    const search=h.parent.querySelector<HTMLInputElement>(".composer-picker input")!;search.value="two:";search.dispatchEvent(new h.dom.window.Event("input",{bubbles:true}));
    const rows=h.parent.querySelectorAll<HTMLButtonElement>("[data-invocation]");assert.equal(rows.length,1);rows[0]!.click();
    assert.equal(h.editor.getDraft().text,"/two:review first draft");assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,0);
    assert.equal(h.document.activeElement,h.input);
  });
  it("retains unavailable favorites, does not substitute names and keeps manual editing usable",()=>{
    const h=harness();h.view.hydrate({...hydration,favorites:["/missing:review"]});
    h.parent.querySelector<HTMLButtonElement>('[data-composer="commands"]')!.click();
    h.view.handleHostMessage({type:"composerCatalog",target,requestId:second,status:"unavailable",commands:[]});
    assert.match(h.parent.textContent??"",/missing:review.*unavailable/i);
    assert.equal(h.parent.querySelector<HTMLButtonElement>("[data-invocation]")!.disabled,true);
    h.parent.querySelector<HTMLButtonElement>("[data-favorite]")!.click();
    assert.ok(h.messages.some(m=>m.type==="composerFavoriteChanged" && m.invocation==="/missing:review" && !m.enabled));
    h.edit("manual /missing:review",2);assert.equal(h.editor.getDraft().text,"manual /missing:review");
    assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,0);
  });
  it("keeps typing in one file search while workspace results are pending", () => {
    const h = harness();
    try {
      h.edit("See @ for details", 2);
      h.fileReference(4, 5);
      const search = h.parent.querySelector<HTMLInputElement>('input[aria-label="Search workspace files"]');
      assert.ok(search);
      assert.equal(h.document.activeElement, search);

      search.value = "te";
      search.dispatchEvent(new h.dom.window.Event("input", { bubbles: true }));
      h.view.handleHostMessage({
        type: "composerFileOptions", documentId: id, target, requestId: second,
        items: [
          { label: "temporary.md", description: "notes/temporary.md" },
          { label: "test file.md", description: "docs/test file.md" }
        ]
      });
      assert.equal(search.value, "te");
      assert.equal(h.document.activeElement, search);
      search.value += "st";
      search.dispatchEvent(new h.dom.window.Event("input", { bubbles: true }));
      search.dispatchEvent(new h.dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      assert.ok(h.messages.some(message => message.type === "composerChooseFile" && message.index === 1));

      h.view.handleHostMessage({ type: "composerInsertText", target, requestId: second, expectedRevision: 2,
        text: '@"docs/test file.md"' });
      assert.equal(h.editor.getDraft().text, 'See @"docs/test file.md" for details');
      assert.equal(h.document.activeElement, h.input);
      assert.equal(h.messages.some(message => message.type === "composerSubmit"), false);
    } finally { h.view.dispose(); h.dom.window.close(); }
  });
  it("keeps keyboard focus and the search text when a selected inline file disappears", () => {
    const h = harness(hydration, randomUUID);
    try {
      h.edit("Use @", 2);
      h.fileReference(4, 5);
      const request = h.messages.filter(message => message.type === "composerSearchFiles").at(-1);
      assert.ok(request);
      const search = h.parent.querySelector<HTMLInputElement>('input[aria-label="Search workspace files"]')!;
      const press = (key: string) => search.dispatchEvent(
        new h.dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
      );
      search.value = "test";
      h.view.handleHostMessage({ type: "composerFileOptions", documentId: id, target,
        requestId: request.requestId, items: [{ label: "test.md", description: "docs/test.md" }] });
      press("ArrowDown");
      const choice = h.document.activeElement as HTMLButtonElement;
      assert.equal(choice.tagName, "BUTTON");
      choice.click();
      assert.equal(h.document.activeElement, search);

      h.view.handleHostMessage({ type: "composerFileOptions", documentId: id, target,
        requestId: request.requestId, items: [] });
      const retry = h.messages.filter(message => message.type === "composerSearchFiles").at(-1);
      assert.ok(retry);
      assert.notEqual(retry.requestId, request.requestId);
      assert.equal(search.value, "test");
      assert.equal(h.document.activeElement, search);

      press("Escape");
      assert.equal(h.document.activeElement, h.input);
      h.view.handleHostMessage({ type: "composerInsertText", target,
        requestId: request.requestId, expectedRevision: 2, text: '@"docs/test.md"' });
      assert.equal(h.editor.getDraft().text, "Use @");
    } finally {
      h.view.dispose();
      h.dom.window.close();
    }
  });
  it("inserts a picked file at the requested selection after a caret-only change",()=>{
    const h=harness();try{
      h.parent.querySelector<HTMLButtonElement>('[data-composer="file"]')!.click();
      const previous=h.editor.getDraft();
      h.editor.setDraft({...previous,revision:previous.revision+1,selection:{anchor:0,head:0}});
      h.view.handleHostMessage({type:"composerInsertText",target,requestId:second,expectedRevision:previous.revision,text:'@"file name.md"'});
      assert.equal(h.editor.getDraft().text,'@"file name.md"');
      assert.equal(h.document.activeElement,h.input);
    }finally{h.view.dispose();h.dom.window.close();}
  });
  it("ignores stale catalogs and file insertions after edits or session changes",()=>{
    const h=harness();h.parent.querySelector<HTMLButtonElement>('[data-composer="commands"]')!.click();
    h.view.handleHostMessage({type:"composerCatalog",target:{...target,generation:id},requestId:second,status:"ready",commands:[{invocation:"/wrong",description:"Wrong",source:"plugin"}]});
    assert.equal(h.parent.querySelectorAll("[data-invocation]").length,0);
    h.parent.querySelector<HTMLButtonElement>('[data-composer="file"]')!.click();h.edit("newer draft",2);
    h.view.handleHostMessage({type:"composerInsertText",target,requestId:second,expectedRevision:1,text:'@"file name.md"'});
    assert.equal(h.editor.getDraft().text,"newer draft");
    h.parent.querySelector<HTMLButtonElement>('[data-composer="file"]')!.click();
    h.view.handleHostMessage({type:"composerInsertText",target,requestId:second,expectedRevision:2,text:'@"file name.md"'});
    assert.equal(h.editor.getDraft().text,'@"file name.md"');assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,0);
  });
  it("previews the source without changing selection or undo, and routes safe links to the host",()=>{
    const h=harness();h.edit('# Draft\n\n[docs](https://example.com/docs)\n\n![image](https://example.com/secret.png)',2);
    const before=h.editor.getDraft();h.parent.querySelector<HTMLButtonElement>('[data-composer="preview"]')!.click();
    assert.equal(h.parent.querySelector(".composer-preview h1")?.textContent,"Draft");assert.equal(h.parent.querySelectorAll(".composer-preview img").length,0);
    let forwarded=0;h.dom.window.addEventListener("click",event=>{if((event.target as Element|null)?.closest("a[href]"))forwarded++;});
    h.parent.querySelector<HTMLAnchorElement>(".composer-preview a")!.click();assert.deepEqual(h.links,["https://example.com/docs"]);assert.equal(forwarded,0,"the outer webview must not open the same link a second time");
    h.parent.querySelector<HTMLButtonElement>('[data-composer="preview"]')!.click();assert.deepEqual(h.editor.getDraft(),before);
    assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,0);
  });
  it("resets the closed-session UI without deleting or replacing the saved source",()=>{
    const h=harness();h.view.handleHostMessage({type:"composerReset",documentId:id});
    assert.equal(h.parent.querySelector<HTMLElement>(".composer-pane")!.hidden,true);
    assert.equal(h.parent.querySelector<HTMLButtonElement>('[data-composer="show"]')!.hidden,true);
    h.view.handleHostMessage({type:"composerAction",documentId:id,target,action:"submit"});assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,0);
    h.view.hydrate(hydration);assert.equal(h.editor.getDraft().text,"first draft");
  });
  it("offers explicit Replace/Append history choices and never sends on recall",()=>{
    const h=harness();h.view.hydrate({...hydration,session:{...composerSession(),recent:["accepted earlier"]}});
    h.parent.querySelector<HTMLButtonElement>('[data-composer="recent"]')!.click();
    assert.match(h.parent.querySelector(".composer-history")?.textContent??"",/Replace.*Append/);
    h.parent.querySelector<HTMLButtonElement>('[data-history-mode="append"]')!.click();
    assert.ok(h.messages.some(m=>m.type==="composerHistorySelected" && m.index===0 && m.mode==="append" && m.expectedRevision===1));
    assert.equal(h.messages.filter(m=>m.type==="composerSubmit").length,0);assert.equal(h.editor.getDraft().text,"first draft");
  });
  it("explains accepted prompts omitted from bounded recent history without truncating the draft",()=>{
    const h=harness();const text="x".repeat(262_145);h.edit(text,2);
    h.view.handleHostMessage({type:"composerAction",target,documentId:id,action:"submit"});
    h.view.handleHostMessage({type:"composerSubmitResult",target,result:{status:"accepted",submissionId:second,revision:2}});
    assert.match(h.parent.textContent??"",/too large for recent history/i);assert.equal(h.editor.getDraft().text,text);
  });
});
