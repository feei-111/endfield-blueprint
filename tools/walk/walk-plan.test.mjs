import {readFileSync,existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import {test} from 'node:test'
import assert from 'node:assert/strict'

const local=existsSync(new URL('../12炉/blueprint.json',import.meta.url))
const here=fileURLToPath(new URL('./',import.meta.url))
const before=resolve(here,local?'../12炉':'../../tests/fixtures/武陵主城-1.7-开发/高容联合/12炉')
const after=resolve(here,local?'../减设备':'../../city/武陵389')
const load=path=>JSON.parse(readFileSync(path+'/geometry/network.json','utf8'))
function payload(path){
 const html=readFileSync(path+'/逐线施工.html','utf8').replaceAll('\r\n','\n')
 return JSON.parse(html.split('const {old,next,art}=')[1].split(';\nconst $=')[0])
}
const {next,old}=payload(after)
const xy=(z,p)=>z+':'+p[0]+','+p[1]
function arrow(a,b){return a[0]<b[0]?'→':a[0]>b[0]?'←':a[1]<b[1]?'↓':'↑'}
const flow=(p,i)=>[...new Set([arrow(p[i-1],p[i]),arrow(p[i],p[i+1])])].join('')
const pick=v=>v.delta.map(id=>v.tasks.find(t=>t.id===id))
function paths(n){
 const tracks=new Map()
 for(const e of n.edges){
   const port=(d,id)=>n.devices.find(t=>t.id===d).ports.find(p=>p.id===id).cell
   const points=[port(e.from,e.out),...e.corridor,port(e.to,e.in)]
   for(let i=1;i<points.length-1;i++){
     const k=xy(e.kind,points[i])
     if(!tracks.has(k))tracks.set(k,[])
     tracks.get(k).push(flow(points,i))
   }
 }
 for(const values of tracks.values())values.sort()
 return tracks
}
const checkSchedule=(v,n)=>{
 const list=v.tasks,aliases=list.flatMap(t=>t.members??[t.id])
 assert.deepEqual(aliases.sort(),[...n.devices,...n.edges].map(e=>e.id).sort())
 const expected=paths(n),seen=new Map()
 const attached=list.filter(t=>t.kind==='准入口')
 assert.equal(attached.length,32)
 assert.deepEqual(list.slice(-32),attached)
 const installed=new Set()
 for(const t of list){
   if(t.box){
     if(t.layer!=='device'){
       assert(installed.has(t.base),'底线未铺 '+t.id)
       const l=list.find(x=>x.id===t.base),i=l.via.find(x=>x.id===t.id).i
       assert.deepEqual(l.path[i],t.box.slice(0,2))
       assert.equal(flow(l.path,i),t.baseFlow)
     }
   }else{
     assert(installed.has(t.from)&&installed.has(t.to),'分支早于主线 '+t.id)
     for(const [i,j]of t.turns){
       const [x,y]=t.path[i],[a,b]=t.path[j]
       assert.equal(Math.abs(x-a)+Math.abs(y-b),j-i)
       assert(x===a||y===b)
     }
     for(let i=1;i<t.path.length-1;i++){
       if(t.via.some(p=>p.i===i))continue
       const k=xy(t.layer,t.path[i])
       if(!seen.has(k))seen.set(k,[])
       seen.get(k).push(flow(t.path,i))
     }
   }
   installed.add(t.id)
 }
 for(const value of seen.values())value.sort()
 assert.deepEqual(seen,expected)
}
test('所有方向、主干、分汇流依赖、紧贴直连与末尾准入口顺序正确',()=>{
 checkSchedule(next,load(after))
 if(local)checkSchedule(payload(before).next,load(before))
})
test('独立按图层与流向执行全部拆除，再加装底管、分流器和新线，逐格复原目标图',()=>{
 const map=paths(load(before)),goal=paths(load(after))
 const at=new Set(),covered=new Set()
 for(const t of pick(old)){
   if(!t.path)continue
   for(const [i,j]of t.edit.runs)for(let p=i;p<=j;p++){
     const k=xy(t.layer,t.path[p]),n=t.edit.notes.find(a=>a.i===p)
     assert(!at.has(k),'重复拆 '+k);at.add(k)
     const was=map.get(k)
     assert(was?.includes(flow(t.path,p)))
     if(was.length===2){
       assert(n.cross)
       assert.deepEqual(n.keep.slice().sort(),was.filter(w=>goal.get(k)?.includes(w)))
       if(n.self)covered.add(k)
     }
     if(n?.keep?.length)map.set(k,n.keep.slice().sort())
     else map.delete(k)
   }
 }
 assert.deepEqual(covered,new Set(['belt:15,38','belt:62,22','belt:63,18']))
 assert.deepEqual(map.get('belt:63,18'),['↓'])
 assert.deepEqual(map.get('pipe:62,22'),['↑'])
 assert(!map.has('belt:62,22'))
 for(const t of pick(next)){
   if(t.box){
     if(t.layer!=='device'){
       const k=xy(t.layer,t.box)
       assert.deepEqual(map.get(k),[t.baseFlow])
       map.delete(k)
     }
     continue
   }
   for(const [i,j]of t.edit.runs)for(let p=i;p<=j;p++){
     const k=xy(t.layer,t.path[p]),n=t.edit.notes.find(a=>a.i===p)
     const val=flow(t.path,p),prior=map.get(k)??[]
     if(n?.already){assert.deepEqual(prior,[val]);continue}
     assert(!prior.includes(val),'重复铺设 '+k)
     if(prior.length)assert(n.cross)
     map.set(k,[...prior,val].sort())
   }
 }
 assert.deepEqual(map,goal)
})
test('格位相同只改配置，移位设备先删后放，保留未变设备及同格另一层',()=>{
 const expectation=n=>new Map(n.devices.map(d=>[xy(d.layer,d.box),[d.type,d.box,d.rotation,d.config]]))
 const a=load(before),b=load(after),actual=expectation(a),wanted=expectation(b)
 for(const [v,n]of [[old,a],[next,b]]){
   assert.equal(new Set(v.delta).size,v.delta.length)
   assert.equal(pick(v).filter(t=>t.edit.op==='configure').length,8)
   for(const t of pick(v).filter(t=>t.box)){
     const k=xy(t.layer,t.box),source=n.devices.find(d=>d.id===t.id)
     if(t.edit.op==='configure')assert.deepEqual(actual.get(k).slice(0,3),wanted.get(k).slice(0,3))
     if(v===old){
       assert.deepEqual(actual.get(k),[source.type,source.box,source.rotation,source.config])
       if(t.edit.op==='remove')actual.delete(k)
     }else{
       if(t.edit.op==='place')assert(!actual.has(k))
       actual.set(k,[source.type,source.box,source.rotation,source.config])
     }
   }
 }
 assert.deepEqual(actual,wanted)
})
