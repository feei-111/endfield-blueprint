import * as E from './engine.mjs';
import {registry as r,definition,rect,requireThat as assert,itemId} from './planning.mjs';
import {values,refresh,fixed,route,logistics,overlap,inside,region,ports} from './design-graph.mjs';
import {sync,source,output,open,planOf} from './design-state.mjs';
import {insert,partOf,readPart} from './parts.mjs';

export function merge(s,q){
  const part=q.source?partOf(open({source:q.source}).b,{},null):readPart(q.name,q.library);
  const added=insert(s.b,part,q);
  for(const id of added){
    const e=s.b.entities[id];
    assert(!Object.keys(e.config).some(k=>k.endsWith('.ignoreStock')&&e.config[k]&&!source(e)),'模块包含非法无限库存 '+id);
  }
  refresh(s);sync(s);
  for(const edge of q.connect??[]){
    const id=edge.id??'wire-'+(++s.seq);
    assert(typeof id==='string'&&id&&!(id in Object.prototype)&&![...s.lines,...s.pending].some(l=>l.id===id),'重复线路 ID '+id);
    route(s,[...s.lines,{id,from:edge.from,to:edge.to,kind:edge.kind??'belt',in:edge.in,out:edge.out,strict:!!(edge.out||edge.in)}],new Set([id]));
  }
  return {module:part.name,count:added.length};
}

// Replace two isolated warehouse legs with a single physical path. Reject shared
// terminals, locked cells and mismatched material instead of deleting branches.
export function direct(s,q){
  const pairs=q.pairs??[q],remove=new Set(),drop=new Set(),links=[];
  assert(Array.isArray(pairs)&&pairs.length&&!s.pending.length,'需要完整线路和非空的直供配对');
  for(const pair of pairs){
    const a=s.b.entities[pair.store],b=s.b.entities[pair.pickup];
    assert(a&&b&&output(a)&&source(b),'请指定入仓设备 store 与取货设备 pickup');
    const legs=id=>s.lines.filter(l=>l.from===id||l.to===id);
    const [left]=legs(a.id),[right]=legs(b.id);
    assert(left&&right&&legs(a.id).length===1&&legs(b.id).length===1&&left.to===a.id&&right.from===b.id&&left.kind===right.kind,'不能拆除共享、断开或类型不符的中转端口');
    const item=s.b.slotLinks.find(l=>l.source.entityId===b.id&&l.target.entityId==='warehouse')?.target.slotId;
    assert(!s.ctx.run.probes.some(t=>t.id===item&&t.direction==='input'&&t.entityIds.includes(a.id)),'不能删除目标产物的交付口 '+a.id);
    assert(item&&(!pair.item||itemId(pair.item)===item),'取货物料不匹配');
    const upstream=s.ctx.nodes.find(n=>n.entity.id===left.from);
    const observed=s.last?.lines[left.id]?.end??[];
    if(observed.length)assert(observed.every(t=>t.itemId===item),'入仓实测物料不匹配');
    else assert(upstream?.outputs.some(t=>t.itemId===item)||(!s.spec&&pair.item),'无法确认上游物料');
    for(const id of [a.id,b.id]){
      assert(!s.ctx.locks[id]&&!remove.has(id),'锁定或重复的中转设备 '+id);
      remove.add(id);
    }
    drop.add(left.id);drop.add(right.id);
    links.push({id:left.id,from:left.from,to:right.to,kind:left.kind,out:left.out,in:right.in,strict:left.strict||right.strict});
  }
  assert(!s.b.slotLinks.some(l=>remove.has(l.target.entityId)||remove.has(l.source.entityId)&&l.target.entityId!=='warehouse'),'无法断开其他槽位连接');
  const desired=s.lines.filter(l=>!drop.has(l.id));
  route(s,desired);
  for(const id of remove)delete s.b.entities[id];
  s.b.entityOrder=s.b.entityOrder.filter(id=>!remove.has(id));
  s.b.slotLinks=s.b.slotLinks.filter(l=>!remove.has(l.source.entityId));
  route(s,[...s.lines,...links],new Set(links.map(l=>l.id)));
  s.ctx.nodes=s.ctx.nodes.filter(n=>!remove.has(n.entity.id));
  return {direct:links.map(({id,from,to})=>({id,from,to}))};
}

