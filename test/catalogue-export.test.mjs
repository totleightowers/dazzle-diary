import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogueFile,selection} from '../app/core/catalogue-export.js';

test('offline gallery never emits hidden fields or executable kit markup',async()=>{
  const p={id:1,title:'</h2><script>alert(1)</script>',shop:'dac',cover:'secret.jpg',
    dac_handle:'javascript:alert(1)',status:'completed',notes:'secret',location:'secret',price:7912399};
  assert.equal(selection([p],'filtered',new Set([1])).length,1);
  assert.equal(selection([p],'wishlist',new Set()).length,0);
  const c=new AbortController();
  const html=await catalogueFile([p],['shop'],true,async()=>null,()=>{},c.signal);
  assert.doesNotMatch(html,/<script|secret|7912399|javascript:/);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/Picture unavailable/);
  c.abort();
  await assert.rejects(catalogueFile([p],[],false,null,()=>{},c.signal),/cancelled/);
});
