// Rewrite an existing layout, retaining terminal settings, formation cells and
// untouched line IDs. These proposals still need a production replay.
import * as E from './engine.mjs';
import {Router} from './routing.mjs';
import {values,ports,scan,same,logistics,ranges,overlap} from './design-graph.mjs';
import {registry as r,rect,definition,exactCounts,label,requireThat as assert} from './planning.mjs';
import {formationsOf} from './native-network.mjs';

const side=['NORTH','EAST','SOUTH','WEST'];
const dir=p=>side.indexOf(p.edge);
const key=p=>p.groupIndex+'.'+p.portIndex;
const loc=(k,x,y)=>k+'/'+x+'/'+y;
const dist=(a,b)=>Math.abs(a.x-b.x)+Math.abs(a.y-b.y);
const on=(e,t)=>e.definitionId===t;
const place=(e,x,y,rotation=0)=>({...e,position:{x,y},rotation});
const pin=(d,mode,id)=>ports(d,mode).find(p=>key(p)===id);
const pathCost=p=>p.reduce((s,v)=>s+1+5*(v.d!==v.z)+10*!!v.cross,0);
const cells=(t,cb)=>{for(let y=t.y;y<t.y+t.height;y++)for(let x=t.x;x<t.x+t.width;x++)cb(x,y);};
function protectedTypes(options){
 const counts=exactCounts(options.exactCounts);
 return new Set(r.entityDefinitions.filter(d=>d.id in counts||label(d) in counts).map(d=>d.id));
}

export function simplifyJunctions(b,options={}){
 const {lines}=scan(b),fixed=protectedTypes(options),removed=[];
 const entities={...b.entities};
 for(const e of values(b)){
   if(!/^(pipe|log)_(splitter|converger)$/.test(e.definitionId)||fixed.has(e.definitionId)||
      options.lock?.includes(e.id)||Object.keys(e.config).length||e.tags?.length)continue;
   const ins=lines.filter(l=>l.to===e.id),outs=lines.filter(l=>l.from===e.id);
   if(ins.length!==1||outs.length!==1||ins[0]===outs[0])continue;
   const p=pin(e,'input',ins[0].in),q=pin(e,'output',outs[0].out);
   if(p.kind!==q.kind||dir(p)===dir(q))continue;
   const tile=new Router([1,1],[]);
   tile[p.kind][tile.at(0,0)]={d:dir(p)^2,z:dir(q)};
   const [replacement]=tile.logistics();
   if(fixed.has(replacement.definitionId))continue;
   entities[e.id]={...e,definitionId:replacement.definitionId,rotation:replacement.rotation};
   removed.push(e.id);
 }
 return {b:{...b,entities},removed};
}

