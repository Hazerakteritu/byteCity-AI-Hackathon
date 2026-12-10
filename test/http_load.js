'use strict';
// Load test over real HTTP: many nights at once, each with a burst of 30
// concurrent cash-outs on one account. Usage: node test/http_load.js [baseUrl]
const base = process.argv[2] || 'http://localhost:3000';
const CUST = { id: 'C-1', segment: 'GENERAL', age_band: '26-35', account_age_days: 100, last_active_days: 1, avg_monthly_out: 1000, home_geo: 'Dhaka' };
const post = async (ev) => {
  const t = Date.now();
  const r = await fetch(base + '/decide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ev) });
  return { status: r.status, body: await r.json(), ms: Date.now() - t };
};
async function night(i) {
  const sid = `LOAD-${Date.now()}-${i}`;
  const T = '2026-12-10T23:00:00+06:00';
  await post({ session_id: sid, seq: 1, type: 'SESSION_START', ts: T, received_at: T, config: {
    night_start: T, night_end: T, hold_capacity_per_hour: 3, gap_timeout_ms: 1500,
    accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 10000 }],
    rules: { version: 'L', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [
      { id: 'R1', priority: 1, enabled: true, text: 'If the account made 3 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, hold it for the analysts as mule activity and keep checking the rest.' }] } } });
  const ps = [];
  for (let s = 2; s <= 31; s++) {
    const ts = `2026-12-10T23:${String(s).padStart(2, '0')}:00+06:00`;
    ps.push(post({ session_id: sid, seq: s, type: 'MFS_CASHOUT', ts, received_at: ts, customer: CUST, account_id: 'A-1', amount: 1000, agent_id: 'AG', geo: 'Dhaka' }));
  }
  const rs = await Promise.all(ps);
  const end = '2026-12-10T23:59:00+06:00';
  await post({ session_id: sid, seq: 32, type: 'SESSION_END', ts: end, received_at: end });
  return rs;
}
(async () => {
  const t0 = Date.now();
  const all = (await Promise.all(Array.from({ length: 20 }, (_, i) => night(i)))).flat();
  for (const r of all) if (r.status !== 200 || !r.body.decision) console.log("ODD", r.status, JSON.stringify(r.body));
  const max = Math.max(...all.map((r) => r.ms));
  const dec = {};
  for (const r of all) { const k = r.body.decision + ':' + (r.body.reason_codes || []).join('+'); dec[k] = (dec[k] || 0) + 1; }
  console.log({ requests: all.length, totalMs: Date.now() - t0, maxLatencyMs: max, decisions: dec });
})();