function legalShift(s,q,id,box){
  return !s.ctx.locks[id]&&(!q.ids||q.ids.includes(id))&&(!box||inside(rect(s.b.entities[id]),box));
}
function near(s,e,box,size,x0,y0){
  const t=rect(e),grid=values(s.b).filter(o=>o.id!==e.id).map(rect);
  const poses=[];
  for(let y=0;y<=size[1]-t.height;y++)for(let x=0;x<=size[0]-t.width;x++){
    const pose={...t,x,y};
    if(box&&!inside(pose,box)||grid.some(b=>overlap(pose,b)))continue;
    poses.push({x,y,d:Math.abs(x-x0)+Math.abs(y-y0)});
  }
  return poses.sort((a,b)=>a.d-b.d);
}
export function placeNear(s,q){
  const e=s.b.entities[q.id],box=q.region&&region(q.region);
  assert(e&&!logistics(e)&&legalShift(s,q,e.id,box),'未知、锁定或区外设备 '+q.id);
  assert([q.x,q.y].every(Number.isSafeInteger),'需要目标 x、y');
  const p=planOf(s),old=s.ctx.size;
  const affected=new Set(s.lines.filter(l=>l.from===e.id||l.to===e.id).map(l=>l.id));
  const options=near(s,e,box,p.size,q.x,q.y);
  for(const {x,y,d} of options.slice(0,40)){
    if(q.radius!=null&&d>q.radius)break;
    const trial=structuredClone(s);
    try{
      route(trial,trial.lines.filter(l=>!affected.has(l.id)));
      trial.b.entities[e.id].position={x,y};
      const t=rect(e);
      route(trial,s.lines,affected,[Math.max(old[0],x+t.width),Math.max(old[1],y+t.height)]);
      fixed(trial);
      Object.assign(s,trial);return {id:e.id,x,y,distance:d};
    }catch(err){if(err instanceof TypeError)throw err;}
  }
  throw Error('邻近位置无法完成布线 '+e.id);
}

// A missing single tile leaves an exposed output and input with matching
// geometry. Recompute the graph to confirm that the repair reduces orphanage.
function fillGap(s,p,q,box){
  const loose=new Set(s.orphans),all=values(s.b);
  const occupied=new Set(all.filter(logistics).map(e=>[e.position.x,e.position.y,r.queries.isPipeFamily(e.definitionId)].join()));
  const dirs=['NORTH','EAST','SOUTH','WEST'];
  const adjacent=new Map();
  for(const e of all)for(const pt of ports(e,'input')){
    const k=[pt.outside.x,pt.outside.y,pt.kind].join();
    if(!adjacent.has(k))adjacent.set(k,[]);
    adjacent.get(k).push({e,pt});
  }
  for(const e of all)for(const out of ports(e,'output')){
    const {x,y}=out.outside,kind=out.kind;
    if(x<0||y<0||x>=p.size[0]||y>=p.size[1]||occupied.has([x,y,kind==='pipe'].join()))continue;
    if(box&&!inside({x,y,width:1,height:1},box))continue;
    for(const {e:target,pt} of adjacent.get([x,y,kind].join())??[]){
      if(!(loose.has(e.id)||loose.has(target.id))||e===target)continue;
      const d=dirs.indexOf(out.edge),z=dirs.indexOf(pt.edge)^2;
      if(d===(z^2))continue;
      const shape=['straight','turn-cw',null,'turn-ccw'][(z-d+4)%4];
      const definitionId=r.queries.resolveLogisticsDefinitionId(kind,shape);
      for(const rotation of [0,90,180,270]){
        const tile={definitionId,position:{x,y},rotation,config:{},tags:[]};
        if(ports(tile,'input')[0].edge!==dirs[d^2]||ports(tile,'output')[0].edge!==dirs[z])continue;
        const trial=structuredClone(s);
        do{tile.id='gap-'+(++trial.seq);}while(tile.id in trial.b.entities);
        trial.b.entities[tile.id]=tile;trial.b.entityOrder.push(tile.id);
        refresh(trial,s.lines);
        if(trial.orphans.length<s.orphans.length){Object.assign(s,trial);return tile.id;}
      }
    }
  }
}