// The dense grid stores only ordinary tracks. A branch or gate is always a device.
class Layout {
 constructor(b,size,options){
   this.b=b;this.size=size;this.fixed=new Set(options.lock);this.protected=protectedTypes(options);
   const {net,lines,orphans}=scan(b);
   assert(!orphans.length,'请先修复孤线');
   this.m=new Map(net.machines.map(e=>[e.id,e]));
   this.lines=lines.map((l,i)=>({...l,path:net.routes[i].path}));
   this.frozen=new Set();
   for(const l of this.lines)if(l.cells.some(k=>this.fixed.has(k))){
     this.frozen.add(l.from);this.frozen.add(l.to);
   }
   this.areas=formationsOf(net.machines).map(({box:[x,y,width,height]})=>({x,y,width,height}));
   this.original=net.original;
 }
 movable(e){
   return !this.fixed.has(e.id)&&!this.frozen.has(e.id)&&!this.protected.has(e.definitionId);
 }
 linked(l){return this.fixed.has(l.to)||this.fixed.has(l.from)||l.cells?.some(k=>this.fixed.has(k));}
 // Make a routing view without the items being replaced. Track edits stay local.
 view(drop=[],rip=[]){
   const router=new Router(this.size,[]),at=router.at.bind(router),n=router.free.length;
   const free={belt:router.free.slice(),pipe:router.free.slice()},empty=router.free.slice();
   const bridgeOK=router.free.slice();
   for(const a of this.areas)cells(a,(x,y)=>{const i=at(x,y);free.belt[i]=empty[i]=bridgeOK[i]=0;});
   function occupy(e){
     const rules=definition(e).placementBehaviors;
     const allow=k=>rules.some(t=>t.type==='allow-'+k+'-overlap');
     const belt=allow('belt'),pipe=allow('pipe');
     cells(rect(e),(x,y)=>{
       const i=at(x,y);empty[i]=bridgeOK[i]=0;
       if(!belt)free.belt[i]=0;
       if(!pipe)free.pipe[i]=0;
     });
   }
   for(const e of this.m.values())if(!drop.includes(e.id))occupy(e);
   function stamp({kind,path}){
     for(const {x,y,d,z} of path){
       const i=at(x,y),a=router[kind];
       if(a[i])assert(!a[i].bridge&&d===z&&a[i].d===a[i].z&&((d^a[i].d)&1),'同层重叠 '+x+','+y);
       a[i]=a[i]?{bridge:true}:{d,z};empty[i]=0;
       if(kind==='belt')bridgeOK[i]=0;
       if(kind==='pipe'&&a[i].bridge)free.belt[i]=0;
     }
   }
   for(const l of this.lines)if(!rip.includes(l))stamp(l);
   for(let i=0;i<n;i++)if(!bridgeOK[i]&&router.pipe[i])free.pipe[i]=0;
   const fits=e=>{
     const t=rect(e);
     if(t.x<0||t.y<0||t.x+t.width>this.size[0]||t.y+t.height>this.size[1])return false;
     let ok=true;cells(t,(x,y)=>{if(!empty[at(x,y)])ok=false;});return ok;
   };
   const path=(e,p,t,q)=>{
     const kind=p.kind,src=at(p.outside.x,p.outside.y),dst=at(q.outside.x,q.outside.y);
     const d=dir(p),z=dir(q)^2;
     const result={from:e.id,to:t.id,out:key(p),in:key(q),kind,path:[]};
     if(d===z&&src===at(q.cell.x,q.cell.y)&&(logistics(e)||logistics(t)))return result;
     const tracks=router[kind],mask=free[kind];
     if(!mask[src]||!mask[dst])return;
     // Router mutates only its track array. Trace the chosen path and discard the trial overlay.
     router[kind]=tracks.slice();
     const ok=router.routePorts([{cell:src,dir:d}],[{cell:dst,dir:z}],{kind,free:mask});
     const after=router[kind];router[kind]=tracks;
     if(!ok)return;
     let direction=d;
     const seen=new Set();
     for(let i=src;after[i]&&!seen.has(i);){
       seen.add(i);
       const v=after[i],out=v.bridge?direction:v.z;
       result.path.push({x:i%router.stride-1,y:Math.floor(i/router.stride)-1,d:direction,z:out,cross:v.bridge});
       if(i===dst&&out===z)return result;
       i+=router.delta[out];direction=out;
     }
   };
   return {router,at,empty,free,bridgeOK,occupy,stamp,fits,path};
 }
 apply(drop,rip,add,lines){
   for(const id of drop)this.m.delete(id);
   for(const d of add)this.m.set(d.id,d);
   this.lines=this.lines.filter(l=>!rip.includes(l)).concat(lines);
 }
 write(){
   const {router}=this.view(),b=this.b,entities=Object.fromEntries(this.m);
   for(const e of router.logistics()){
     const k=r.queries.isPipeFamily(e.definitionId)?'pipe':'belt';
     const old=this.original.get(loc(k,e.position.x,e.position.y));
     let id=old?.id??'trim-'+e.id;
     if(!old)while(b.entities[id]||entities[id])id+='_';
     assert(!entities[id],'实体冲突 '+id);
     entities[id]=old&&old.definitionId===e.definitionId&&old.rotation===e.rotation?old:{...e,id};
   }
   // Preserve original simulation dispatch order for surviving IDs.
   const entityOrder=b.entityOrder.filter(k=>entities[k]).concat(Object.keys(entities).filter(k=>!b.entities[k]));
   const slotLinks=b.slotLinks.filter(l=>entities[l.source.entityId]||!b.entities[l.source.entityId]);
   const next={...b,entities,entityOrder,slotLinks};
   const sig=l=>JSON.stringify([l.from,l.out,l.to,l.in,l.kind]);
   const actual=scan(next);
   assert(!actual.orphans.length&&same(actual.lines.map(sig).sort(),this.lines.map(sig).sort()),'局部改线产生额外连接或断线');
   for(const id of this.fixed)assert(same(entities[id],b.entities[id]),'锁定冲突 '+id);
   return next;
 }
}

