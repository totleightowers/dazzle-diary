// Horizontal luminance differences, 9 x 8 pixels, one character per bit.
export function fingerprint(rgba) {
  if (rgba?.length !== 288) throw new Error('Expected 9 × 8 pixels.');
  const grey = i => 299*rgba[i] + 587*rgba[i+1] + 114*rgba[i+2];
  let bits = '';
  for (let i=0; i<288; i+=4) if (i%36 !== 32) bits += grey(i)>grey(i+4) ? '1' : '0';
  return bits;
}

export function distance(a,b) {
  if (![a,b].every(x => /^[01]{64}$/.test(x))) throw new Error('Invalid fingerprint.');
  let n=0;
  for (let i=0; i<64; i++) if (a[i] !== b[i]) n++;
  return n;
}

export function rankPictures(query, rows) {
  return rows.map(({project,prints}) => ({project, distance:Math.min(...prints.map(x=>distance(query,x)))}))
    .filter(x=>x.distance <= 16).sort((a,b)=>a.distance-b.distance).slice(0,10);
}
