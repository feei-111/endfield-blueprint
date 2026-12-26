// Offline construction aid for the verified city. Never rewrites the source blueprint.
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import assert from 'node:assert/strict'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {compare,schedule,shape} from './walk-plan.mjs'
const here=fileURLToPath(new URL('./',import.meta.url))
const local=existsSync(resolve(here,'../12炉/blueprint.json'))
const source=resolve(here,local?'../../../endfield-blueprint':'../..')
const {definition,label,itemName}=await import(pathToFileURL(resolve(source,'scripts/planning.mjs')))
const {network}=await import(pathToFileURL(resolve(source,'scripts/native-network.mjs')))
const read=file=>JSON.parse(readFileSync(file,'utf8'))
const base=resolve(here,local?'../12炉':'../../tests/fixtures/武陵主城-1.7-开发/高容联合/12炉')+'/'
const trimmed=local?process.argv[2]==='减设备':true
const root=trimmed?resolve(here,local?'../减设备':'../../city/武陵389')+'/':base
const sprites=resolve(process.env.PLANNER_PUBLIC??resolve(source,'../IndustrialPlanner/public'),'3d-top-view')+'/'
const aliases=read(sprites+'body-aliases.json')
const art={}
function describe(root){
const b=read(root+'blueprint.json'),n=network({b},read(root+'constraints.json'))
const ref=read(root+'geometry/network.json'),grid=read(root+'grid.json')
assert(read(root+'routing/route-report.json').pass)
assert.deepEqual(n.edges,ref.edges)
const {devices,tracks,edges,formations}=n
const by=Object.fromEntries(devices.map(d=>[d.id,d]))
const hints=Object.fromEntries(read(root+'交易联测/production.json').bases[0].nodes.map(f=>[f.entity.id,f]))
const fmt=flows=>[...new Set(flows.map(v=>itemName(v.itemId)))].join('、')
const dir={NORTH:'上',SOUTH:'下',WEST:'左',EAST:'右'}
const stage=(x,y)=>y<10?'北区精炼与封装':y>=63?'南区洪炉':y>=49?(x<37?'西南辉铜':'东南供电与装备'):x<32?'西区明晦':x<55?'中区衡阵':'东区平衡炉'
const key=p=>p.join(',')
const dnames=new Map()
for(const d of devices){
 const {id,box:[x,y],type,rotation,config:c}=d,def=definition(b.entities[id])
 if(!art[type])art[type]='data:image/webp;base64,'+readFileSync(sprites+'sprites/'+(aliases[def.spriteId]||def.spriteId)+'.webp').toString('base64')
 const tip=[],io=hints[id]
 const source=b.slotLinks.filter(t=>t.source.entityId===id)
 const pause=grid.startup.pause.includes(id)
 if(source.length)tip.push((pause?'先暂停，15 分钟后选料 · ':'选料 · ')+source.map(s=>itemName(s.target.slotId)).join('、'))
 if(id==='core')tip.push('以现有协议核心左上角 (37,55) 校准位置')
 if(c.recipeChannelAutomaticModeEnabled)tip.push('自动选方')
 for(const [k,r] of Object.entries(c.channelRecipes??{})){
  if(r==='r_warehouse_submit'){tip.push('开启入仓');continue}
  let side=''
  if(k==='east'||k==='south')side=['右','下','左','上'][(rotation/90+(k==='south'?1:0))%4]+'向投射 · '
  tip.push(side+label(n.recipes[r]))
 }
 for(const [k,v] of Object.entries(c)){
  if(k.endsWith('.initialCount'))tip.push('启动放入 '+itemName(c[k.replace('initialCount','initialItemType')])+' × '+v)
  if(k.endsWith('.admissionRule'))tip.push(itemName(v.itemId)+(v.limit!=null?' 单批 '+v.limit:v.perMinuteLimit?' 每分钟 '+v.perMinuteLimit:' 仅放行此物'))
  if(k.endsWith('.acceptRule')&&v.base?.itemId&&!c[k.replace('acceptRule','admissionRule')]){
   let p=d.ports.find(z=>z.id===k.match(/\d+/g).join('.'))
   tip.push('过滤 '+p.cell.join(',')+' · '+itemName(v.base.itemId))
  }
 }
 if(io?.inputs.length&&io?.outputs.length&&!tip.length)tip.push(fmt(io.inputs)+' → '+fmt(io.outputs))
 const zone=type.startsWith('log_hongs_bus')||id==='core'?'核心与存取线':stage(x,y)
 const text=label(def)
 const setting=JSON.stringify([c,pause,source.map(l=>l.target.slotId)])
 dnames.set(id,{id,setting,layer:d.layer,box:d.box,r:rotation,name:text,zone,type,tip,pause,kind:'设备',ports:d.ports,mini:source.length===1?itemName(source[0].target.slotId):text})
}
const bridges=tracks.filter(t=>t.bridge).map(t=>[t.box[0],t.box[1],t.layer])
const visit=new Map()
const lines=edges.map(l=>{
 const src=by[l.from],dst=by[l.to]
 const pin=(d,k)=>d.ports.find(p=>p.id===k)
 const a=pin(src,l.out),z=pin(dst,l.in)
 const {path,turns,self}=shape([a.cell,...l.corridor,z.cell])
 for(const p of l.corridor){
   const pos=l.kind+':'+key(p)
   visit.set(pos,(visit.get(pos)||0)+1)
 }
 const feed=hints[l.from]?.outputs??[]
 const material=feed.length===1?fmt(feed):l.itemId?itemName(l.itemId):''
 const kind=l.corridor.length?(l.kind==='belt'?'传送带':'管道'):'直连'
 const zone=stage(...(l.corridor[0]??a.cell))
 return {id:l.id,name:material||kind,kind,zone,path,layer:l.kind,from:l.from,to:l.to,
   src:dir[a.edge]+'侧',dst:dir[z.edge]+'侧',turns,self}
})
for(const [x,y,t]of bridges)assert.equal(visit.get(t+':'+x+','+y),2)
assert.equal(visit.size,tracks.length)
assert.equal([...visit.values()].filter(n=>n===2).length,bridges.length)
const list=[...dnames.values()]
// Check repeatable top block, including orientation, filters, links and every track.
function block(dx){
 const group=[...devices,...tracks].filter(t=>t.box[1]<10&&t.box[0]>=dx&&t.box[0]+t.box[2]<=dx+19)
 const cells=group.map(t=>[t.box[0]-dx,t.box[1],t.type,t.rotation,t.config,
   n.slotLinks.filter(l=>l.source.entityId===t.id).map(l=>l.target.slotId)]).sort()
 const ids=new Set(group.map(t=>t.id))
 const links=edges.filter(e=>ids.has(e.from)||ids.has(e.to))
 for(const e of links)assert([e.from,e.to,...e.cells].every(k=>ids.has(k)))
 return {cells,ids:[...ids].filter(k=>by[k]).concat(links.map(e=>e.id))}
}
const repeats=[0,19,38].map(block)
const sameBlock=repeats.every(v=>JSON.stringify(v.cells)===JSON.stringify(repeats[0].cells))
const tasks=schedule(list,lines)
const hot=lines.filter(t=>t.layer==='belt').sort((a,b)=>b.path.filter(([x,y])=>x>=62&&x<=70&&y>=15&&y<=22).length-a.path.filter(([x,y])=>x>=62&&x<=70&&y>=15&&y<=22).length).slice(0,9).map(t=>t.id)
const originalHot=[310,309,331,311,294,293,286,288,289].map(x=>'edge-'+x)
const taskIds=ids=>[...new Set(ids.map(id=>tasks.find(t=>t.id===id||t.members?.includes(id)).id))]
return {tasks,devices:list,lines,bridges,count:tracks.length,seq:taskIds(root===base?originalHot:hot),
 blocks:sameBlock?repeats.map(block=>tasks.filter(t=>block.ids.includes(t.id)).map(t=>t.id)):[],
 fields:formations.map(t=>[t.box,t.effect])}
}
export function createData(){
 const next=describe(root),old=trimmed?describe(base):null
 if(old)compare(old,next)
 for(const v of [old,next].filter(Boolean)){
   v.raw=v.lines.length
   delete v.devices;delete v.lines
   for(const t of v.tasks)delete t.setting
 }
 return {old,next,art}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const data=createData()
 const template=readFileSync(new URL('./walk.html',import.meta.url),'utf8').replace('武陵主城 · 逐线施工','武陵主城 · '+(trimmed?'389':'432')+' 版逐线施工')
 writeFileSync(root+'逐线施工.html',template.replace('/*DATA*/',()=>JSON.stringify(data).replaceAll('<','\\u003c')))
 const {old,next}=data
 console.log({raw:next.raw,tasks:next.tasks.length,remove:old?.delta.length,build:next.delta?.length,blocks:next.blocks.map(b=>b.length)})
}
