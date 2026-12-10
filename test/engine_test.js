'use strict';
// Engine behaviour tests: validation, idempotency, ordering, ledger, holds,
// verdicts, freeze, INTERNAL transfers and concurrency.
const { handleDecide } = require('../src/engine');

let failed = 0;
let n = 0;
function check(name, cond, info) {
  n++;
  if (!cond) { failed++; console.log(`FAIL ${name}${info ? ' :: ' + JSON.stringify(info) : ''}`); }
}

const CUST = (id) => ({ id, segment: 'SALARIED', age_band: '26-35', account_age_days: 1000, last_active_days: 1, avg_monthly_out: 30000, home_geo: 'Rajshahi' });
let sidCounter = 0;
const ts = (min) => {
  const d = new Date(Date.UTC(2026, 11, 10, 16, 30) + min * 60000); // 22:30 Dhaka + min
  const p = (x) => String(x).padStart(2, '0');
  const h = (d.getUTCHours() + 6) % 24;
  const day = d.getUTCDate() + (d.getUTCHours() + 6 >= 24 ? 1 : 0);
  return `2026-12-${p(day)}T${p(h)}:${p(d.getUTCMinutes())}:00+06:00`;
};

async function send(ev) { return handleDecide(JSON.stringify(ev)); }

function night(rules, opts = {}) {
  const sid = 'T-' + (++sidCounter);
  const accounts = opts.accounts || [
    { account_id: 'A-1', customer_id: 'C-1', balance: 100000 },
    { account_id: 'A-2', customer_id: 'C-2', balance: 5000 },
  ];
  const start = {
    session_id: sid, seq: 1, type: 'SESSION_START', ts: ts(0), received_at: ts(0),
    config: {
      night_start: ts(0), night_end: ts(300), hold_capacity_per_hour: opts.cap ?? 5,
      gap_timeout_ms: opts.gap ?? 300, accounts,
      rules: { version: 'T', default: { decision: 'APPROVE', reason: 'NONE' }, rules },
    },
  };
  let seq = 1;
  return {
    sid,
    start: () => send(start),
    ev: (type, fields, min, s) => ({ session_id: sid, seq: s ?? ++seq, type, ts: ts(min ?? seq), received_at: ts(min ?? seq), ...fields }),
    next: () => ++seq,
  };
}
const transfer = (acct, cust, amount, extra = {}) => ({
  customer: CUST(cust), account_id: acct, amount, rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka',
  counterparty: { account_id: 'X-9', bank: 'B', name: 'N', first_seen: null }, memo: null, ...extra,
});

