import test from 'node:test';
import assert from 'node:assert/strict';
import {mount} from './mount.mjs';

test('tag identity, challenges, collision-safe merge, CSV and deletion',async()=>{
  const m = await mount({width:360});
  const post = (path,body) => m.api(path,{method:'POST',body});
  const [tag] = await post('/tags',{name:'  Sea  Blue  '});
  await assert.rejects(post('/tags',{name:'sea blue'}));
  const p = await m.seed({title:'Ocean',status:'received',tags:[tag.id],location:'Box B'});
  await post('/tags',{id:tag.id,name:'Water'});
  const match = async (not=false) => (await post('/challenges/preview',{
    groups:[{conds:[{f:'tags',vals:[tag.id],not}]}]})).sections.eligible;
  assert.deepEqual(await match(),[p.id]);
  assert.deepEqual(await match(true),[]);
  assert.match((await m.api('/export')).__csv,/Water/);
  await post('/restore',{tags:[{id:tag.id,name:'Land'}],projects:[{id:99,title:'Hill',tags:[tag.id]}]});
  assert.notEqual((await m.api('/projects')).find(x=>x.title==='Hill').tags[0],tag.id);
  await m.go('#/p/'+p.id);
  assert.match(m.text(),/Water · Box B/);
  await m.api('/tags',{method:'DELETE',body:{id:tag.id}});
  assert.deepEqual(await match(),[]);
  assert.deepEqual((await m.api('/projects/'+p.id)).tags,[]);
});
