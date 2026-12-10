'use strict';
// Night Watch engine: one Session per session_id (one simulated night).
//
// Ordering: events are processed strictly in seq order. An event that arrives
// early waits (its HTTP request stays open) until every earlier seq has been
// processed, or until the missing seq is given up after gap_timeout_ms.
// Node.js runs our JS on one thread, so once events are ordered there are no
// races on balances: a "rush" of 30 requests is applied one by one in seq order.

const { validate, MONEY_IN, MONEY_OUT, isObj } = require('./validate');
const { compileRuleset, emptyRuleset } = require('./compiler');
const { runRules } = require('./rules');
const { computeFact, isReportedFact } = require('./features');

const sessions = new Map();
const MAX_HOLD_MS = 6500; // keep every held request well inside the 8 s timeout

const ack = () => ({ decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });
const errResp = (status, code) => ({ status, body: { error: code } });
const clone = (r) => ({ status: r.status, body: JSON.parse(JSON.stringify(r.body)) });

function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}
// Identity of a delivery for duplicate detection. received_at is a network
// artefact (Problem Statement §7.2), so it is not part of the payload.
function payloadKey(ev) {
  const { received_at: _ignored, ...rest } = ev;
  return canon(rest);
}

class Session {
  constructor(ev) {
    const cfg = ev.config;
    this.id = ev.session_id;
    this.gapMs = Number.isInteger(cfg.gap_timeout_ms) ? cfg.gap_timeout_ms : 1500;
    this.holdCap = cfg.hold_capacity_per_hour;
    this.balances = new Map(); // account_id -> available balance
    for (const a of cfg.accounts) this.balances.set(a.account_id, a.balance);
    this.frozen = new Set();
    this.holds = new Map(); // seq -> { account, amount, internalTo, open }
    this.holdsUsed = new Map(); // 'YYYY-MM-DDTHH' -> count of final HOLDs
    this.fraudPayees = new Set();
    this.ruleset = emptyRuleset();
    this.history = []; // processed events, seq order
    this.events = new Map(); // seq -> processed event
    this.store = new Map(); // seq -> { key, resp }
    this.pending = new Map(); // seq -> { ev, key, waiters }
    this.nextSeq = 1;
    this.timer = null;
    this.lastSeen = Date.now();
  }

  submit(ev) {
    this.lastSeen = Date.now();
    const key = payloadKey(ev);
    const seq = ev.seq;
    const done = this.store.get(seq);
    if (done) return Promise.resolve(done.key === key ? clone(done.resp) : errResp(409, 'PAYLOAD_MISMATCH'));
    if (seq < this.nextSeq) return Promise.resolve(errResp(409, 'STALE_SEQ')); // given up
    const p = this.pending.get(seq);
    if (p) {
      if (p.key !== key) return Promise.resolve(errResp(409, 'PAYLOAD_MISMATCH'));
      return new Promise((resolve) => p.waiters.push(resolve));
    }
    return new Promise((resolve) => {
      this.pending.set(seq, { ev, key, waiters: [resolve], arrived: Date.now() });
      this.drain();
    });
  }

  drain() {
    let progressed = false;
    while (this.pending.has(this.nextSeq)) {
      const p = this.pending.get(this.nextSeq);
      this.pending.delete(this.nextSeq);
      let resp;
      try {
        resp = this.process(p.ev);
      } catch (e) {
        console.error('process error', this.id, p.ev.seq, e);
        resp = { status: 200, body: ack() };
      }
      this.store.set(p.ev.seq, { key: p.key, resp });
      for (const w of p.waiters) w(clone(resp));
      this.nextSeq++;
      progressed = true;
    }
    if (progressed && this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.pending.size > 0 && !this.timer) {
      // Normally wait gap_timeout_ms for the missing seq. Several missing seqs in a
      // row would add up, so never let a waiting request get near the grader's
      // 8 s limit: once the oldest waiter has waited MAX_HOLD_MS, give up at once.
      let oldest = Infinity;
      for (const p of this.pending.values()) if (p.arrived < oldest) oldest = p.arrived;
      const delay = Math.max(0, Math.min(this.gapMs, oldest + MAX_HOLD_MS - Date.now()));
      this.timer = setTimeout(() => {
        this.timer = null;
        // Give up the missing seq: it will never be processed (late copy -> STALE_SEQ).
        this.nextSeq++;
        this.drain();
      }, delay);
    }
  }

  process(ev) {
    let resp;
    switch (ev.type) {
      case 'SESSION_START':
        this.ruleset = compileRuleset(ev.config.rules);
        resp = { status: 200, body: ack() };
        break;
      case 'RULES_UPDATE':
        this.ruleset = compileRuleset(ev.rules, this.ruleset);
        resp = { status: 200, body: ack() };
        break;
      case 'ANALYST_VERDICT':
        this.verdict(ev);
        resp = { status: 200, body: ack() };
        break;
      default:
        if (MONEY_IN.has(ev.type)) resp = this.moneyIn(ev);
        else if (MONEY_OUT.has(ev.type)) resp = this.moneyOut(ev);
        else resp = { status: 200, body: ack() };
    }
    this.history.push(ev);
    this.events.set(ev.seq, ev);
    return resp;
  }