(async () => {
  // ---------------- validation ----------------
  {
    const r1 = await handleDecide('{not json');
    check('malformed json', r1.status === 400 && r1.body.error === 'MALFORMED_JSON', r1);
    const r2 = await handleDecide('[1,2]');
    check('json array', r2.body.error === 'MALFORMED_JSON', r2);
    const N = night([]);
    await N.start();
    let r = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 0), 5, 2));
    check('amount 0 invalid', r.body.error === 'INVALID_FIELD', r);
    r = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 10, { rail: 'SWIFT' }), 5, 2));
    check('bad rail', r.body.error === 'INVALID_FIELD', r);
    const missing = N.ev('TRANSFER', transfer('A-1', 'C-1', 10), 5, 2); delete missing.device_id;
    r = await send(missing);
    check('missing device', r.body.error === 'MISSING_FIELD', r);
    r = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 10, { geo: null }), 5, 2));
    check('null field missing', r.body.error === 'MISSING_FIELD', r);
    r = await send(N.ev('WIRE', {}, 5, 2));
    check('unknown type', r.body.error === 'UNKNOWN_TYPE', r);
    r = await send({ ...N.ev('LOGIN', { customer: CUST('C-1'), device_id: 'D', geo: 'G', success: true }, 5, 2), session_id: 'nope' });
    check('unknown session', r.body.error === 'UNKNOWN_SESSION', r);
    r = await send(N.ev('TRANSFER', transfer('A-404', 'C-1', 10), 5, 2));
    check('unknown account', r.body.error === 'UNKNOWN_ACCOUNT', r);
    r = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 10, { rail: 'INTERNAL', counterparty: { account_id: 'A-77', bank: 'BCB', name: 'x', first_seen: null } }), 5, 2));
    check('unknown internal payee', r.body.error === 'UNKNOWN_ACCOUNT', r);
    r = await send({ ...N.ev('LOGIN', { customer: CUST('C-1'), device_id: 'D', geo: 'G', success: true }, 5, 2), ts: '2026-12-10 23:00' });
    check('bad ts', r.body.error === 'INVALID_FIELD', r);
    r = await send({ ...N.ev('LOGIN', { customer: CUST('C-1'), device_id: 'D', geo: 'G', success: true }, 5, 2), received_at: ts(4) });
    check('received_at before ts', r.body.error === 'INVALID_FIELD', r);
    // the valid seq 2 still gets its turn after all those invalid tries
    r = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 10), 5, 2));
    check('valid after invalid', r.status === 200 && r.body.decision === 'APPROVE' && r.body.balance_after === 99990, r);
  }

  // ---------------- idempotency / mismatch / stale ----------------
  {
    const N = night([]);
    await N.start();
    const e2 = N.ev('TRANSFER', transfer('A-1', 'C-1', 1000), 5, 2);
    const a = await send(e2);
    const b = await send({ ...e2, received_at: ts(9) });
    check('duplicate same answer', JSON.stringify(a) === JSON.stringify(b), [a, b]);
    const c = await send({ ...e2, amount: 999 });
    check('payload mismatch', c.status === 409 && c.body.error === 'PAYLOAD_MISMATCH', c);
    const dupStart = await N.start();
    check('duplicate SESSION_START', dupStart.status === 200 && dupStart.body.decision === 'ACK', dupStart);
    // seq 3 lost: seq 4 waits gap_timeout then is processed; late seq 3 -> STALE_SEQ
    const t0 = Date.now();
    const r4 = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 1000), 7, 4));
    const waited = Date.now() - t0;
    check('gap timeout waits', waited >= 250 && r4.body.balance_after === 98000, { waited, r4 });
    const r3 = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 1000), 6, 3));
    check('late copy stale', r3.status === 409 && r3.body.error === 'STALE_SEQ', r3);
  }

  // ---------------- out of order: 3 waits for 2 ----------------
  {
    const N = night([{ id: 'R1', priority: 1, enabled: true, text: 'If the account already made 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, decline it as mule activity and keep checking the rest.' }]);
    await N.start();
    const p3 = send(N.ev('TRANSFER', transfer('A-1', 'C-1', 100), 6, 3));
    await new Promise((r) => setTimeout(r, 50));
    const r2 = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 100), 5, 2));
    const r3 = await p3;
    check('ooo first approved', r2.body.decision === 'APPROVE' && r2.body.balance_after === 99900, r2);
    check('ooo second sees first', r3.body.decision === 'DECLINE' && r3.body.facts['f.out_count_10m'] === 1, r3);
  }

  // ---------------- concurrency rush: 30 at once on a 5000 account ----------------
  {
    const N = night([]);
    await N.start();
    const ps = [];
    for (let s = 31; s >= 2; s--) ps.push(send(N.ev('MFS_CASHOUT', { customer: CUST('C-2'), account_id: 'A-2', amount: 1000, agent_id: 'AG', geo: 'Dhaka' }, 10, s)));
    const rs = await Promise.all(ps);
    const approved = rs.filter((r) => r.body.decision === 'APPROVE').length;
    const nsf = rs.filter((r) => r.body.reason_codes && r.body.reason_codes[0] === 'INSUFFICIENT_FUNDS').length;
    check('rush: exactly 5 approved', approved === 5 && nsf === 25, { approved, nsf });
  }

  // ---------------- hold capacity, verdicts, confirmed fraud ----------------
  {
    const N = night([
      { id: 'H', priority: 1, enabled: true, text: 'If the amount is 1000 Taka or more, hold it for the analysts as a social engineering scam and keep checking the rest.' },
      { id: 'CF', priority: 0, enabled: true, text: 'If the payee has been confirmed as a fraudster by the analysts, decline it as mule activity, freeze the account, and don\'t check any further rules.' },
    ], { cap: 2 });
    await N.start();
    const h1 = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 5000), 5, 2));
    const h2 = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 5000), 6, 3));
    const h3 = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 5000), 7, 4));
    check('hold 1', h1.body.decision === 'HOLD' && h1.body.balance_after === 95000, h1);
    check('hold 2', h2.body.decision === 'HOLD' && h2.body.balance_after === 90000, h2);
    check('capacity exceeded', h3.body.decision === 'APPROVE' && h3.body.reason_codes[0] === 'HOLD_CAPACITY_EXCEEDED' && h3.body.matched_rules[0] === 'H' && h3.body.balance_after === 85000, h3);
    await send(N.ev('ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }, 8, 5));
    await send(N.ev('ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }, 9, 6)); // repeat: no effect
    await send(N.ev('ANALYST_VERDICT', { ref_seq: 3, verdict: 'LEGIT' }, 10, 7));
    const small = await send(N.ev('BILL_PAY', { customer: CUST('C-1'), account_id: 'A-1', amount: 10, biller_category: 'GAS' }, 11, 8));
    check('fraud verdict released once', small.body.balance_after === 89990, small);
    const cf = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 10), 12, 9));
    check('confirmed fraud + freeze', cf.body.decision === 'DECLINE' && cf.body.actions.length === 1 && cf.body.facts['counterparty.confirmed_fraud'] === true, cf);
    const after = await send(N.ev('BILL_PAY', { customer: CUST('C-1'), account_id: 'A-1', amount: 10, biller_category: 'GAS' }, 13, 10));
    check('frozen declines', after.body.reason_codes[0] === 'ACCOUNT_FROZEN' && after.body.matched_rules.length === 0, after);
    const inc = await send(N.ev('SALARY_CREDIT', { customer: CUST('C-1'), account_id: 'A-1', amount: 100, source: 'ACME' }, 14, 11));
    check('credit into frozen', inc.body.decision === 'APPROVE' && inc.body.balance_after === 90090, inc);
    const nonMoney = await send(N.ev('SIM_SWAP', { customer: CUST('C-1') }, 15, 12));
    check('plain ack', JSON.stringify(nonMoney.body) === JSON.stringify({ decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] }), nonMoney);
  }

  // ---------------- INTERNAL transfer ----------------
  {
    const N = night([]);
    await N.start();
    const it = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 3000, { rail: 'INTERNAL', counterparty: { account_id: 'A-2', bank: 'BCB', name: 'x', first_seen: '2026-01-01' } }), 5, 2));
    check('internal debit', it.body.balance_after === 97000, it);
    const r = await send(N.ev('MFS_CASHOUT', { customer: CUST('C-2'), account_id: 'A-2', amount: 8000, agent_id: 'AG', geo: 'Dhaka' }, 6, 3));
    check('internal credited receiver', r.body.decision === 'APPROVE' && r.body.balance_after === 0, r);
  }

  // ---------------- INTERNAL hold + LEGIT verdict; hold capacity per hour ----------------
  {
    const N = night([{ id: 'H', priority: 1, enabled: true, text: 'If the amount is 1000 Taka or more, hold it for the analysts as mule activity and keep checking the rest.' }], { cap: 1 });
    await N.start();
    const internal = { rail: 'INTERNAL', counterparty: { account_id: 'A-2', bank: 'BCB', name: 'x', first_seen: null } };
    const h = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 2000, internal), 5, 2)); // 22:35
    check('internal hold', h.body.decision === 'HOLD' && h.body.balance_after === 98000, h);
    const sameHour = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 2000), 10, 3)); // 22:40, cap used
    check('same hour capacity', sameHour.body.reason_codes[0] === 'HOLD_CAPACITY_EXCEEDED', sameHour);
    const nextHour = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 2000), 35, 4)); // 23:05
    check('new hour new capacity', nextHour.body.decision === 'HOLD', nextHour);
    const before = await send(N.ev('MFS_CASHOUT', { customer: CUST('C-2'), account_id: 'A-2', amount: 6000, agent_id: 'AG', geo: 'D' }, 36, 5));
    check('receiver not credited while held', before.body.reason_codes[0] === 'INSUFFICIENT_FUNDS', before);
    await send(N.ev('ANALYST_VERDICT', { ref_seq: 2, verdict: 'LEGIT' }, 37, 6));
    const after = await send(N.ev('MFS_CASHOUT', { customer: CUST('C-2'), account_id: 'A-2', amount: 6000, agent_id: 'AG', geo: 'D' }, 38, 7));
    check('LEGIT credits receiver', after.body.decision === 'APPROVE' && after.body.reason_codes[0] === 'HOLD_CAPACITY_EXCEEDED' && after.body.balance_after === 1000, after);
    await send(N.ev('ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }, 39, 8)); // already resolved: no money effect
    const chk = await send(N.ev('BILL_PAY', { customer: CUST('C-1'), account_id: 'A-1', amount: 1, biller_category: 'GAS' }, 40, 9));
    check('resolved hold not released again', chk.body.balance_after === 98000 - 2000 - 2000 - 1, chk);
  }

  // ---------------- many consecutive lost seqs stay under 8 s ----------------
  {
    const N = night([], { gap: 1500 });
    await N.start();
    const t0 = Date.now();
    const r = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 10), 20, 8)); // seqs 2..7 never arrive
    const ms = Date.now() - t0;
    check('6 lost seqs answered < 7s', r.status === 200 && ms < 7000 && r.body.balance_after === 99990, { ms, r });
    const late = await send(N.ev('TRANSFER', transfer('A-1', 'C-1', 10), 10, 4));
    check('lost seq later stale', late.body.error === 'STALE_SEQ', late);
  }

  console.log(failed ? `${failed}/${n} engine checks failed` : `all ${n} engine checks passed`);
  process.exit(failed ? 1 : 0);
})();
