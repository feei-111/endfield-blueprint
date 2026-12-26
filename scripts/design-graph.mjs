// Stored logical lines outlive the grid pieces replaced by a rip-up and reroute.
import * as E from './engine.mjs';
import {isDeepStrictEqual} from 'node:util';
import {registry as r,definition,label,rect,requireThat as assert,round} from './planning.mjs';
import {extractNetwork,arrange} from './lns.mjs';
export const values=b=>b.entityOrder.map(id=>b.entities[id]);
export const same=isDeepStrictEqual;
export const overlap=(a,b)=>a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y;
export const inside=(a,b)=>a.x>=b.x&&a.y>=b.y&&a.x+a.width<=b.x+b.width&&a.y+a.height<=b.y+b.height;
export const logistics=e=>r.queries.isBeltFamily(e.definitionId)||r.queries.isPipeFamily(e.definitionId);
export const key=p=>p.groupIndex+'.'+p.portIndex;
export function bounds(entities){
  if(!entities.length)return {x:0,y:0,width:0,height:0,area:0};
  const boxes=entities.map(rect),x=Math.min(...boxes.map(t=>t.x)),y=Math.min(...boxes.map(t=>t.y));
  const width=Math.max(...boxes.map(t=>t.x+t.width))-x,height=Math.max(...boxes.map(t=>t.y+t.height))-y;
  return {x,y,width,height,area:width*height};
}
export const editorLimit=baseId=>baseId==='wuling_protocol_core'?80:70;
export function region(q,baseId){
  const end=editorLimit(baseId);
  const [x,y,width,height]=q;
  assert(q.length===4&&q.every(Number.isSafeInteger)&&x>=0&&y>=0&&width>0&&height>0&&x+width<=end&&y+height<=end,'区域须为 [x,y,宽,高]，边界 0–'+(end-1));
  return {x,y,width,height,area:width*height};
}
export function ports(e,dir){
  const d=definition(e);
  return E.getPlannerPorts(r,e,d,dir).map(p=>{
    const g=d.portGroups[p.groupIndex],v=g.ports[p.portIndex],prefix='portGroups['+p.groupIndex+'].ports['+p.portIndex+'].';
    return {...p,key:key(p),group:g.id,port:v.id,priority:e.config[prefix+'priorityGroup']??v.priorityGroup,
      rule:e.config[prefix+'acceptRule']??v.acceptRule,admission:e.config[prefix+'admissionRule']};
  });
}
export function contacts(b){
  const adjacent=new Map();
  const endpoints=values(b).flatMap(e=>['input','output'].flatMap(dir=>ports(e,dir)).map(p=>({
    deviceId:e.id,portGroupId:p.group,portDefinitionId:p.port,direction:p.direction,isPipe:p.kind==='pipe',
    insideGridPoint:p.cell,outsideGridPoint:p.outside,key:p.key
  })));
  const add=(a,z)=>{
    const k=JSON.stringify([a.deviceId,a.direction,a.key]);
    if(!adjacent.has(k))adjacent.set(k,[]);
    adjacent.get(k).push({id:z.deviceId,key:z.key,direction:z.direction});
  };
  for(const {sourcePort:a,targetPort:z} of E.findDirectPortConnections(endpoints,id=>logistics(b.entities[id]))){
    add(a,z);add(z,a);
  }
  return (e,p)=>adjacent.get(JSON.stringify([e.id,p.direction,p.key]))??[];
}
export function ranges(e){
  const d=definition(e);
  return (d.ranges??[]).map(range=>({kind:range.interactionKind,id:range.id,coverage:range.coverage,
    ...E.resolveEntityRangeGridRect({entity:e,definition:d,range})}));
}
export function shape(e){
  return {id:e.id,type:e.definitionId,name:label(definition(e)),...rect(e),rotation:e.rotation,kw:definition(e).powerDemand};
}
export function machine(s,id){
  assert(Object.hasOwn(s.b.entities,id),'找不到实体 '+id);
  return s.b.entities[id];
}
export function fixed(s){
  for(const [id,e] of Object.entries(s.ctx.locks??{}))
    assert(same(e,s.b.entities[id]),'设备已锁定 '+id);
}
export function scan(b){
  const net=extractNetwork(b,{partial:true});
  assert(net,'无法解析重叠的同层线路');
  const visited=new Set();
  const lines=net.routes.map(t=>{
    const cells=t.path.map(({x,y})=>net.original.get(t.kind+'/'+x+'/'+y).id);
    cells.forEach(id=>visited.add(id));
    return {kind:t.kind,from:t.from,out:key(t.source),to:t.to,in:key(t.target),cells};
  });
  return {net,lines,orphans:[...net.original.values()].filter(e=>!visited.has(e.id)).map(e=>e.id)};
}
const matches=(a,b)=>a.kind===b.kind&&a.from===b.from&&a.to===b.to;
const precise=(a,b)=>matches(a,b)&&a.out===b.out&&a.in===b.in;
export function refresh(s,expected=s.lines??[],strict=false){
  const {lines,orphans}=scan(s.b);
  const remaining=new Set(expected);
  // Reserve exact matches before assigning parallel connections that changed ports.
  for(const test of [precise,matches])for(const line of lines)if(!line.id){
    const old=[...remaining].find(a=>test(a,line)&&(!a.strict||(!a.in||a.in===line.in)&&(!a.out||a.out===line.out)));
    if(old){line.id=old.id;if(old.strict)line.strict=true;remaining.delete(old);}
  }
  if(strict)assert(!remaining.size&&lines.every(l=>l.id),'重连后端口冲突或多出意外连接 '+[...remaining].map(l=>l.id).join(','));
  const ids=new Set([...expected,...s.pending].map(l=>l.id));
  for(const line of lines)if(!line.id){
    do{line.id='wire-'+(++s.seq);}while(ids.has(line.id));
    ids.add(line.id);
  }
  s.lines=lines;s.orphans=orphans;
  const t=bounds(values(s.b));s.ctx.size=[t.x+t.width,t.y+t.height];
  fixed(s);
}
export function route(s,desired,force=new Set(),size=s.ctx.size,variant=0){
  const {net,lines,orphans}=scan(s.b);
  assert(!orphans.length,'存在残线，请先按实体 ID 清理或补齐 '+orphans.join(','));
  const nodes=new Set(net.machines.map(e=>e.id));
  net.routes=desired.map(l=>{
    const index=lines.findIndex(x=>precise(x,l)),old=net.routes[index];
    assert(nodes.has(l.from)&&nodes.has(l.to)&&l.from!==l.to,'连线端点应为两个设备或物流节点 '+l.id);
    const port=(id,dir,v)=>{
      if(v==null)return;
      const p=ports(machine(s,id),dir).find(t=>t.key===v&&t.kind===l.kind);
      assert(p,id+' 无对应端口 '+v);return p;
    };
    return {...l,path:old?.path??[],source:port(l.from,'output',l.out),target:port(l.to,'input',l.in),
      force:!old||force.has(l.id)};
  });
  let layout;
  for(let i=0;i<4&&!layout;i++)layout=arrange(net,s.b,net.machines,size,(i+variant)%4);
  assert(layout,'没有可用的物流路径，请检查空间、端口或调整布线顺序 '+[...force].join(','));
  const entities=[...net.machines];
  for(const tile of layout.grid.logistics()){
    const {x,y}=tile.position,kind=tile.id.startsWith('belt')?'belt':'pipe';
    const old=net.original.get(kind+'/'+x+'/'+y);
    if(old&&old.definitionId===tile.definitionId&&(old.rotation===tile.rotation||tile.definitionId.endsWith('_connector')))entities.push(old);
    else{
      do{tile.id='grid-'+(++s.seq);}while(Object.hasOwn(s.b.entities,tile.id));
      entities.push(tile);
    }
  }
  const map=Object.fromEntries(entities.map(e=>[e.id,e]));
  s.b.entityOrder=s.b.entityOrder.filter(id=>Object.hasOwn(map,id)).concat(entities.filter(e=>!Object.hasOwn(s.b.entities,e.id)).map(e=>e.id));
  s.b.entities=map;
  refresh(s,desired,true);
}
export function detach(s,ids,pending){
  const removed=s.lines.filter(l=>ids.has(l.id));
  if(!removed.length)return;
  assert(!removed.some(l=>l.cells.length===0),'直连的物流节点需要移动或旋转后才能断开');
  route(s,s.lines.filter(l=>!ids.has(l.id)));
  if(pending)s.pending.push(...removed.map(({cells,...line})=>line));
}

