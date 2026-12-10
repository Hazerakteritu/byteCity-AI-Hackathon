'use strict';
// Live demo for the explanation video: plays a small night against the
// deployed service and prints every event with its decision.
// Usage: node test/demo.js [baseUrl]
const base = process.argv[2] || 'https://bytecity-ai-hackathon.onrender.com';
const sid = 'DEMO-' + Date.now();
const C = { id: 'C-113', segment: 'SALARIED', age_band: '26-35', account_age_days: 1460, last_active_days: 1, avg_monthly_out: 30000, home_geo: 'Rajshahi' };
const t = (hm) => `2026-12-10T${hm}:00+06:00`;
const RULES = {
  version: 'DEMO',
  default: { decision: 'APPROVE', reason: 'NONE' },
  rules: [
    { id: 'R-ATO-02', priority: 10, enabled: true, text: "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules." },
    { id: 'R-ATO-03', priority: 20, enabled: true, text: 'If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.' },
  ],
};
const transfer = (seq, hm, amount) => ({ session_id: sid, seq, type: 'TRANSFER', ts: t(hm), received_at: t(hm), customer: C, account_id: 'A-113', amount, rail: 'NPSB', device_id: 'D-ff02', geo: 'Dhaka', counterparty: { account_id: 'X-771', bank: 'Eastern Bank', name: 'Rakib Traders', first_seen: null }, memo: 'invest bonus' });
const EVENTS = [
  { session_id: sid, seq: 1, type: 'SESSION_START', ts: t('22:30'), received_at: t('22:30'), config: { night_start: t('22:30'), night_end: t('23:59'), hold_capacity_per_hour: 5, gap_timeout_ms: 1500, accounts: [{ account_id: 'A-113', customer_id: 'C-113', balance: 80000 }], rules: RULES } },
  { session_id: sid, seq: 2, type: 'LOGIN', ts: t('22:40'), received_at: t('22:40'), customer: C, device_id: 'D-ff02', geo: 'Dhaka', success: false },
  { session_id: sid, seq: 3, type: 'LOGIN', ts: t('23:03'), received_at: t('23:03'), customer: C, device_id: 'D-ff02', geo: 'Dhaka', success: false },
  { session_id: sid, seq: 4, type: 'SIM_SWAP', ts: t('23:05'), received_at: t('23:05'), customer: C },
  transfer(5, '23:20', 15000),
  transfer(6, '23:22', 60000),
  transfer(7, '23:25', 100),
];

const post = (ev) => fetch(base + '/decide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof ev === 'string' ? ev : JSON.stringify(ev) })
  .then(async (r) => ({ status: r.status, body: await r.json() }));
const line = (ev, r) => {
  const b = r.body;
  const what = ev.type + (ev.amount ? ` ${ev.amount} Tk` : '') + (ev.success === false ? ' (failed)' : '');
  console.log(`seq ${String(ev.seq).padEnd(2)} ${what.padEnd(26)} -> ${r.status} ${b.decision || b.error} ${b.reason_codes ? JSON.stringify(b.reason_codes) : ''} ${b.matched_rules && b.matched_rules.length ? 'rules=' + b.matched_rules.join(',') : ''} ${b.balance_after !== undefined ? 'balance=' + b.balance_after : ''} ${b.actions && b.actions.length ? 'FREEZE' : ''}`);
  if (b.facts && Object.keys(b.facts).length) console.log('        facts:', JSON.stringify(b.facts));
};

(async () => {
  console.log(`Night Watch demo against ${base}\n`);
  const h = await fetch(base + '/health').then((r) => r.json());
  console.log('GET /health ->', JSON.stringify(h), '\n');
  line(EVENTS[0], await post(EVENTS[0]));
  line(EVENTS[1], await post(EVENTS[1]));
  console.log('\n-- out of order: seq 4 sent before seq 3 (server waits for 3) --');
  const p4 = post(EVENTS[3]);
  await new Promise((r) => setTimeout(r, 300));
  const r3 = await post(EVENTS[2]);
  line(EVENTS[2], r3);
  line(EVENTS[3], await p4);
  console.log('\n-- money events --');
  for (const ev of EVENTS.slice(4)) line(ev, await post(ev));
  console.log('\n-- duplicate of seq 5 (same answer again) --');
  line(EVENTS[4], await post(EVENTS[4]));
  console.log('\n-- same seq 5, different amount --');
  line(EVENTS[4], await post({ ...EVENTS[4], amount: 1 }));
  console.log('\n-- broken request --');
  const bad = await post('{oops');
  console.log('body "{oops" ->', bad.status, JSON.stringify(bad.body));
})();
