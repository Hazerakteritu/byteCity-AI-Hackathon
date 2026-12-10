'use strict';
// Request validation (Problem Statement §7 and §8.4).
// Every invalid event gets exactly one 400 error code and changes no state.

const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+06:00$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const EVENT_TYPES = new Set([
  'ANALYST_VERDICT', 'BENEFICIARY_ADD', 'BILL_PAY', 'CARD_TXN', 'DEVICE_CHANGE',
  'LOGIN', 'MFS_CASHOUT', 'PASSWORD_RESET', 'REMITTANCE_IN', 'RULES_UPDATE',
  'SALARY_CREDIT', 'SESSION_END', 'SESSION_START', 'SIM_SWAP', 'TRANSFER',
]);
const MONEY_IN = new Set(['SALARY_CREDIT', 'REMITTANCE_IN']);
const MONEY_OUT = new Set(['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY']);

const SEGMENTS = ['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL'];
const AGE_BANDS = ['18-25', '26-35', '36-45', '46-59', '60+'];
const RAILS = ['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'];
const ENTRY_MODES = ['ONLINE', 'POS'];
const VERDICTS = ['FRAUD', 'LEGIT'];

class VErr extends Error {
  constructor(code) { super(code); this.code = code; }
}
const MISSING = () => new VErr('MISSING_FIELD');
const INVALID = () => new VErr('INVALID_FIELD');

