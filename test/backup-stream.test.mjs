import {Blob as FileBlob} from "node:buffer";
import test from 'node:test';
import assert from 'node:assert/strict';
import {mount} from './mount.mjs';
import {readBackup, writeBackup} from '../app/backup.js';

function bridge(m) {
  globalThis.Blob=FileBlob; // The lightweight DOM shim has no Blob.slice().
  const state={chunks:[],paths:[],aborted:0,saved:0};
  Object.assign(m.window.LogbookNative,{
    beginBackup() { state.chunks=[]; return 'downloads'; },
    backupText(s) {
      assert.ok(s.length<=32768);
      state.chunks.push(Buffer.from(s));
      return true;
    },
    backupMedia(path) {
      state.paths.push(path);
      const bytes=m.files.get(path);
      if (!bytes) return false;
      state.chunks.push(bytes.toString('base64'));
      return true;
    },
    finishBackup() {
      state.file=new Blob(state.chunks);
      state.saved++;
      return state.file.size;
    },
    abortBackup() { state.aborted++; },
    saveDownload() { assert.fail('A full backup must never cross the Android bridge'); }
  });
  return state;
}

test('Android streams original media separately and restores each indexed image',async()=>{
  const m=await mount();
  const state=bridge(m);
  const p=await m.seed({title:'Étoiles 💎',status:'completed',notes:'Line one\nLine two'});
  const bytes=Buffer.alloc(1024*1024+5,123);
  const ph=await m.api('/projects/'+p.id+'/photos',{method:'POST',body:bytes.buffer});
  await m.api('/projects/'+p.id+'/cover',{method:'POST',body:{photo:ph.file}});
  await m.go('#/settings');
  await m.tap('[data-act="backup"]');
  assert.ok(await m.until(()=>state.saved));
  const whole=JSON.parse(await state.file.text());
  assert.equal(whole.version,4);
  assert.deepEqual(state.paths,['photos/'+ph.file,'covers/'+whole.covers[0].file]);
  assert.equal(whole.photos[0].data,bytes.toString('base64'));
  assert.equal(whole.covers[0].data,whole.photos[0].data);
  assert.equal(whole.projects[0].notes,'Line one\nLine two');
  assert.equal(state.aborted,0);
  state.file.text=()=>{ throw new Error('read the whole file'); };
  const parsed=await readBackup(state.file);
  assert.ok(parsed.photos[0].data instanceof Blob);
  await m.api('/projects/'+p.id,{method:'DELETE'});
  m.files.clear();
  const result=await m.api('/restore',{method:'POST',body:parsed});
  assert.equal(result.photos,1);
  assert.equal(result.ownCovers,1);
  for (const path of state.paths) assert.deepEqual(m.files.get(path),bytes);
  assert.equal((await m.api('/restore',{method:'POST',body:parsed})).photos,0);
});

test('a missing photo or failed write aborts without publishing and a retry works',async()=>{
  const m=await mount();
  const state=bridge(m);
  const job={projects:[],photos:[{file:'missing.jpg'}],covers:[]};
  await assert.rejects(writeBackup(job,()=>{}),/missing.jpg/);
  const n=m.window.LogbookNative;
  const text=n.backupText;
  n.backupText=()=>false;
  await assert.rejects(writeBackup(job,()=>{}),/storage/);
  assert.equal(state.aborted,2);
  assert.equal(state.saved,0);
  n.backupText=text;
  m.files.set('photos/missing.jpg',Buffer.from('a'));
  const result=await writeBackup(job,()=>{});
  assert.equal(state.saved,1);
  assert.equal(result.size,state.file.size);
  await assert.rejects(readBackup(state.file.slice(0,-7)));
});

test('large text stays Unicode-safe across chunks and old backups remain readable',async()=>{
  const m=await mount();
  const state=bridge(m);
  const job={projects:[{title:'💎'.repeat(60000)+' 🌄'}],photos:[],covers:[]};
  await writeBackup(job,()=>{});
  const restored=await readBackup(state.file);
  assert.deepEqual(restored.projects,job.projects);
  assert.equal(state.saved,1);
  const old=JSON.stringify({...job,version:4});
  assert.equal(await readBackup(new Blob([old])),old);
});