// If a whole short belt is gone, no orphan tiles remain. Only infer
// a missing leg when a unique idle output matches an unsupplied recipe input.
function missingLeg(s,p,box){
  const nodes=s.ctx.nodes.filter(n=>!logistics(s.b.entities[n.entity.id]));
  const used=new Set(s.lines.map(l=>l.from));
  const map=new Map(nodes.map(n=>[n.entity.id,n]));
  for(const node of nodes){
    const to=node.entity.id;
    if(!['production','product'].includes(node.purpose))continue;
    if(box&&!inside(rect(s.b.entities[to]),box))continue;
    for(const input of node.inputs){
      if(s.lines.some(l=>l.to===to&&(!map.has(l.from)||map.get(l.from).outputs.some(t=>t.itemId===input.itemId))))continue;
      const candidates=nodes.filter(n=>n.entity.id!==to&&!used.has(n.entity.id)&&n.outputs.length===1&&n.outputs[0].itemId===input.itemId);
      if(candidates.length!==1)continue;
      const from=candidates[0].entity.id;
      if(box&&!inside(rect(s.b.entities[from]),box))continue;
      const trial=structuredClone(s);
      let id;do{id='wire-'+(++trial.seq);}while(trial.lines.some(l=>l.id===id));
      const link={id,from,to,kind:E.itemLogisticsKind(r,input.itemId)};
      try{
        route(trial,[...trial.lines,link],new Set([id]),trial.ctx.size);
        Object.assign(s,trial);return link;
      }catch(err){if(err instanceof TypeError)throw err;}
    }
  }
}
export function recover(s,p,q){
  const box=q.region&&region(q.region),steps=[];
  for(let n=0;s.orphans.length&&n<8;n++){
    const tile=fillGap(s,p,q,box);assert(tile,'无法自动补齐断带 '+s.orphans.slice(0,4).join());
    steps.push({method:'fill-gap',tile});
  }
  if(s.pending.length){
    const lines=s.pending,ids=new Set(lines.map(l=>l.id));
    s.pending=[];
    let done=false;
    for(const size of [s.ctx.size,p.size]){
      for(const rerouteAll of [false,true]){
        const trial=structuredClone(s);
        try{
          const wanted=[...trial.lines,...lines];
          route(trial,wanted,rerouteAll?new Set(wanted.filter(l=>l.cells?.length||ids.has(l.id)).map(l=>l.id)):ids,size);
          Object.assign(s,trial);done=true;steps.push({method:'reroute',lines:[...ids],rerouteAll});break;
        }catch(e){if(e instanceof TypeError)throw e;}
      }
      if(done)break;
    }
    assert(done,'待接线路无法重连 '+[...ids].join());
  }
  if(q.infer){
    for(let i=0;i<8;i++){
      const leg=missingLeg(s,p,box);
      if(!leg)break;
      steps.push({method:'restore-leg',...leg});
    }
  }
  // Prefer existing posts and the smallest valid footprint. Never move a locked
  // post or change a protected device count. Reject a repair unless coverage improves.
  for(let i=0;i<16;i++){
    const all=values(s.b),loads=all.filter(e=>definition(e).requiresPower);
    const covered=E.collectPoweredEntityIds(all,r.entityDefinitions);
    const missed=loads.filter(e=>!covered.has(e.id));
    if(!missed.length)break;
    const candidates=all.filter(e=>e.definitionId==='power_diffuser_1'&&legalShift(s,q,e.id,box));
    if(!q.ids&&all.filter(t=>t.definitionId==='power_diffuser_1').length<(p.expected.power_diffuser_1??Infinity)){
      let id;do{id='post-'+(++s.seq);}while(id in s.b.entities);
      candidates.push({id,definitionId:'power_diffuser_1',rotation:0,config:{},tags:[],position:{x:0,y:0}});
    }
    let choice;
    for(const e of candidates){
      const other=E.collectPoweredEntityIds(all.filter(t=>t!==e),r.entityDefinitions);
      const need=loads.filter(t=>!other.has(t.id)).map(rect);
      const cost=s.b.entities[e.id]?0:1;
      for(const {x,y,d} of near(s,e,box,p.size,missed[0].position.x,missed[0].position.y)){
        const zone=E.resolveEntityRangeGridRect({entity:{...e,position:{x,y}},definition:definition(e),range:definition(e).ranges.find(t=>t.interactionKind==='power')});
        const loss=need.filter(t=>!overlap(t,zone)).length;
        if(loss>=missed.length)continue;
        const area=Math.max(x+2,s.ctx.size[0])*Math.max(y+2,s.ctx.size[1]);
        const score=loss*1e8+cost*1e6+area*200+d;
        if(!choice||score<choice.score)choice={score,e,x,y};
      }
    }
    assert(choice,'无法在锁定或场地约束下恢复供电 '+missed.map(e=>e.id).slice(0,3));
    const {e,x,y}=choice;
    if(!s.b.entities[e.id])s.b.entityOrder.push(e.id);
    s.b.entities[e.id]={...e,position:{x,y}};
    steps.push({method:'move-power',id:e.id,x,y});
    refresh(s);
  }
  sync(s,p);fixed(s);return steps;
}
