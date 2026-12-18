// Still ordinary v4 JSON. A line break either side of each quoted image
// lets restore index the payloads without decoding the entire file at once.
const prefix = '{"version":4,"mediaLayout":"lines",';
const filename = 'dazzle-diary-backup.json';
const writeError = 'Backup could not be written. Check free storage and try again.';

function writeText(native, text) {
  for (let i = 0; i < text.length;) {
    let end = Math.min(i + 32768, text.length);
    // Never split a UTF-16 surrogate pair across two Java UTF-8 conversions.
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end-1])) end--;
    if (!native.backupText(text.slice(i, end))) throw new Error(writeError);
    i = end;
  }
}

async function openBackup(native) {
  const chosen = new Promise(resolve => { window.__backupChosen = resolve; });
  try {
    const destination = native.beginBackup();
    if (destination === 'downloads') return 'your Downloads folder';
    if (destination === 'choose') {
      if (await chosen) return 'your chosen location';
      throw new Error('No backup file was created.');
    }
    throw new Error(writeError);
  } finally { delete window.__backupChosen; }
}

export async function writeBackup({photos, covers, ...metadata}, say, saveToPhone) {
  const native = window.LogbookNative;
  if (!native?.beginBackup) return browserBackup(metadata, photos, covers, say, saveToPhone);
  const where = await openBackup(native);
  try {
    const write = text => writeText(native, text);
    write(prefix + JSON.stringify(metadata).slice(1,-1));
    for (const [kind, rows] of [['photos',photos], ['covers',covers]]) {
      write(',"'+kind+'":[');
      for (const [i, row] of rows.entries()) {
        const label = (kind==='photos'?'photo ':'cover ')+(i+1)+' of '+rows.length;
        say('Copying '+label+'…');
        // Let the progress message paint between individual native file copies.
        await new Promise(resolve=>setTimeout(resolve,0));
        write((i?',':'') + JSON.stringify(row).slice(0,-1) + ',"data":\n"');
        if (!native.backupMedia(kind+'/'+row.file))
          throw new Error('Could not copy '+label+' ('+row.file+'). Check the picture and free storage.');
        write('"\n}');
      }
      write(']');
    }
    write('}');
    const size = native.finishBackup();
    if (!(size>0)) throw new Error(writeError);
    return {where,size};
  } catch (e) {
    native.abortBackup();
    throw e;
  }
}

// Browser previews have no access to the private Android media directory.
async function browserBackup(metadata, photos, covers, say, saveToPhone) {
  for (const [kind, rows] of [['photos',photos], ['covers',covers]]) {
    for (const row of rows) {
      say('Copying '+row.file+'…');
      const res = await fetch('/'+kind+'/'+encodeURIComponent(row.file));
      if (!res.ok) throw new Error('Could not copy '+row.file);
      const buf = new Uint8Array(await (await res.blob()).arrayBuffer());
      let bin = '';
      for (let i=0;i<buf.length;i+=32768) bin+=String.fromCharCode(...buf.subarray(i,i+32768));
      row.data = btoa(bin);
    }
  }
  const blob = new Blob([JSON.stringify({version:4,...metadata,photos,covers})], {type:'application/json'});
  return {where:await saveToPhone(filename,blob),size:blob.size};
}

export async function readBackup(file) {
  if (await file.slice(0,prefix.length).text() !== prefix) return file.text();
  const media = [], parts = [];
  const invalid = () => { throw new Error('This backup is incomplete or damaged. Choose an intact copy.'); };
  let start=0, image=false;
  // JSON.stringify escapes newlines in user text. The only raw line breaks
  // in this layout bracket base64 values. Byte offsets keep Unicode intact.
  const block = 256*1024;
  for (let at=0; at<file.size; at+=block) {
    const bytes = new Uint8Array(await file.slice(at,at+block).arrayBuffer());
    for (let i=bytes.indexOf(10); i>=0; i=bytes.indexOf(10,i+1)) {
      const end=at+i;
      if (image) {
        if (end-start<=2 || end-start>16*1024*1024+2 ||
            await file.slice(start,start+1).text()!=='"' || await file.slice(end-1,end).text()!=='"') invalid();
        parts.push(String(media.length));
        media.push(file.slice(start+1,end-1));
      } else {
        const text=await file.slice(start,end).text();
        if (!text.endsWith(',"data":')) invalid();
        parts.push(text);
      }
      start=end+1;
      image=!image;
    }
  }
  if (image) invalid();
  parts.push(await file.slice(start).text());
  const data=JSON.parse(parts.join(''));
  const rows=[...data.photos,...data.covers];
  if (rows.length!==media.length) invalid();
  rows.forEach((row,i)=>{
    if (row.data!==i) invalid();
    row.data=media[i];
  });
  return data;
}
