import test from 'node:test';
import assert from 'node:assert/strict';
import {liveRepository} from '../netlify/functions/lib/live-state.mjs';

function memoryStore(){
 const values=new Map();let revision=0;
 return {
  async get(key){return values.get(key)?.data??null;},
  async getWithMetadata(key){return values.get(key)??null;},
  async setJSON(key,data,condition={}){
   const current=values.get(key);
   if(condition.onlyIfNew&&current)return {modified:false};
   if(condition.onlyIfMatch&&current?.etag!==condition.onlyIfMatch)return {modified:false};
   const etag=String(++revision);values.set(key,{data:structuredClone(data),etag});return {modified:true,etag};
  }
 };
}
test('Netlify trader state uses compare-and-swap locks and a STOP fence',async()=>{
 const db=memoryStore(),repo=liveRepository(db,'netlify-owner-123');
 assert.equal(await repo.stopped(),true);
 const fence=await repo.fence();
 await repo.startFence(fence);
 assert.equal(await repo.stopped(),false);
 const session=await repo.acquire();
 await assert.rejects(repo.acquire(),/EXECUTION_BUSY/);
 session.state.enabled=true;session.state.manualArmVersion=1;
 await session.persist(session.state);await session.release();
 await repo.stop();
 assert.equal(await repo.stopped(),true);
 const afterStop=await repo.fence();
 await assert.rejects(repo.startFence(fence),/STOP_CHANGED_DURING_START/);
 await repo.startFence(afterStop);
 assert.equal(await repo.stopped(),false);
});
test('Netlify trader cannot acquire the same execution lease twice',async()=>{
 const repo=liveRepository(memoryStore(),'netlify-owner-456');
 const first=await repo.acquire();
 await assert.rejects(repo.acquire(),/EXECUTION_BUSY/);
 await first.release();
 const second=await repo.acquire();await second.release();
});