function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function isTs(v) { return typeof v === 'string' && TS_RE.test(v) && !Number.isNaN(Date.parse(v)); }
function isDate(v) { return typeof v === 'string' && DATE_RE.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')); }

function need(o, k) {
  if (!Object.prototype.hasOwnProperty.call(o, k) || o[k] === null) throw MISSING();
  return o[k];
}
function str(o, k) { const v = need(o, k); if (typeof v !== 'string') throw INVALID(); return v; }
function int(o, k, min) {
  const v = need(o, k);
  if (typeof v !== 'number' || !Number.isInteger(v) || (min !== undefined && v < min)) throw INVALID();
  return v;
}
function bool(o, k) { const v = need(o, k); if (typeof v !== 'boolean') throw INVALID(); return v; }
function enm(o, k, vals) { const v = need(o, k); if (!vals.includes(v)) throw INVALID(); return v; }
function obj(o, k) { const v = need(o, k); if (!isObj(v)) throw INVALID(); return v; }
function ts(o, k) { const v = need(o, k); if (!isTs(v)) throw INVALID(); return v; }

function customer(ev) {
  const c = obj(ev, 'customer');
  str(c, 'id');
  enm(c, 'segment', SEGMENTS);
  enm(c, 'age_band', AGE_BANDS);
  int(c, 'account_age_days', 0);
  int(c, 'last_active_days', 0);
  int(c, 'avg_monthly_out', 0);
  str(c, 'home_geo');
}
function amount(ev) { int(ev, 'amount', 1); }
function memo(ev) {
  if (Object.prototype.hasOwnProperty.call(ev, 'memo') && ev.memo !== null && typeof ev.memo !== 'string') throw INVALID();
}

const TYPE_CHECKS = {
  ANALYST_VERDICT(ev) { int(ev, 'ref_seq', 1); enm(ev, 'verdict', VERDICTS); },
  BENEFICIARY_ADD(ev) {
    customer(ev);
    const b = obj(ev, 'beneficiary');
    str(b, 'account_id'); str(b, 'bank'); str(b, 'name');
  },
  BILL_PAY(ev) { customer(ev); str(ev, 'account_id'); amount(ev); str(ev, 'biller_category'); },
  CARD_TXN(ev) {
    customer(ev); str(ev, 'account_id'); amount(ev); str(ev, 'card_id');
    const m = obj(ev, 'merchant');
    str(m, 'id'); str(m, 'category'); str(m, 'country');
    enm(ev, 'entry_mode', ENTRY_MODES);
  },
  DEVICE_CHANGE(ev) { customer(ev); str(ev, 'old_device_id'); str(ev, 'new_device_id'); },
  LOGIN(ev) { customer(ev); str(ev, 'device_id'); str(ev, 'geo'); bool(ev, 'success'); },
  MFS_CASHOUT(ev) { customer(ev); str(ev, 'account_id'); amount(ev); str(ev, 'agent_id'); str(ev, 'geo'); memo(ev); },
  PASSWORD_RESET(ev) { customer(ev); str(ev, 'device_id'); str(ev, 'method'); },
  REMITTANCE_IN(ev) { customer(ev); str(ev, 'account_id'); amount(ev); str(ev, 'source_country'); },
  RULES_UPDATE(ev) { obj(ev, 'rules'); },
  SALARY_CREDIT(ev) { customer(ev); str(ev, 'account_id'); amount(ev); str(ev, 'source'); },
  SESSION_END() {},
  SESSION_START(ev) {
    const c = obj(ev, 'config');
    ts(c, 'night_start'); ts(c, 'night_end');
    int(c, 'hold_capacity_per_hour', 0);
    int(c, 'gap_timeout_ms', 0);
    const accts = need(c, 'accounts');
    if (!Array.isArray(accts)) throw INVALID();
    for (const a of accts) {
      if (!isObj(a)) throw INVALID();
      str(a, 'account_id'); str(a, 'customer_id'); int(a, 'balance');
    }
    obj(c, 'rules');
  },
  SIM_SWAP(ev) { customer(ev); },
  TRANSFER(ev) {
    customer(ev); str(ev, 'account_id'); amount(ev);
    enm(ev, 'rail', RAILS);
    str(ev, 'device_id'); str(ev, 'geo');
    const cp = obj(ev, 'counterparty');
    str(cp, 'account_id'); str(cp, 'bank'); str(cp, 'name');
    if (!Object.prototype.hasOwnProperty.call(cp, 'first_seen')) throw MISSING();
    if (cp.first_seen !== null && !isDate(cp.first_seen)) throw INVALID();
    memo(ev);
  },
};

// Returns null when valid, otherwise an error code string.
// `getSession(id)` returns the session (or undefined) so we can check
// UNKNOWN_SESSION and UNKNOWN_ACCOUNT.
function validate(ev, getSession) {
  try {
    // 1. envelope presence
    for (const k of ['session_id', 'seq', 'type', 'ts', 'received_at']) need(ev, k);
    // 2. type
    if (typeof ev.type !== 'string' || !EVENT_TYPES.has(ev.type)) return 'UNKNOWN_TYPE';
    // 3. envelope types
    if (typeof ev.session_id !== 'string') throw INVALID();
    int(ev, 'seq', 1);
    ts(ev, 'ts'); ts(ev, 'received_at');
    // received_at is "never earlier than ts" (§7.2): earlier is an impossible value
    if (Date.parse(ev.received_at) < Date.parse(ev.ts)) throw INVALID();
    // 4. type-specific fields
    TYPE_CHECKS[ev.type](ev);
  } catch (e) {
    if (e instanceof VErr) return e.code;
    throw e;
  }
  // 5. session
  const s = getSession(ev.session_id);
  if (!s) return ev.type === 'SESSION_START' ? null : 'UNKNOWN_SESSION';
  // 6. accounts
  if (MONEY_IN.has(ev.type) || MONEY_OUT.has(ev.type)) {
    if (!s.balances.has(ev.account_id)) return 'UNKNOWN_ACCOUNT';
    if (ev.type === 'TRANSFER' && ev.rail === 'INTERNAL' && !s.balances.has(ev.counterparty.account_id)) {
      return 'UNKNOWN_ACCOUNT';
    }
  }
  return null;
}

module.exports = { validate, MONEY_IN, MONEY_OUT, EVENT_TYPES, isObj };