// Merge warehouse submit boxes only when the retained box has an unused
// input socket for every dedicated belt, without crossing a projection zone.
function boxes(g,changes){
 const eligible=()=>[...g.m.values()].filter(d=>on(d,'storager_1')&&g.movable(d)&&
   d.config.channelRecipes?.warehouse_submit==='r_warehouse_submit'&&Object.keys(d.config).length===1&&
   !g.lines.some(l=>l.from===d.id||l.to===d.id&&(g.linked(l)||l.path.some(p=>g.areas.some(a=>overlap(a,{...p,width:1,height:1}))))));
 const incoming=d=>g.lines.filter(l=>l.to===d.id);
 for(const a of eligible().sort((a,b)=>incoming(a).length-incoming(b).length)){
   if(!g.m.has(a.id))continue;
   const rip=incoming(a);if(!rip.length)continue;
   const before=rip.reduce((s,l)=>s+pathCost(l.path),0);
   let best;
   for(const b of eligible()){
     if(a===b||!same(a.config,b.config)||dist(a.position,b.position)>16)continue;
     const spare=ports(b,'input').filter(q=>!incoming(b).some(l=>l.in===key(q)));
     if(spare.length<rip.length)continue;
     for(const first of spare){
       const view=g.view([a.id],rip),newLines=[];
       let cost=0;
       for(const l of rip){
         const e=g.m.get(l.from),p=pin(e,'output',l.out);
         const options=(newLines.length?spare:[first]).filter(q=>!newLines.some(h=>h.in===key(q)));
         const trial=options.map(q=>view.path(e,p,b,q)).filter(Boolean).sort((x,y)=>pathCost(x.path)-pathCost(y.path))[0];
         if(!trial)break;
         view.stamp(trial);newLines.push(trial);cost+=pathCost(trial.path);
       }
       const bridges=newLines.flatMap(l=>l.path).filter(p=>p.cross).length;
       if(newLines.length===rip.length&&cost<=before+28&&!bridges&&(!best||cost<best.cost))best={b,newLines,cost};
     }
   }
   if(best){
     g.apply([a.id],rip,[],best.newLines);
     changes.push({op:'share-storage',removed:a.id,retained:best.b.id});
   }
 }
}

// Try to serve multiple formerly independent regions with one pole. Search the
// intersection of all uncovered consumers' reach after removing a pair.
function poles(g,changes){
 const list=()=>[...g.m.values()].filter(e=>on(e,'power_diffuser_1')&&g.movable(e));
 const demand=[...g.m.values()].filter(e=>definition(e).requiresPower);
 const uncovered=drop=>{
   const enabled=E.collectPoweredEntityIds([...g.m.values()].filter(e=>!drop.includes(e)),r.entityDefinitions);
   return demand.filter(d=>!enabled.has(d.id));
 };
 for(const p of list()){
   if(!uncovered([p]).length){
     g.m.delete(p.id);changes.push({op:'remove-pole',removed:p.id});
   }
 }
 let merged=true;
 while(merged){
   merged=false;
   const candidates=list();
   outer:for(let i=0;i<candidates.length;i++)for(const b of candidates.slice(i+1)){
     const a=candidates[i];
     if(dist(a.position,b.position)>28)continue;
     const missing=uncovered([a,b]);
     const span=rect(a),range=ranges(a).find(t=>t.kind==='power');
     let x0=0,y0=0,x1=g.size[0]-span.width,y1=g.size[1]-span.height;
     for(const e of missing){
       const v=rect(e);
       x0=Math.max(x0,v.x-range.width+1+span.x-range.x);
       x1=Math.min(x1,v.x+v.width-1+span.x-range.x);
       y0=Math.max(y0,v.y-range.height+1+span.y-range.y);
       y1=Math.min(y1,v.y+v.height-1+span.y-range.y);
     }
     if(x0>x1||y0>y1)continue;
     const view=g.view([a.id,b.id]);
     for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++){
       const t=place(a,x,y);
       if(!view.fits(t))continue;
       const pw=E.collectPoweredEntityIds([...g.m.values()].filter(e=>e!==a&&e!==b).concat(t),r.entityDefinitions);
       if(demand.some(d=>!pw.has(d.id)))continue;
       g.apply([a.id,b.id],[],[t],[]);
       changes.push({op:'share-power',removed:b.id,retained:a.id,position:t.position});
       merged=true;break outer;
     }
   }
 }
}

