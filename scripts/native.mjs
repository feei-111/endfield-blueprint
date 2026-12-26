import {budget} from './cost.mjs';
import {spawn} from 'node:child_process';
import {nativePath} from './platform.mjs';
import {existsSync,mkdirSync,writeFileSync,statSync} from 'node:fs';
import {join,resolve,dirname,relative} from 'node:path';
import * as E from './engine.mjs';
import {registry as r,rect,definition,requireThat as assert} from './planning.mjs';
import {values,ports,ranges,inside,same,bounds} from './design-graph.mjs';
import {read} from './design-state.mjs';
import {decode} from './verify.mjs';
import {network,loadSource,formationsOf,graphWithPins} from './native-network.mjs';

export function invoke(input){
  const exe=nativePath();
  if(!exe)throw Error('未安装原生几何求解器，请按 references/native-stages.md 构建');
  return new Promise((resolve,reject)=>{
    const child=spawn(exe,[],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    let stdout='',stderr='';
    child.stdout.setEncoding('utf8').on('data',s=>stdout+=s);
    child.stderr.setEncoding('utf8').on('data',s=>stderr+=s);
    child.on('error',reject);
    child.stdin.on('error',err=>{if(err.code!=='EPIPE')reject(err);});
    child.on('close',code=>{
      try{
        const result=JSON.parse(stdout);
        if(code||result.error||result.version!==1)throw Error(result.error??'求解器退出 '+code);
        resolve(result);
      }catch(e){reject(Error(stderr||e.message));}
    });
    child.stdin.end(JSON.stringify(input));
  });
}

const edgeKey=l=>JSON.stringify([l.kind,l.from,l.out,l.to,l.in]);
const pt=p=>[p.x,p.y];
const cardinal=(p,q)=>Math.abs(p[0]-q[0])+Math.abs(p[1]-q[1]);
const pointId=p=>p.join(',');
const pin=(e,dir,id,kind)=>{
  const port=ports(e,dir).find(p=>p.key===id&&p.kind===kind);
  assert(port,'设备端口已变化 '+e.id+'/'+id);
  return pt(port.outside);
};
function project(n,b){
  const fields=formationsOf(values(b));
  assert(fields.length===n.formations.length,'投射区域数变化');
  const mapped=new Map();
  for(const f of n.formations){
    const t=fields.find(a=>same(a.emitters,f.emitters));
    assert(t&&t.effect===f.effect,'阵列投射成员或层数变化 '+f.id);
    const [x,y,w,h]=t.box;
    assert(x>=0&&y>=0&&x+w<=n.board[0]&&y+h<=n.board[1],'投射越界 '+f.id);
    const q=f.emitters[0].id;
    const rotation=(b.entities[q].rotation-n.devices.find(d=>d.id===q).rotation+360)%360;
    mapped.set(f.id,{...f,box:t.box,rotation});
  }
  return mapped;
}
function rotateLane(cross,old,f){
  const [x,y,w,h]=old.box;
  return cross.lane.map(([a,b])=>{
    let i=a-x,j=b-y,v=h,u=w;
    for(let k=0;k<f.rotation;k+=90)[i,j,v,u]=[v-1-j,i,u,v];
    return [i+f.box[0],j+f.box[1]];
  });
}
function rebase(n,doc,fields,locks){
  const [w,h]=n.board;
  const occupied=new Map(),pins=new Map();
  for(const e of values(doc)){
    const t=rect(e);
    for(let y=t.y;y<t.y+t.height;y++)for(let x=t.x;x<t.x+t.width;x++){
      const k=x+','+y;if(!occupied.has(k))occupied.set(k,[]);
      occupied.get(k).push(e);
    }
  }
  const active=graphWithPins(doc,locks).lines.map(edgeKey).sort();
  const direct=n.edges.filter(l=>!l.cells.length).map(edgeKey).sort();
  assert(same(active,direct),'零长度连接丢失或引入意外直连');
  let distance=0,blocked=0;
  const pending=[];
  for(const l of n.edges){
    if(!l.cells.length)continue;
    const fromCell=pin(doc.entities[l.from],'output',l.out,l.kind),toCell=pin(doc.entities[l.to],'input',l.in,l.kind);
    const crossings=l.crossings.map(t=>({id:t.id,lane:rotateLane(t,n.formations.find(f=>f.id===t.id),fields.get(t.id))}));
    const waypoints=[fromCell,...crossings.flatMap(t=>t.lane),toCell];
    for(let i=1;i<waypoints.length;i++)distance+=cardinal(waypoints[i-1],waypoints[i]);
    for(const p of [fromCell,toCell]){
      assert(p[0]>=0&&p[1]>=0&&p[0]<w&&p[1]<h,'端口朝向场外 '+l.id);
      const key=l.kind+'/'+pointId(p);
      for(const e of occupied.get(pointId(p))??[]){
        const permits=definition(e).placementBehaviors.some(o=>o.type==='allow-'+l.kind+'-overlap');
        assert(permits,'接线格被占用 '+l.id+' '+e.id);
      }
      const prior=pins.get(key);
      const id=p===fromCell?l.from:l.to;
      const side=ports(doc.entities[id],p===fromCell?'output':'input').find(q=>q.key===(p===fromCell?l.out:l.in)).edge;
      const axis=side==='NORTH'||side==='SOUTH'?1:2;
      if(prior&&!prior.has(l.id)&&[...prior.values()].some(existing=>existing&axis))blocked++;
      const rows=prior??new Map();
      rows.set(l.id,(rows.get(l.id)??0)|axis);
      pins.set(key,rows);
    }
    const {cells,corridor,...edge}=l;
    pending.push({...edge,fromCell,toCell,crossings});
  }
  // Two different nets can use the same endpoint tile on a perpendicular bridge.
  // Check both required axes before permitting a second reservation.
  assert(!blocked,'端口争用同层接线格 '+blocked);
  return {pending,direct:direct.length,reserved:pins.size,distance};
}

// Use the original IndustrialPlanner rules after serialization. A geometry
// candidate cannot pass this test by omitting a machine or changing its recipe.
export function verifyPlacement(source,n,poses){
  const {b}=source,[w,h]=n.board;
  const locks=new Set(n.devices.filter(d=>d.locked).map(d=>d.id));
  assert(Object.keys(poses).length===n.devices.length,'实体数变化');
  let moved=0,rotated=0;
  const entities=Object.fromEntries(n.devices.map(d=>{
    const e=b.entities[d.id],p=poses[d.id];
    assert(p&&Number.isInteger(p.x)&&Number.isInteger(p.y)&&[0,90,180,270].includes(p.rotation),'无效位置 '+d.id);
    const copy={...e,position:{x:p.x,y:p.y},rotation:p.rotation};
    assert(!d.locked||same(copy,e),'锁定设备已变化 '+d.id);
    assert(inside(rect(copy),{x:0,y:0,width:w,height:h}),'设备越界 '+d.id);
    if(!same(copy.position,e.position))moved++;
    if(copy.rotation!==e.rotation)rotated++;
    return [d.id,copy];
  }));
  const draft={...b,entities,entityOrder:n.devices.map(d=>d.id)};
  const doc=decode(E.serializeBlueprintDocumentForTransfer(draft));
  assert(same(entities,doc.entities)&&same(draft.entityOrder,doc.entityOrder)&&same(b.slotLinks,doc.slotLinks),'原生回读改变了设备或仓库链接');
  const all=values(doc);
  const scene=E.createPlannerPlacementScene(r,{blueprint:doc,scene:{externalEntities:n.external,
    externalSlotLinks:[],initialSlots:[],scheduledSlots:[],powerMode:'infinite'}});
  const checks=E.resolvePlacementValidations({document:scene,workspace:{registry:r,state:E.createWorkspaceState()},state:E.createEditorStateReadWrite()});
  const bad=Object.entries(checks).filter(([,v])=>!v.canPlace);
  assert(!bad.length,'放置冲突 '+bad.slice(0,3).map(([id,v])=>id+' '+v.reasons.map(q=>q.message).join()).join(' / '));
  const powered=E.collectPoweredEntityIds(all,r.entityDefinitions);
  const consumers=all.filter(e=>definition(e).requiresPower);
  for(const e of consumers)assert(powered.has(e.id),'未供电 '+e.id);
  for(const g of n.gas){
    const area=ranges(doc.entities[g.source]).find(a=>a.kind==='gas');
    assert(area&&inside(rect(doc.entities[g.target]),area),'环境覆盖不全 '+g.target);
  }
  const limits=E.collectBaseFacilityUsage({registry:r,document:{...E.createWorldDocument({baseId:b.baseId}),
    entities,entityOrder:doc.entityOrder,slotLinks:doc.slotLinks},relatedDocuments:[]});
  for(const a of limits.maps)for(const key of ['deviceCount','pressure'])
    assert(a[key+'Limit']==null||a[key]<=a[key+'Limit'],'超出基地限制 '+key);
  for(const a of [...limits.regionFacilities,...limits.areas.flatMap(a=>a.facilities)])assert(a.count<=a.limit,'设备超限 '+a.definitionId);
  for(const spec of [n.spec,n.requirements])if(spec)budget(doc,spec,true,limits);
  const fields=project(n,doc);
  const {pending,...contacts}=rebase(n,doc,fields,locks);
  const geometry={format:'endfield-geometry/1',stage:2,productionVerified:false,board:n.board,draft:doc,
    locks:[...locks],formations:[...fields.values()],pending};
  const checksSummary={bounds:bounds(all),moved,rotated,locked:locks.size,placementErrors:0,unpowered:0,powered:consumers.length,
    gas:n.gas.length,formations:fields.size,crossings:pending.reduce((s,e)=>s+e.crossings.length,0),
    slotLinks:doc.slotLinks.length,verifiedRoundTrip:true,pending:pending.length,...contacts,limits:limits.maps};
  return {geometry,checks:checksSummary};
}

// A necessary geometric check only. Shared corridors, turns and bandwidth are
// intentionally left to phase 3. No path is synthesized here.
export function accessibility(n,geometry){
  const [w,h]=n.board,doc=geometry.draft;
  const disconnected=[];
  for(const kind of ['belt','pipe']){
    const labels=new Int32Array(w*h);
    for(const e of values(doc)){
      if(definition(e).placementBehaviors.some(x=>x.type==='allow-'+kind+'-overlap')&&
        !(kind==='belt'?r.queries.isBeltFamily(e.definitionId):r.queries.isPipeFamily(e.definitionId)))continue;
      const t=rect(e);
      for(let y=t.y;y<t.y+t.height;y++)for(let x=t.x;x<t.x+t.width;x++)labels[y*w+x]=-1;
    }
    const q=new Int32Array(w*h);
    let label=0;
    for(let i=0;i<labels.length;i++){
      if(labels[i])continue;
      let head=0,tail=0;
      labels[i]=++label;q[tail++]=i;
      while(head<tail){
        const k=q[head++];
        const add=a=>{if(!labels[a]){labels[a]=label;q[tail++]=a;}};
        if(k%w)add(k-1);if(k%w<w-1)add(k+1);
        if(k>=w)add(k-w);if(k<w*(h-1))add(k+w);
      }
    }
    for(const l of geometry.pending.filter(e=>e.kind===kind)){
      const pins=[l.fromCell,...l.crossings.flatMap(t=>t.lane),l.toCell].map(([x,y])=>labels[y*w+x]);
      if(pins.some(x=>x<=0||x!==pins[0]))disconnected.push(l.id);
    }
  }
  return disconnected;
}

const write=(dir,file,data)=>writeFileSync(join(dir,file),JSON.stringify(data)+'\n');
function parameters(file,opt){
  const filePath=resolve(file);
  if(!statSync(filePath).isDirectory()){
    const data=read(filePath);
    if(data.source&&!data.entities&&!data.b&&!data.blueprint){
      assert(!opt,'规格文件和独立选项不能同时使用');
      const {source,constraints,...overrides}=data;
      const base=constraints?read(resolve(dirname(filePath),constraints)):{};
      assert(!Object.keys(overrides).some(k=>Object.hasOwn(base,k)),'不能覆盖约束文件已有字段');
      return {source:resolve(dirname(filePath),source),options:{...base,...overrides}};
    }
  }
  return {source:filePath,options:typeof opt==='string'?(opt.trim().startsWith('{')?JSON.parse(opt):read(opt)):opt??{}};
}
function knobs(o){
  const fields=['board','allWithin','maxSize','base','lock','maxPower','maxDevices','reservedDevices','objective','exactCounts','required','equipment','maxResources','targets',
    'seed','islands','islandArea','seconds','attempts','clearance','gasClear','reserveArrays','preserveGroups'];
  assert(o&&typeof o==='object'&&!Array.isArray(o),'选项应为 JSON 对象');
  for(const k of Object.keys(o))assert(fields.includes(k),'无法识别的几何参数 '+k);
  for(const k of ['islands','gasClear','reserveArrays'])assert(o[k]===undefined||typeof o[k]==='boolean',k+' 须为布尔值');
  for(const k of ['seed','islandArea','attempts','seconds','clearance'])if(k in o)
    assert(Number.isInteger(o[k])&&o[k]>=(['attempts','seconds'].includes(k)?1:0)&&o[k]<=2147483647,'求解参数无效 '+k);
  assert(!o.lock||Array.isArray(o.lock)&&o.lock.every(x=>typeof x==='string'),'lock 应为设备 ID 数组');
  assert(!o.preserveGroups||Array.isArray(o.preserveGroups)&&o.preserveGroups.every(g=>Array.isArray(g)&&g.length&&g.every(id=>typeof id==='string')),'preserveGroups 需要设备 ID 数组的列表');
  return {preserveGroups:o.preserveGroups??[],reserveArrays:o.reserveArrays??false,seed:o.seed??1,islands:o.islands??false,islandArea:o.islandArea??220,
    seconds:o.seconds??30,attempts:o.attempts??80,clearance:o.clearance??0,gasClear:o.gasClear??false};
}
function verdict(n,checked){
  const disconnected=accessibility(n,checked.geometry);
  return {...checked.checks,outside:0,disconnected:disconnected.length,disconnectedIds:disconnected};
}
export async function feasibility(file,out,opt){
  assert(file&&out,'feasibility 需要源蓝图或规格和输出目录');
  const {source,options}=parameters(file,opt),params=knobs(options),dir=resolve(out);
  const src=loadSource(source),n=network(src,options);
  const raw=await invoke({...n,...params});
  // Include the unchanged source as a reference candidate when a tighter
  // placement cannot clear the necessary channel bounds.
  if((!raw.solution.found||!raw.solution.capacity.feasible||raw.solution.disconnected)&&!raw.input.outside.length){
    const original=Object.fromEntries(n.devices.map(d=>[d.id,{x:d.box[0],y:d.box[1],rotation:d.rotation}]));
    try{
      const initial=verifyPlacement(src,n,original);
      const {routingInput}=await import('./native-route.mjs');
      const {capacity}=await invoke(routingInput(n,initial.geometry,{inspectWidth:true}));
      if(capacity.feasible&&!accessibility(n,initial.geometry).length){
        const s=raw.solution;
        s.rejectedWidth=s.capacity?.worstDeficit;
        if(!s.found){s.searchFailure=s.reason;delete s.reason;s.found=true;}
        s.poses=original;
        s.capacity=capacity;
        s.referencePlacement=true;
        s.estimatedDistance=initial.checks.distance;
        s.disconnected=0;
      }
    }catch(e){raw.solution.referenceRejected=e.message;}
  }
  const {poses,...solver}=raw.solution;
  const report={stage:2,pass:false,geometryPass:false,productionVerified:false,source:relative(dir,source)||'.',
    board:n.board,options,network:{entities:raw.input.entities,devices:n.devices.length,tracks:n.tracks.length,
      edges:n.edges.length,formations:n.formations.length,outside:raw.input.outside.length,occupied:raw.input.occupied},
    solver:{...solver,elapsedMs:raw.ms}};
  mkdirSync(dir,{recursive:true});
  if(solver.capacity){
    write(dir,'capacity.json',solver.capacity);
    const {cuts,...summary}=solver.capacity;
    report.solver.capacity={...summary,worst:cuts[0]};
  }
  write(dir,'network.json',n);
  write(dir,'solver.json',raw);
  if(poses){
    try{
      const checked=verifyPlacement(src,n,poses);
      report.checks=verdict(n,checked);
      assert(checked.checks.distance===solver.estimatedDistance,'穿阵距离与原生结果不一致');
      assert(report.checks.disconnected===solver.disconnected,'连通域与原生结果不一致');
      report.geometryPass=true;
      report.widthPass=solver.capacity.feasible;
      report.pass=report.widthPass&&!report.checks.disconnected;
      if(!report.pass)report.reason=report.widthPass?'端口不连通':'存在必经截面过窄，需重新摆位';
      report.nextStage={pendingRouting:report.checks.pending,directConnections:report.checks.direct,routeWork:'phase-3'};
      write(dir,'geometry.json',checked.geometry);
    }catch(e){report.reason=e.message;}
  }else report.reason=solver.reason;
  writeFileSync(join(dir,'geometry-report.json'),JSON.stringify(report,null,2)+'\n');
  return report;
}

export function checkGeometry(dir){
  assert(dir,'geometry-check 需要成果目录');
  const root=resolve(dir),report=read(join(root,'geometry-report.json'));
  assert(report.geometryPass&&report.stage===2,'该目录没有通过验收的几何候选');
  const geometry=read(join(root,'geometry.json'));
  const src=loadSource(resolve(root,report.source)),n=network(src,report.options);
  assert(same(JSON.parse(JSON.stringify(n)),read(join(root,'network.json'))),'原图或网络约束已变化');
  const raw=read(join(root,'solver.json'));
  const checked=verifyPlacement(src,n,raw.solution.poses);
  const expected=checked.geometry;
  assert(same(geometry.draft.entities,expected.draft.entities)&&same(geometry.draft.entityOrder,expected.draft.entityOrder)&&
    same(geometry.draft.slotLinks,expected.draft.slotLinks)&&geometry.draft.baseId===expected.draft.baseId,'几何文件被修改');
  assert(same({...geometry,draft:null},JSON.parse(JSON.stringify({...expected,draft:null}))),'端口、锁定或待布线数据不符');
  const checks=verdict(n,checked);
  assert(same(JSON.parse(JSON.stringify(checks)),report.checks),'几何复核与报告不符');
  const result={...report,checks,rechecked:true};
  if(report.widthPass!==undefined)assert(report.widthPass===raw.solution.capacity.feasible,'通道检查与原报告不一致');
  write(root,'geometry-recheck.json',result);
  return result;
}
