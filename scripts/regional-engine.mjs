// A live change to warehouse links preserves the simulation clock, machine buffers,
// rate windows, depot, fuel and in-flight items via IndustrialPlanner's migration API.
import {FactorioDenseSimulationKernel,compileFactorioDenseTopologyLayout} from './engine.mjs';

export function continuousEngine(registry,topology,complete){
 let kernel,layout;
 function connect(next,reset=[]){
   const previous=kernel;
   layout=compileFactorioDenseTopologyLayout(next,registry);
   kernel=new FactorioDenseSimulationKernel(next,layout,registry,undefined,undefined,complete);
   kernel.setPowerMode('infinite');
   if(previous)kernel.restoreMigratedRuntime(previous,reset);
 }
 connect(topology);
 return {
   connect,
   advance(){kernel.advanceToTick(kernel.tickNumber+1)},
   visitTransfers(visit){
     const t=kernel.transfers,d=layout.dictionary;
     for(let i=0;i<t.amounts.length;i++)visit({edgeId:d.edgeIds[t.edgeIndexes[i]],itemType:d.itemIds[t.itemIndexes[i]],amount:t.amounts[i]});
   },
   readSlots(){
     const d=layout.dictionary;
     return d.slotIds.map((slotId,i)=>{
       const s=kernel.state.readSlot(i);
       return {slotId,itemType:d.itemIds[s.itemIndex]??null,count:s.count,ignoreStock:s.ignoreStock,reserved:s.reserved};
     });
   },
   dispose(){kernel=layout=null}
 };
}