// Evaluate shared trunks and dual outlets on the same pair of sinks. No guessed
// infinite feed: single trunks need a measured load or explicit upper bound.
function supply(g,changes,rates,stats,preference){
 const cap=E.transportCapacity('pipe');
 const sources=[...g.m.values()].filter(d=>on(d,'udpipe_unloader_1')&&g.movable(d)&&
   Object.keys(d.config).every(k=>k.startsWith('storageSlotGroups['))&&g.lines.filter(l=>l.from===d.id).length===1);
 const portsFor=(e)=>g.lines.find(l=>l.from===e.id);
 const item=e=>g.b.slotLinks.find(l=>l.source.entityId===e.id&&l.target.entityId==='warehouse')?.target.slotId;
 const loads=new Map(sources.map(d=>[d.id,rates[d.id]??cap]));
 const pairs=[];
 for(const [i,a] of sources.entries())for(const b of sources.slice(i+1)){
   if(!item(a)||item(a)!==item(b)||!same(a.config,b.config))continue;
   if(dist(a.position,b.position)>36)continue;
   pairs.push([a,b,dist(a.position,b.position)]);
 }
 pairs.sort((a,b)=>a[2]-b[2]);
 const retired=new Set();
 for(const [a,b] of pairs){
   if([a,b].some(d=>!g.m.has(d.id)||retired.has(d.id)||g.linked(portsFor(d))))continue;
   const load=loads.get(a.id)+loads.get(b.id);
   const A=portsFor(a),B=portsFor(b);
   const oldCost=pathCost(A.path)+pathCost(B.path);
   let best;
   function score(type,keep,add,lines,cost){
     stats[type]++;
     const rank=cost+(type==='dual'?6:4);
     if(!best||rank<best.rank)best={type,keep,add,lines,rank};
   }
   if(load<=cap&&preference!=='dual'&&!g.protected.has('pipe_splitter')){
     for(const [keep,extra,first,second] of [[a,b,A,B],[b,a,B,A]]){
       const view=g.view([extra.id],[second]);
       const t=g.m.get(second.to),q=pin(t,'input',second.in);
       // Reuse a free arm of an existing splitter, or insert one along a pipe.
       const next=g.m.get(first.to);
       if(on(next,'pipe_splitter')&&g.movable(next)&&!Object.keys(next.config).length){
         for(const port of ports(next,'output')){
           if(g.lines.some(l=>l.from===next.id&&l.out===key(port)))continue;
           const branch=view.path(next,port,t,q);
           if(branch)score('single',keep,[keep],[first,branch],pathCost(first.path)+pathCost(branch.path));
         }
       }
       for(const [i,c] of first.path.entries()){
         const k=view.at(c.x,c.y);
         if(!view.bridgeOK[k]||view.router.pipe[k].bridge)continue;
         const id='trim-split-'+extra.id;
         if(g.b.entities[id]||g.m.has(id))continue;
         const sp=place({id,definitionId:'pipe_splitter',config:{},tags:[]},c.x,c.y,(c.d^2)*90);
         const ps=ports(sp,'output'),keepPin=ps.find(p=>dir(p)===c.z);
         view.free.pipe[k]=0;
         for(const port of ps){
           if(port===keepPin)continue;
           const branch=view.path(sp,port,t,q);
           if(!branch)continue;
           const left={...first,to:id,in:'0.0',path:first.path.slice(0,i)};
           const right={...first,from:id,out:key(keepPin),path:first.path.slice(i+1)};
           score('single',keep,[keep,sp],[left,right,branch],pathCost(first.path)+pathCost(branch.path));
         }
         view.free.pipe[k]=1;
       }
     }
   }
   if(preference!=='single'&&!g.protected.has('udpipe_unloader_2')&&loads.get(a.id)<=cap&&loads.get(b.id)<=cap){
     const drop=[a.id,b.id],rip=[A,B],view=g.view(drop,rip),poses=[];
     const t=rip.map(l=>g.m.get(l.to)),q=t.map((e,i)=>pin(e,'input',rip[i].in));
     for(const from of [a,b])for(let x=from.position.x-4;x<=from.position.x+2;x++)for(let y=from.position.y-4;y<=from.position.y+2;y++){
       for(const rot of [0,90,180,270]){
         const d=place({...a,definitionId:'udpipe_unloader_2'},x,y,rot);
         if(!view.fits(d))continue;
         const ps=ports(d,'output');
         for(const order of [ps,ps.slice().reverse()]){
           const len=dist(order[0].outside,q[0].outside)+dist(order[1].outside,q[1].outside);
           poses.push({d,order,len});
         }
       }
     }
     for(const {d,order} of poses.sort((a,b)=>a.len-b.len).slice(0,12)){
       const v=g.view(drop,rip);v.occupy(d);
       const u=v.path(d,order[0],t[0],q[0]);
       if(!u)continue;
       v.stamp(u);
       const w=v.path(d,order[1],t[1],q[1]);
       if(w)score('dual',d,[d],[u,w],pathCost(u.path)+pathCost(w.path));
     }
   }
   if(!best&&load<=cap&&preference!=='dual'&&!g.protected.has('pipe_splitter')){
     // Cross-module taps may be farther along a branch. Stop at any
     // restriction or consumer so a new demand cannot bypass a valve.
     for(const [keep,extra,first,second] of [[a,b,A,B],[b,a,B,A]]){
       const view=g.view([extra.id],[second]);
       const target=g.m.get(second.to),q=pin(target,'input',second.in);
       const queue=[first],seen=new Set();
       for(const line of queue){
         const node=g.m.get(line.to);
         if(!on(node,'pipe_splitter')||!g.movable(node)||seen.has(node.id)||Object.keys(node.config).length)continue;
         seen.add(node.id);
         for(const port of ports(node,'output')){
           const branch=g.lines.find(l=>l.from===node.id&&l.out===key(port));
           if(branch){
             queue.push(branch);continue;
           }
           const link=view.path(node,port,target,q);
           if(link)score('single',keep,[keep],[first,link],pathCost(first.path)+pathCost(link.path));
         }
       }
     }
   }
   if(!best||best.rank>oldCost+90)continue;
   const removed=a.id===best.keep.id?b.id:a.id;
   g.apply([a.id,b.id],[A,B],best.add,best.lines);
   loads.set(best.keep.id,load);
   if(best.type==='dual')retired.add(best.keep.id);
   changes.push({op:'share-'+best.type,removed,retained:best.keep.id,item:item(a),load,capacity:cap*(best.type==='dual'?2:1)});
 }
}

export function simplify(b,size,options={},steps={}){
 const changes=[],stats={single:0,dual:0};
 const j=steps.junctions===false?{b,removed:[]}:simplifyJunctions(b,options);
 if(j.removed.length)changes.push({op:'bypass',ids:j.removed});
 const g=new Layout(j.b,size,options);
 if(steps.storage)boxes(g,changes);
 if(steps.power!==false)poles(g,changes);
 if(steps.supply!==false)supply(g,changes,steps.rates??{},stats,steps.outlets??'auto');
 if(steps.power!==false&&steps.supply!==false)poles(g,changes);
 const result=g.write();
 return {b:result,changes,stats};
}
