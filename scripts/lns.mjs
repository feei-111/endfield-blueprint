// 局部重排直接读取已验收蓝图。设备 ID、端口选择和场景测点不依赖 EDA 的临时种子。
import {randomUUID} from 'node:crypto';
import * as E from './engine.mjs';
import {registry as r,rect,definition} from './planning.mjs';
import {inspect} from './verify.mjs';
import {Router} from './routing.mjs';

const edges=['NORTH','EAST','SOUTH','WEST'];
const ports=(e,dir)=>E.getPlannerPorts(r,e,definition(e),dir);
const at=(kind,x,y)=>kind+'/'+x+'/'+y;
const channel=(kind,{x,y},d)=>at(kind,x,y)+'/'+d;
const straight=/^(belt|pipe)_(straight|turn_cw|turn_ccw)_1x1$/;
const crossing=id=>id==='log_connector'||id==='pipe_connector';
const bus=e=>e.definitionId==='log_hongs_bus'||e.definitionId==='log_hongs_bus_source';
const station=e=>e.definitionId==='unloader_1'||e.definitionId==='loader_1';
const junction=e=>r.queries.isBeltFamily(e.definitionId)||r.queries.isPipeFamily(e.definitionId);

// 普通直线、转弯和桥拆成路径；有设置的物流器件、分汇流、阀门作为独立节点。
// 拒绝孤线或外部连接不明的图，不能为压缩面积默默去掉一条支路。
export function extractNetwork(b,{partial=false}={}){
  const machines=[],routes=[],ends=new Map(),pieces=new Map(),used=new Set(),original=new Map();
  for(const e of Object.values(b.entities)){
    const {definitionId:id,position:{x,y}}=e;
    const bridge=crossing(id);
    if((straight.test(id)||bridge)&&Object.keys(e.config).length===0){
      const [first]=ports(e,'input'),kind=first.kind;
      const key=at(kind,x,y);
      if(pieces.has(key))return;
      pieces.set(key,{bridge,d:edges.indexOf(first.edge)^2,z:edges.indexOf(ports(e,'output')[0].edge)});
      original.set(key,e);
    }else{
      machines.push(e);
      for(const port of ports(e,'input')){
        ends.set(channel(port.kind,port.cell,edges.indexOf(port.edge)^2),{e,port});
      }
    }
  }
  for(const e of machines)for(const source of ports(e,'output')){
    const {kind}=source;
    let {x,y}=source.outside,d=edges.indexOf(source.edge);
    const path=[];
    while(true){
      const key=at(kind,x,y),p=pieces.get(key);
      if(!p||(!p.bridge&&p.d!==d))break;
      const lane=key+'/'+(d%2);
      if(used.has(lane)){if(partial)break;return;}
      used.add(lane);
      const z=p.bridge?d:p.z;
      path.push({x,y,d,z});
      x+=[0,1,0,-1][z]; y+=[-1,0,1,0][z]; d=z;
    }
    const end=ends.get(channel(kind,{x,y},d));
    if(!end){if(path.length&&!partial)return;continue;}
    if(!path.length&&!junction(e)&&!junction(end.e))continue;
    routes.push({kind,from:e.id,to:end.e.id,source,target:end.port,path});
  }
  if(!partial)for(const key of pieces.keys())if(!used.has(key+'/0')&&!used.has(key+'/1'))return;
  return {machines,routes,original};
}

const moved=(e,pose)=>pose?{...e,position:{x:pose.x,y:pose.y},rotation:pose.rotation??e.rotation}:e;
const same=(a,b)=>a.x===b.x&&a.y===b.y;
function endpoint(grid,e,dir,port){
  const list=grid.get(e.id,dir,port.kind);
  // 仅无筛选及优先级的普通固体加工设备可以重选端口。
  if(port.kind==='belt'&&!junction(e)&&!Object.keys(e.config).some(key=>key.startsWith('portGroups[')))return list;
  const index=ports(e,dir).filter(q=>q.kind===port.kind)
    .findIndex(q=>q.groupIndex===port.groupIndex&&q.portIndex===port.portIndex);
  return index<0?[]:[list[index]];
}

