import {ports,same} from './design-graph.mjs';
import {requireThat as assert} from './planning.mjs';

// Only exchange equivalent physical sockets. Never remap a fixed connection,
// per-port filters, equipment locks, different channels or priority levels.
export function choices(n,b){
 const fixed=new Set(n.devices.filter(d=>d.locked).map(d=>d.id)),preserveOutputs=new Set();
 // A common unfiltered output group can still carry different products.
 // Keep its original ports even when downstream gates appear interchangeable.
 const split=new Set(),emitting=new Set();
 for(const e of n.edges){
   if(emitting.has(e.from))split.add(e.from);
   emitting.add(e.from);
 }
 for(const d of n.devices){
   if(!split.has(d.id))continue;
   const config=b.entities[d.id].config;
   const recipes=Object.values(config.channelRecipes??{}).map(id=>n.recipes?.[id]);
   if(config.recipeChannelAutomaticModeEnabled||recipes.some(v=>!v||v.probability<1)||
      new Set(recipes.flatMap(v=>v.outputs.map(o=>o.itemId))).size>1)preserveOutputs.add(d.id);
 }
 const used=new Set(),lookup=new Map();
 for(const e of n.edges)if(!e.cells.length){
    used.add(e.from+'/out/'+e.out);used.add(e.to+'/in/'+e.in);
 }
 function at(id,dir,key,kind){
   const ref=id+'/'+dir;
   if(!lookup.has(ref))lookup.set(ref,ports(b.entities[id],dir==='in'?'input':'output'));
   const all=lookup.get(ref),src=all.find(p=>p.key===key);
   assert(src,'未知源端口 '+id+'/'+key);
   const list=[src];
   if(!fixed.has(id)&&!(dir==='out'&&preserveOutputs.has(id))&&!src.admission) for(const p of all){
     if(p.key===key||used.has(ref+'/'+p.key)||p.group!==src.group||p.kind!==kind||p.admission||
       p.priority!==src.priority||!same(src.rule,p.rule))continue;
     list.push(p);
   }
   return list;
 }
 return e=>[at(e.from,'out',e.out,e.kind),at(e.to,'in',e.in,e.kind)];
}
export function rebind(n,b,changes={}){
 const original=new Map(n.edges.map(t=>[t.id,t])),used=new Set();
 const list=choices(n,b),map=new Map();
 for(const [id,pair] of Object.entries(changes)){
   const t=original.get(id);
   assert(t?.cells.length&&Array.isArray(pair)&&pair.length===2,'不可替换的连接 '+id);
   const [a,z]=list(t);
   assert(a.some(p=>p.key===pair[0])&&z.some(p=>p.key===pair[1]),'端口不等价或已锁定 '+id);
   map.set(id,{...t,out:pair[0],in:pair[1]});
 }
 const edges=n.edges.map(e=>map.get(e.id)??e);
 for(const e of edges)for(const k of [e.from+'/out/'+e.out,e.to+'/in/'+e.in]){
   assert(!used.has(k),'端口重复使用 '+k);used.add(k);
 }
 return {...n,edges};
}
