import type { ConsoleRecord, DevToolsPort, DOMRecord, RequestRecord, SourceRecord, DevToolsUpdate, PreviewOptions, PreviewPage } from './model';

export interface DevToolsTransport {
  devtoolsRequest(payload: Record<string, unknown>): Promise<unknown>;
  onDevTools(listener: (value: unknown) => void): () => void;
}
const record = (value: unknown): Record<string, any> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid developer tools packet');
  return value as Record<string, any>;
};
const list = (value: unknown): any[] => { if (!Array.isArray(value)) throw Error('Invalid developer tools list'); return value; };
const text = (value: unknown): string => { if (typeof value !== 'string') throw Error('Invalid developer tools text'); return value; };
export function decodeDOM(value: unknown, rootDepth = 0): DOMRecord[] {
  const root = record(value), rows: DOMRecord[] = [];
  const stack = [{ node: root, depth: rootDepth }];
  while (stack.length) {
    const {node,depth} = stack.pop()!;
    if (node.id !== undefined) {
      const name = String(node.name ?? '');
      const attributes = Object.entries(node.attributes ?? {}).map(([key,value]) => ` ${key}="${String(value)}"`).join('');
      const label = node.type === 'text' ? String(node.text ?? '') : node.type === 'comment' ? `<!--${node.data ?? ''}-->` : node.type === 'element' ? `<${name}${attributes}>` : name;
      if (label.trim()) rows.push({id:String(node.id),depth,text:label,styles:{}});
    }
    const children = Array.isArray(node.children) ? node.children : [];
    for (let i=children.length-1;i>=0;i--) stack.push({node:record(children[i]),depth:depth+1});
  }
  return rows;
}
export async function connectDevTools(transport: DevToolsTransport, onAppDownloads?: () => Promise<void>): Promise<(DevToolsPort & {dispose():void}) | null> {
  const listeners = new Set<(update: DevToolsUpdate)=>void>();
  const requests = new Map<string,RequestRecord>();
  let port: (DevToolsPort & {dispose():void}) | undefined;
  let buffered: unknown[] = [];
  let stopped = false;
  let selectedId = '';
  let selectedStyles: Record<string,string> = {};
  let dom: Record<string, any> = {};
  const domNodes = new Map<string, Record<string, any>>();
  const indexDOM = (root: Record<string, any>, remove=false) => {
    const stack=[root];
    while(stack.length){const node=stack.pop()!;if(node.id!==undefined){if(remove)domNodes.delete(String(node.id));else domNodes.set(String(node.id),node);}for(const child of node.children??[])stack.push(record(child));}
  };
  const apply = (raw: unknown, initial=false) => {
    const packet=record(raw), update: DevToolsUpdate={};
    if(packet.revealElement===true)update.revealElement=true;
    if(packet.dock!==undefined){if(!["left","right","bottom","window"].includes(packet.dock))throw Error("Invalid dock position");update.dock=packet.dock;}
    if(packet.picking!==undefined){if(typeof packet.picking!=="boolean")throw Error("Invalid picker state");update.picking=packet.picking;}
    if(packet.requests!==undefined){
      for(const raw of list(packet.requests)){
        const r=record(raw);
        for(const key of ['id','url','method','type','initiator'])text(r[key]);
        for(const key of ['status','bytes','start','duration'])if(typeof r[key]!=='number'||!Number.isFinite(r[key]))throw Error(`Invalid request ${key}`);
        record(r.headers);record(r.requestHeaders);
        requests.set(r.id,r as RequestRecord);
      }
      update.requests=[...requests.values()].sort((a,b)=>a.start-b.start);
    }
    let rows = port?.elements ?? [];
    if(packet.dom!==undefined){dom=record(packet.dom);domNodes.clear();indexDOM(dom);rows=decodeDOM(dom);}
    if(packet.domMutations!==undefined){
      for(const raw of list(packet.domMutations)){
        const replacement=record(raw), target=domNodes.get(String(replacement.id));
        if(!target)continue; // A removed subtree may still have queued mutations.
        const start = rows.findIndex(row => row.id === String(replacement.id));
        indexDOM(target,true);for(const key of Object.keys(target))delete target[key];Object.assign(target,replacement);indexDOM(target);
        if (start < 0) {
          // A previously hidden whitespace node can become visible.
          rows = decodeDOM(dom);
          continue;
        }
        const depth = rows[start].depth;
        let end = start + 1;
        while (end < rows.length && rows[end].depth > depth) end++;
        rows = rows.slice(0, start).concat(decodeDOM(target, depth), rows.slice(end));
      }
    }
    if(packet.dom!==undefined||packet.domMutations!==undefined){update.elements=rows;if(selectedId)update.selectedNodeId=selectedId;}
    if(packet.sources!==undefined)update.sources=list(packet.sources).map(s=>({id:text(s.id),name:text(s.name),text:text(s.text)}));
    if(packet.messages!==undefined)update.messages=list(packet.messages).map(m=>({level:['info','warning','error','result'].includes(m.level)?m.level:'info',text:text(m.text)} as ConsoleRecord));
    const previousId = selectedId;
    if(packet.nodeId!==undefined){selectedId=text(packet.nodeId);update.selectedNodeId=selectedId;}
    if(packet.styles!==undefined){selectedStyles=Object.fromEntries(Object.entries(record(packet.styles)).map(([key,value])=>[key,typeof value==='string'?value:JSON.stringify(value)]));}
    if (update.elements || packet.styles !== undefined || previousId !== selectedId) {
      for (const id of new Set([previousId, selectedId])) {
        if (!id) continue;
        const index = rows.findIndex(row => row.id === id);
        if (index < 0) continue;
        const styles = id === selectedId ? selectedStyles : {};
        if (rows[index].styles === styles) continue;
        if (rows === port?.elements) rows = rows.slice();
        rows[index] = { ...rows[index], styles };
        update.elements = rows;
      }
    }
    if(port){
      if(update.dock)port.dock=update.dock;
      if(update.picking!==undefined)port.picking=update.picking;
      if(update.requests)port.requests=update.requests;
      if(update.elements)port.elements=update.elements;
      if(update.sources)port.sources=update.sources;
      if(update.messages)port.messages=initial?update.messages:[...port.messages,...update.messages].slice(-2000);
      if(update.selectedNodeId)port.selectedNodeId=update.selectedNodeId;
    }
    if(!initial)for(const listener of listeners)listener(update);
    return update;
  };
  const unsubscribe=transport.onDevTools(value=>{if(stopped)return;if(!port)buffered.push(value);else {try{apply(value);}catch(error){for(const listener of listeners)listener({error:String(error)});}}});
  try {
    const initial=await transport.devtoolsRequest({type:'devtools.bootstrap'});
    if (initial === "app-downloads" && onAppDownloads) { unsubscribe(); await onAppDownloads(); return null; }
    if(initial===null){unsubscribe();return null;}
    port={requests:[],elements:[],sources:[],messages:[],
      ...(record(initial).dock!==undefined?{setDock:async(position: import("./model").DockPosition)=>{await transport.devtoolsRequest({type:"devtools.dock",position});},pickElement:async()=>{await transport.devtoolsRequest({type:"devtools.pick"});},dismiss:async()=>{await transport.devtoolsRequest({type:"devtools.dismiss"});}}:{}),
      ...(record(initial).pagedPreview===true ? {preview:async(id:string, options:PreviewOptions)=>{
        const result=await transport.devtoolsRequest({type:'devtools.preview',id,...options});
        return result as PreviewPage | null;
      }} : {}),
      response:async id=>{
        let value=await transport.devtoolsRequest({type:'devtools.response',id,offset:0});
        const parts:string[]=[];
        let offset=0;
        while(typeof value!=='string' && typeof record(value).text==='string'){
          const chunk=record(value);
          parts.push(chunk.text);
          if(chunk.complete===true)return parts.join('');
          if(!chunk.text.length || chunk.complete!==false)throw Error('Incomplete response chunk');
          offset+=chunk.text.length;
          value=await transport.devtoolsRequest({type:'devtools.response',id,offset});
        }
        if(parts.length)throw Error('Invalid response chunk');
        if(typeof value==='string')return value;
        const image=record(value);
        if(image.encoding!=='base64'||!/^image\/[a-z0-9.+-]+$/.test(text(image.mimeType))||typeof image.bytes!=='number'||image.bytes<0||image.bytes>8388608||(text(image.data).length%4!==0||! /^[A-Za-z0-9+/]*={0,2}$/.test(image.data)))throw Error('Invalid image response');
        return {encoding:'base64' as const,mimeType:image.mimeType,data:image.data,bytes:image.bytes};
      },
      evaluate:async expression=>text(await transport.devtoolsRequest({type:'devtools.evaluate',expression})),
      source:async id=>text(await transport.devtoolsRequest({type:'devtools.source',id})),
      setPanel:async panel=>{await transport.devtoolsRequest({type:'devtools.panel',panel});},
      clearHighlight:async()=>{await transport.devtoolsRequest({type:"devtools.clearHighlight"});},
      selectElement:async id=>{await transport.devtoolsRequest({type:'devtools.select',id});},
      clearRequests:async()=>{await transport.devtoolsRequest({type:'devtools.clear'});requests.clear();},
      refresh:async()=>{await transport.devtoolsRequest({type:'devtools.refresh'});},
      subscribe:listener=>{listeners.add(listener);return()=>listeners.delete(listener);},
      dispose(){stopped=true;unsubscribe();listeners.clear();requests.clear();buffered=[];}
    };
    apply(initial,true);
    for(const packet of buffered)apply(packet,true);
    buffered=[];
    return port;
  }catch(error){unsubscribe();throw error;}
}