  verdict(ev) {
    const h = this.holds.get(ev.ref_seq);
    if (h && h.open) {
      h.open = false;
      if (ev.verdict === 'FRAUD') {
        this.balances.set(h.account, this.balances.get(h.account) + h.amount); // released
      } else if (h.internalTo) {
        this.balances.set(h.internalTo, this.balances.get(h.internalTo) + h.amount); // captured
      }
    }
    if (ev.verdict === 'FRAUD') {
      const ref = this.events.get(ev.ref_seq);
      if (ref && ref.type === 'TRANSFER' && ref.counterparty) this.fraudPayees.add(ref.counterparty.account_id);
    }
  }

  moneyIn(ev) {
    const bal = this.balances.get(ev.account_id) + ev.amount;
    this.balances.set(ev.account_id, bal);
    return {
      status: 200,
      body: {
        decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [],
        balance_after: bal, facts: {},
        explanation: `APPROVE: ${ev.type} of ${ev.amount} credited to ${ev.account_id}; money coming in is always credited.`,
      },
    };
  }

  moneyOut(ev) {
    const acct = ev.account_id;
    const amt = ev.amount;
    const avail = this.balances.get(acct);
    const body = (decision, reasons, explanation) => ({
      decision, reason_codes: reasons, matched_rules: [], actions: [],
      balance_after: avail, facts: {}, explanation,
    });
    // Step 2: frozen account
    if (this.frozen.has(acct)) {
      return { status: 200, body: body('DECLINE', ['ACCOUNT_FROZEN'], `DECLINE: account ${acct} is frozen.`) };
    }
    // Step 3: funds
    if (avail < amt) {
      return { status: 200, body: body('DECLINE', ['INSUFFICIENT_FUNDS'], `DECLINE: available balance ${avail} is lower than amount ${amt}.`) };
    }
    // Step 4: rule engine
    const cache = new Map();
    const get = (name) => {
      if (!cache.has(name)) cache.set(name, computeFact(name, ev, this));
      return cache.get(name);
    };
    const facts = {};
    for (const f of this.ruleset.factNames) {
      if (!isReportedFact(f)) continue;
      const v = get(f);
      facts[f] = v === undefined ? null : v;
    }
    const res = runRules(this.ruleset, get);
    let decision = res.decision;
    let reasons = res.reasons;
    const matchedIds = res.matched.map((r) => r.id);
    let capNote = '';
    // Step 5: hold capacity (by the Dhaka hour in which the event happened)
    if (decision === 'HOLD') {
      const hourKey = ev.ts.slice(0, 13);
      const used = this.holdsUsed.get(hourKey) || 0;
      if (used >= this.holdCap) {
        decision = 'APPROVE';
        reasons = ['HOLD_CAPACITY_EXCEEDED'];
        capNote = ' (rules said HOLD but this hour\'s analyst capacity is used up)';
      } else {
        this.holdsUsed.set(hourKey, used + 1);
      }
    }
    // Step 6: freeze
    const actions = [];
    if (decision === 'DECLINE' && res.freeze) {
      actions.push({ type: 'FREEZE', account_id: acct });
      this.frozen.add(acct);
    }
    // Step 7: apply money effect
    const internalTo = ev.type === 'TRANSFER' && ev.rail === 'INTERNAL' ? ev.counterparty.account_id : null;
    if (decision === 'APPROVE') {
      this.balances.set(acct, avail - amt);
      if (internalTo) this.balances.set(internalTo, this.balances.get(internalTo) + amt);
    } else if (decision === 'HOLD') {
      this.balances.set(acct, avail - amt);
      this.holds.set(ev.seq, { account: acct, amount: amt, internalTo, open: true });
    }
    const factText = Object.entries(facts).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ');
    const by = matchedIds.length ? `by ${matchedIds.join(', ')}` : `by default rule (${this.ruleset.version || 'no ruleset'})`;
    return {
      status: 200,
      body: {
        decision,
        reason_codes: reasons,
        matched_rules: matchedIds,
        actions,
        balance_after: this.balances.get(acct),
        facts,
        explanation: `${decision} ${by} (${reasons.join(', ')})${capNote}${factText ? '; facts: ' + factText : ''}.`,
      },
    };
  }
}

// Drop nights that have been idle for 3 hours (keeps memory flat over the
// 48-hour evaluation window). Idle nights are long finished.
const IDLE_MS = 3 * 60 * 60 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) if (now - s.lastSeen > IDLE_MS && s.pending.size === 0) sessions.delete(id);
}, 10 * 60 * 1000).unref();

async function handleDecide(raw) {
  let ev;
  try {
    ev = JSON.parse(raw);
  } catch {
    return errResp(400, 'MALFORMED_JSON');
  }
  if (!isObj(ev)) return errResp(400, 'MALFORMED_JSON');

  const code = validate(ev, (id) => sessions.get(id));
  if (code) return errResp(400, code);

  let s = sessions.get(ev.session_id);
  if (!s) {
    // validate() only lets an unknown session through for SESSION_START
    s = new Session(ev);
    sessions.set(ev.session_id, s);
  }
  return s.submit(ev);
}

module.exports = { handleDecide, sessions, payloadKey };