function project(route,a,c,cut,b){
  const {from,to,path}=route;
  if(a.rotation!==b.entities[from].rotation||c.rotation!==b.entities[to].rotation)return;
  const dx=a.position.x-b.entities[from].position.x,dy=a.position.y-b.entities[from].position.y;
  const ex=c.position.x-b.entities[to].position.x,ey=c.position.y-b.entities[to].position.y;
  if(dx===ex&&dy===ey)return dx||dy?path.map(q=>({...q,x:q.x+dx,y:q.y+dy})):path;
  if(!cut||!path.length)return;
  const {axis,gap,cut:start}=cut;
  const result=[];
  for(const q of path){
    if(q[axis]<start)result.push(q);
    else if(q[axis]>=start+gap)result.push({...q,[axis]:q[axis]-gap});
  }
  // 整段直带可以删掉中间格。碰到转弯、失去端口或被压成空路径则重新布线。
  let x=path[0].x+dx,y=path[0].y+dy,d=path[0].d;
  for(const q of result){
    if(x!==q.x||y!==q.y||d!==q.d)return;
    d=q.z;x+=[0,1,0,-1][d];y+=[-1,0,1,0][d];
  }
  const {cell,edge}=route.target;
  if(result.length&&cell.x+ex===x&&cell.y+ey===y&&d===(edges.indexOf(edge)^2))return result;
}

export function arrange(network,b,placed,size,variant,cut){
  const [width,height]=size;
  const grid=new Router(size,placed);
  const machines=new Map(placed.map(e=>[e.id,e])),pending=[];
  let shortened=0;
  const layers={belt:grid.free,pipe:grid.free.slice()};
  for(const e of placed){
    if(!definition(e).placementBehaviors.some(q=>q.type==='allow-pipe-overlap'))continue;
    const t=rect(e);
    for(let y=t.y;y<t.y+t.height;y++)for(let x=t.x;x<t.x+t.width;x++)layers.pipe[grid.at(x,y)]=1;
  }
  const free=(k,d,z,kind)=>{
    const old=grid[kind][k],other=grid[kind==='pipe'?'belt':'pipe'][k];
    return layers[kind][k]&&!(kind==='belt'&&other?.bridge)&&
      (!old||!old.bridge&&d===z&&old.d===old.z&&((d^old.d)&1)&&(kind==='belt'||!other&&layers.belt[k]));
  };
  for(const route of network.routes){
    const {from,to,kind}=route;
    const path=!route.force&&project(route,machines.get(from),machines.get(to),cut,b);
    if(!path||path.some(({x,y,d,z})=>x<0||x>=width||y<0||y>=height||!free(grid.at(x,y),d,z,kind))){
      pending.push(route);continue;
    }
    if(path.length<route.path.length)shortened++;
    for(const {x,y,d,z} of path){
      const k=grid.at(x,y);
      grid[kind][k]=grid[kind][k]?{bridge:true}:{d,z};
    }
  }
  // 先复用全部未变路径，只在剩余格上重连被拆除的边。
  pending.sort((a,b)=>(a.path.length-b.path.length)*(variant%2?1:-1));
  for(const route of pending){
    const {from,to,source,target,kind}=route,a=machines.get(from),c=machines.get(to);
    const select=(e,dir,port,strict)=>{
      if(!strict&&port)return endpoint(grid,e,dir,port);
      const list=grid.get(e.id,dir,kind);
      const points=ports(e,dir).filter(q=>q.kind===kind);
      return list.filter((_,i)=>{
        const q=points[i];
        if(port)return q.groupIndex===port.groupIndex&&q.portIndex===port.portIndex;
        return e.config['portGroups['+q.groupIndex+'].ports['+q.portIndex+'].acceptRule']?.base?.kind!=='none';
      });
    };
    const out=select(a,'output',source,route.strict),into=select(c,'input',target,route.strict);
    if((junction(a)||junction(c))&&out.some(s=>into.some(t=>t.cell===s.cell-grid.delta[s.dir]&&t.dir===s.dir)))continue;
    const other=kind==='pipe'?'belt':'pipe';
    // 两个独立层共用有向寻路内核。管桥不能与传送带或设备同格。
    const available=layers[kind].slice();
    for(let i=0;i<available.length;i++)if(available[i]&&
      (kind==='belt'?grid[other][i]?.bridge:grid[kind][i]&&(grid[other][i]||!layers.belt[i]))){
      available[i]=0;
    }
    if(!grid.routePorts(out,into,{kind,free:available,reverse:!!(variant&2)}))return;
  }
  return {grid,shortened,rewired:pending.length};
}

