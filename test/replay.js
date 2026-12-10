'use strict';
// Replays a Night file (e.g. Night_Watch_Night_0.json) against the engine
// in-process and compares every response with the expected one.
// Usage: node test/replay.js [night.json ...]
const fs = require('fs');
const path = require('path');
const { handleDecide } = require('../src/engine');

const GRADED = ['decision', 'reason_codes', 'matched_rules', 'actions', 'balance_after', 'facts', 'error'];

function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function sortKeys(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return o;
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
}

async function replay(file) {
  const night = JSON.parse(fs.readFileSync(file, 'utf8'));
  // unique session id per run so repeated runs do not collide
  const sid = night.deliveries[0].event.session_id + '-' + Date.now();
  let pass = 0; let fail = 0;
  const ds = night.deliveries;
  let i = 0;
  while (i < ds.length) {
    // group consecutive deliveries of the same non-"seq" wave to send concurrently
    const group = [ds[i]];
    if (ds[i].wave !== 'seq') {
      while (i + group.length < ds.length && ds[i + group.length].wave === ds[i].wave
        && ds[i + group.length].block === ds[i].block) group.push(ds[i + group.length]);
    }
    i += group.length;
    const results = await Promise.all(group.map((d, k) => new Promise((resolve) => {
      setTimeout(() => {
        const ev = d.event && typeof d.event === 'object' ? { ...d.event, session_id: sid } : d.event;
        const raw = typeof d.raw === 'string' ? d.raw : JSON.stringify(ev);
        handleDecide(raw).then((r) => resolve({ d, r }));
      }, k * 20);
    })));
    for (const { d, r } of results) {
      const problems = [];
      if (r.status !== d.status) problems.push(`status ${r.status} != ${d.status}`);
      for (const k of GRADED) {
        if (!(k in (d.body || {}))) continue;
        let got = r.body[k];
        let exp = d.body[k];
        if (k === 'facts') { got = sortKeys(got || {}); exp = sortKeys(exp || {}); }
        if (!eq(got, exp)) problems.push(`${k}: got ${JSON.stringify(got)} expected ${JSON.stringify(exp)}`);
      }
      const seq = d.event && d.event.seq;
      if (problems.length) { fail++; console.log(`  FAIL seq ${seq} (${d.event && d.event.type}):\n    ` + problems.join('\n    ')); } else pass++;
    }
  }
  console.log(`${path.basename(file)}: ${pass} passed, ${fail} failed`);
  return fail;
}

(async () => {
  const files = process.argv.slice(2);
  if (files.length === 0) files.push(path.join(__dirname, '..', 'Night_Watch_Night_0.json'));
  let failed = 0;
  for (const f of files) failed += await replay(f);
  process.exit(failed ? 1 : 0);
})();