function emptyAreas(free,box,fit){
  const left=new Set(free),groups=[],rectangles=[],usable=new Set(),[fw,fh]=fit;
  const at=(x,y)=>x+','+y;
  while(left.size){
    const start=left.values().next().value,queue=[start];left.delete(start);
    let border=false;
    for(const k of queue){
      const [x,y]=k.split(',').map(Number);
      if(x===box.x||y===box.y||x===box.x+box.width-1||y===box.y+box.height-1)border=true;
      for(const q of [at(x-1,y),at(x+1,y),at(x,y-1),at(x,y+1)])if(left.delete(q))queue.push(q);
    }
    groups.push({area:queue.length,hole:!border,cells:queue});
  }
  // Histogram stack: enumerate maximal free rectangles, not just empty components.
  const heights=Array(box.width+1).fill(0);
  for(let y=box.y;y<box.y+box.height;y++){
    const stack=[];
    for(let i=0;i<=box.width;i++){
      const h=heights[i]=free.has(at(box.x+i,y))?heights[i]+1:0;
      let from=i;
      while(stack.length&&stack.at(-1).h>h){
        const last=stack.pop(),height=last.h;
        from=last.from;
        const width=i-from,x=box.x+from,top=y-height+1;
        if(width<fw||height<fh)continue;
        let down=true;
        for(let j=x;j<x+width&&down;j++)down=free.has(at(j,y+1));
        if(down)continue;
        rectangles.push({x,y:top,width,height,area:width*height});
        for(let j=x;j<x+width;j++)for(let t=top;t<=y;t++)usable.add(at(j,t));
      }
      if(h&&(!stack.length||h>stack.at(-1).h))stack.push({from,h});
    }
  }
  return {groups,rectangles:rectangles.sort((a,b)=>b.area-a.area),unusable:[...free].filter(x=>!usable.has(x)),fit};
}
export function space(s,q={},brief=false){
  const all=values(s.b),box=q.region?region(q.region,s.b.baseId):bounds(all);
  const devices=new Set(),wires=new Set(),map=new Map(),edges={left:[],top:[],right:[],bottom:[]};
  for(const e of all){
    const t=rect(e);if(!overlap(t,box))continue;
    const layer=logistics(e)?wires:devices;
    for(let x=Math.max(t.x,box.x);x<Math.min(t.x+t.width,box.x+box.width);x++)
      for(let y=Math.max(t.y,box.y);y<Math.min(t.y+t.height,box.y+box.height);y++){
        const k=x+','+y;layer.add(k);
        if(!map.has(k))map.set(k,[]);
        map.get(k).push(e.id);
      }
    if(t.x<=box.x)edges.left.push(e.id);
    if(t.y<=box.y)edges.top.push(e.id);
    if(t.x+t.width>=box.x+box.width)edges.right.push(e.id);
    if(t.y+t.height>=box.y+box.height)edges.bottom.push(e.id);
  }
  const ratio=n=>round(n/(box.area||1)),empty=box.area-map.size;
  const result={...box,occupied:map.size,utilization:ratio(map.size),devices:devices.size,deviceRatio:ratio(devices.size),
    lines:map.size-devices.size,lineRatio:ratio(map.size-devices.size),overlap:devices.size+wires.size-map.size,empty,emptyRatio:ratio(empty)};
  if(brief)return result;
  const free=new Set();
  for(let x=box.x;x<box.x+box.width;x++)for(let y=box.y;y<box.y+box.height;y++)if(!map.has(x+','+y))free.add(x+','+y);
  const fit=q.fit??[3,3];
  assert(fit.length===2&&fit.every(x=>Number.isSafeInteger(x)&&x>0),'fit 需要 [宽,高]');
  const blockers=Object.fromEntries(Object.entries(edges).map(([side,entities])=>[side,
    {entities,lines:s.lines.filter(l=>l.cells.some(id=>entities.includes(id))).map(l=>l.id),
      cellsPerStrip:['top','bottom'].includes(side)?box.width:box.height}]));
  const lines=s.lines.filter(l=>!q.region||l.cells.some(id=>overlap(rect(machine(s,id)),box)));
  const gaps=lines.map(l=>{
    const a=machine(s,l.from),b=machine(s,l.to);
    const point=(e,d,k)=>ports(e,d).find(p=>p.key===k).outside;
    const start=point(a,'output',l.out),end=point(b,'input',l.in);
    const lower=l.cells.length?1+Math.abs(start.x-end.x)+Math.abs(start.y-end.y):0;
    const ra=rect(a),rb=rect(b);
    const gap=(x,w,y,h)=>Math.max(0,x-y-h,y-x-w);
    const spacing=gap(ra.x,ra.width,rb.x,rb.width)+gap(ra.y,ra.height,rb.y,rb.height);
    return {id:l.id,from:l.from,to:l.to,start,end,length:l.cells.length,lower,detour:l.cells.length-lower,spacing};
  });
  return {...result,edges,blockers,...emptyAreas(free,box,fit),gaps:gaps.sort((a,b)=>b.length-a.length),
    wideGaps:gaps.filter(x=>x.spacing>1),detours:gaps.filter(x=>x.detour>0),orphanCells:s.orphans.filter(id=>overlap(rect(machine(s,id)),box)),
    grid:q.grid?Object.fromEntries(map):undefined};
}
