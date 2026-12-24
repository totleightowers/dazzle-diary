export function elapsed(timer, now=Date.now()) {
  const bank=Number(timer.active_ms ?? 0);
  const start=Date.parse(timer.active_start || timer.started_at);
  const paused=timer.state==='paused';
  const skew=!!timer.skew || !Number.isFinite(bank) || bank<0 ||
    (!paused && (!Number.isFinite(start) || start>now));
  const ms=(Number.isFinite(bank) ? Math.max(0,bank) : 0) +
    (paused || !Number.isFinite(start) ? 0 : Math.max(0,now-start));
  return {ms,skew,minutes:Math.max(1,Math.round(ms/60000))};
}

export function transition(t, action, now=Date.now()) {
  if (!t) throw new Error('No timer is running.');
  if (action==='pause' && t.state!=='paused') {
    const {ms,skew}=elapsed(t,now);
    return {...t,state:'paused',active_ms:ms,active_start:null,skew};
  }
  if (action==='resume' && t.state==='paused')
    return {...t,state:'running',active_start:new Date(now).toISOString(),review:false,ended_at:null};
  return t;
}

export function reviewLimit(threshold) {
  const hours=Number(threshold);
  return (hours>=1 && hours<=24 ? hours : 12)*3600000;
}

export function stop(t,options={},now=Date.now()) {
  if (!t) return null;
  const {minutes,skew,ms}=elapsed(t,now);
  if (options.confirmed) {
    const n=Number(options.minutes);
    if (!Number.isSafeInteger(n) || n<1) throw new Error('Enter positive whole minutes.');
    return {minutes:n};
  }
  return {minutes,review:skew || ms>=reviewLimit(options.threshold),skew};
}