function rebuild(p,best,network,placed,size,variant,cut){
  const {b,context}=best;
  if(context.locks && placed.some(e=>Object.hasOwn(context.locks,e.id)&&
    (!same(e.position,b.entities[e.id].position)||e.rotation!==b.entities[e.id].rotation)))return;
  if(context.connections.length||context.run.scene.externalEntities.some(e=>!bus(e)))return;
  if(size.some((v,i)=>!Number.isInteger(v)||v<1||v>p.size[i]))return;
  const [w,h]=size;
  const first=placed.find(station);
  const delta=first?first.position.x-b.entities[first.id].position.x:0;
  for(const e of placed){
    if(!station(e))continue;
    const old=b.entities[e.id];
    if(old.rotation!==e.rotation||old.position.x+delta!==e.position.x||e.position.y!==(old.position.y===0?0:h-1))return;
  }
  let layout;
  try{layout=arrange(network,b,placed,size,variant,cut);}
  catch(e){if(e.message==='设备重叠或越界')return;throw e;}
  if(!layout)return;
  const {grid,rewired,shortened}=layout;
  const result=[...placed];
  for(const e of grid.logistics()){
    const {x,y}=e.position,kind=e.id.startsWith('pipe')?'pipe':'belt';
    const old=network.original.get(at(kind,x,y));
    result.push(old?.definitionId===e.definitionId&&(old.rotation===e.rotation||crossing(e.definitionId))
      ?old:{...e,id:'lns-'+kind+'-'+x+'-'+y});
  }
  const boxes=result.map(rect);
  if(!boxes.some(q=>q.x===0)||!boxes.some(q=>q.y===0)||
     !boxes.some(q=>q.x+q.width===w)||!boxes.some(q=>q.y+q.height===h))return;
  const next=structuredClone(context);
  next.size=size;
  for(const e of next.run.scene.externalEntities){e.position.y+=h-context.size[1];e.position.x+=delta;}
  const now=new Date().toISOString();
  const entities=Object.fromEntries(result.map(e=>[e.id,e]));
  // 避免重排时改变保留实体的处理顺序。
  const entityOrder=b.entityOrder.filter(id=>entities[id]);
  entityOrder.push(...result.filter(e=>!b.entities[e.id]).map(e=>e.id));
  const output={...b,entities,entityOrder,blueprintId:randomUUID(),updatedAt:now,createdAt:now,
    description:b.description.replace(/范围：\d+\s*×\s*\d+/,'范围：'+size.join(' × '))};
  try{inspect(output,p,next);}
  catch(e){
    if(e instanceof TypeError||e instanceof ReferenceError)throw e;
    return;
  }
  const movedCount=placed.filter(e=>!same(e.position,b.entities[e.id].position)||e.rotation!==b.entities[e.id].rotation).length;
  // 原图可能已做分流修复，由不变的设备 ID 更新坐标，不继承旧图的搜索种子与线路。
  const relocated=(name,pos)=>pos&&placed.find(e=>e.definitionId===name&&same(b.entities[e.id].position,pos))?.position;
  const changes=best.changes?.flatMap(change=>{
    const splitter=relocated('log_splitter',change.splitter),merger=relocated('log_converger',change.merger);
    return splitter&&merger?[{...change,splitter,merger}]:[];
  });
  return {method:'lns',saved:E.serializeBlueprintDocumentForTransfer(output),context:next,count:result.length,
    changes:changes?.length?changes:undefined,
    outline:{width:w,height:h},variant,localInfo:{moved:movedCount,rewired,shortened,kept:network.routes.length-rewired-shortened}};
}

export function reroute(p,best,poses,{size,variant=0}){
  const network=extractNetwork(best.b);
  if(!network)return;
  return rebuild(p,best,network,network.machines.map(e=>moved(e,poses[e.id])),size,variant);
}

const transform=(e,axis,offset)=>({...e,position:{...e.position,[axis]:e.position[axis]-offset}});
const overlap=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;

