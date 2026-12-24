import {readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import * as E from './engine.mjs';
import {registry as r} from './planning.mjs';
import {restoreIds} from './verify.mjs';
import {values,bounds,scan} from './design-graph.mjs';
import {read} from './design-state.mjs';

function relative(b){
  const copy=structuredClone(b),t=bounds(values(copy));
  for(const e of values(copy)){e.position.x-=t.x;e.position.y-=t.y;}
  return copy;
}
const byJson=(a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b));
const links=b=>b.slotLinks.map(({linkType,source,target})=>({linkType,source,target})).sort(byJson);
const edges=b=>scan(b).lines.map(({cells,...line})=>line).sort(byJson);
export function audit(original,raw){
  const b=relative(original);
  const result={geometry:false,configuration:false,connections:false,identical:false};
  try{
    const native=!!raw.entities;
    const src=native?E.decodeRemoteNativeBlueprint(raw):E.convertGameBlueprint(raw,r,{baseId:b.baseId});
    const restored=restoreIds(b,relative(src));
    result.geometry=true;
    result.differences=[];
    for(const e of values(b)){
      const other=restored.entities[e.id],keys=new Set([...Object.keys(e.config),...Object.keys(other.config)]);
      for(const k of keys)if(!isDeepStrictEqual(e.config[k],other.config[k])){
        result.differences.push({entityId:e.id,position:e.position,key:k,original:e.config[k]??null,returned:other.config[k]??null});
      }
    }
    result.connections=isDeepStrictEqual(edges(b),edges(restored));
    result.slotLinks=isDeepStrictEqual(links(b),links(restored));
    if(!result.slotLinks)result.linkDiff={original:links(b),returned:links(restored)};
    result.configuration=!result.differences.length&&result.slotLinks;
    result.identical=result.connections&&result.configuration&&(!native||b.baseId===src.baseId);
    if(!native){
      const data=raw.blue_print_data??raw,encoded=E.exportGameBlueprint(restored,r).blueprint?.blue_print_data;
      result.sameNodeCount=encoded?.nodes.length===data.nodes?.length;
      result.sameSize=isDeepStrictEqual(encoded?.bp_size,data.bp_size);
      result.identical&&=result.sameNodeCount&&result.sameSize;
    }
  }catch(e){result.error=e.message;}
  return result;
}

// A catalog is a source of previously published references, never a mint.
// Compare the entire native document geometry and config, not names or production.
export function share(b,{catalog,readback}={}){
  const {blueprint,issues}=E.exportGameBlueprint(b,r);
  const result={issued:false,clientVerified:false,status:'requires-game-client',format:blueprint?.format,
    nodeCount:blueprint?.blue_print_data.nodes.length,issues,roundtrip:blueprint?audit(b,blueprint):null,
    reason:'没有已验证的文件转游戏分享码接口。需要在客户端建造、保存并分享，再在目标服导入核验。'};
  if(readback){
    const raw=read(readback);
    result.readback=audit(b,raw.blueprint??raw);
    result.readback.source=readback;
    result.readback.scope='supplied-file-only';
  }
  if(catalog){
    const files=statSync(catalog).isDirectory()?readdirSync(catalog).filter(f=>f.endsWith('.json')).map(f=>join(catalog,f)):[catalog];
    result.catalog={checked:0,references:[],errors:[]};
    for(const file of files){
      try{
        const doc=read(file);
        if(!doc.entities||!doc.entityOrder)continue;
        const code=doc.description?.match(/蓝图码[：:\s]*(EF[A-Za-z0-9]+)/)?.[1];
        if(!code)continue;
        result.catalog.checked++;
        if(doc.entityOrder.length!==b.entityOrder.length||!audit(b,doc).identical)continue;
        result.catalog.references.push({file,publishedReference:code,scope:'unverified-description',clientVerified:false});
      }catch(e){result.catalog.errors.push({file,reason:e.message});}
    }
  }
  return result;
}