// 选择横纵切口。切口两边保持相对位置，只拆出横跨切口的设备及与它们相关的路径。
function *cuts(network,size,variant,locks={}){
  const options=[],[width,height]=size;
  const shapes=network.machines.map(e=>({e,t:rect(e)}));
  for(const axis of ['x','y']){
    const edge=axis==='x'?'width':'height',length=axis==='x'?width:height;
    const maxGap=Math.min(length-1,1+Math.floor(length/8));
    for(let gap=1;gap<=maxGap;gap++){
      const next=axis==='x'?[width-gap,height]:[width,height-gap];
      for(let cut=0;cut<=length-gap;cut++){
        const loose=[],fixed=[];
        for(const {e,t} of shapes){
          if(loose.length>3)break;
          if(t[axis]+t[edge]<=cut)fixed.push(e);
          else if(Object.hasOwn(locks,e.id))break;
          else if(t[axis]>=cut+gap)fixed.push(transform(e,axis,gap));
          else if(station(e))break;
          else loose.push(e);
        }
        if(loose.length>3||loose.length+fixed.length!==shapes.length)continue;
        const loss=width*height-next[0]*next[1];
        options.push({loose,fixed,axis,cut,gap,next,loss});
      }
    }
  }
  options.sort((a,b)=>a.loose.length-b.loose.length||b.loss-a.loss||a.cut-b.cut);
  for(let i=0;i<options.length;i++)yield options[(i+variant%Math.max(1,Math.min(options.length,7)))%options.length];
}

// 小范围深度优先回填。先放可行位置较少的设备；按位移和旋转代价排序。
function *refill({fixed,loose,next,axis,gap},variant){
  const [w,h]=next,boxes=fixed.map(rect);
  const menus=loose.map(e=>{
    const old=rect(e),items=[];
    for(let turn=0;turn<(e.definitionId==='power_diffuser_1'?1:4);turn++){
      const rotation=(e.rotation+turn*90)%360;
      const width=turn%2?old.height:old.width,height=turn%2?old.width:old.height;
      for(let y=0;y<=h-height;y++)for(let x=0;x<=w-width;x++){
        const dx=Math.abs(x-old.x+(axis==='x'?gap/2:0)),dy=Math.abs(y-old.y+(axis==='y'?gap/2:0));
        if(dx+dy>12&&e.definitionId!=='power_diffuser_1')continue;
        const t={x,y,width,height};
        if(boxes.some(b=>overlap(b,t)))continue;
        const cost=dx+dy+Number(turn!==0)*(1+variant%3);
        items.push({t,cost,pose:moved(e,{x,y,rotation})});
      }
    }
    return items.sort((a,b)=>a.cost-b.cost);
  }).sort((a,b)=>a.length-b.length);
  function *step(i){
    if(i===menus.length){yield fixed;return;}
    for(const {t,pose} of menus[i].slice(0,24)){
      if(i&&boxes.some(b=>overlap(b,t)))continue;
      fixed.push(pose);boxes.push(t);
      yield*step(i+1);
      fixed.pop();boxes.pop();
    }
  }
  yield*step(0);
}

export function lns(p,best,{variant=0,deadline=Infinity,limit=450}={}){
  if(Date.now()>=deadline||limit<=0)return;
  const network=extractNetwork(best.b),ctx=best.context;
  if(!network||ctx.connections.length||ctx.run.scene.externalEntities.some(e=>!bus(e)))return;
  let tries=0,choice;
  const seen=new Set();
  for(const cut of cuts(network,ctx.size,variant,ctx.locks)){
    if(Date.now()>=deadline)return choice;
    if(choice&&cut.loss<=choice.localInfo.savedCells)continue;
    let budget=0;
    for(const placed of refill(cut,variant)){
      if(tries>=limit||Date.now()>=deadline)return choice;
      if(++budget>16)break;
      const signature=cut.next.join(',')+'|'+placed.map(e=>[e.id,e.position.x,e.position.y,e.rotation].join(',')).join('|');
      if(seen.has(signature))continue;
      seen.add(signature);tries++;
      const result=rebuild(p,best,network,placed,cut.next,variant,cut);
      if(!result)continue;
      Object.assign(result.localInfo,{savedCells:cut.loss,axis:cut.axis,cut:cut.cut,gap:cut.gap,loose:cut.loose.length,tries});
      choice=result;
      break;
    }
  }
  return choice;
}
