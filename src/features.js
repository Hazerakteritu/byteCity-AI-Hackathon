'use strict';
// Facts a rule can read (Rule Language §1.5, §1.6 and the keyword table §2).
//   event.<path>  - a field of the current event
//   built-ins     - account.balance, txn.*, counterparty.*
//   f.<name>      - features computed from the night's history
// A fact that is missing is returned as `undefined`.

const { MONEY_OUT } = require('./validate');

const OUT = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];

// The key a feature shares with the current event.
const KEYS = {
  account: (e) => e.account_id,
  customer: (e) => (e.customer ? e.customer.id : undefined),
  card: (e) => e.card_id,
  device: (e) => e.device_id,
  payee: (e) => (e.counterparty ? e.counterparty.account_id : undefined),
};

const amountOf = (e) => e.amount;

// ---------------------------------------------------------------------------
// Feature table. Every row mirrors one row of the keyword table.
//   types  : event types that count
//   key    : shared key with the current event
//   win    : window in minutes ([t-W, t], both ends included); undefined = whole night
//   agg    : count | distinct | sum | max | last | since
//   field  : value read for distinct / last
//   filter : extra condition on the past event
//   inc    : the current event also counts if it qualifies
//   empty  : value when nothing counts (0) or undefined (= missing)
// ---------------------------------------------------------------------------
const FEATURES = {};
function def(name, spec) { FEATURES[name] = spec; }

def('f.agents_90m', { types: ['MFS_CASHOUT'], key: 'account', win: 90, agg: 'distinct', field: (e) => e.agent_id, inc: true, empty: 0 });
def('f.bills_20m', { types: ['BILL_PAY'], key: 'account', win: 20, agg: 'count', empty: 0 });
def('f.card_30m', { types: ['CARD_TXN'], key: 'card', win: 30, agg: 'count', empty: 0 });
def('f.card_cnt_5m', { types: ['CARD_TXN'], key: 'card', win: 5, agg: 'count', empty: 0 });
def('f.card_count_10m', { types: ['CARD_TXN'], key: 'card', win: 10, agg: 'count', empty: 0 });
def('f.card_max_120m', { types: ['CARD_TXN'], key: 'card', win: 120, agg: 'max', inc: true });
def('f.card_max_30m', { types: ['CARD_TXN'], key: 'card', win: 30, agg: 'max' });
def('f.card_txn_15m', { types: ['CARD_TXN'], key: 'card', win: 15, agg: 'count', empty: 0 });
def('f.cash_count_60m', { types: ['MFS_CASHOUT'], key: 'customer', win: 60, agg: 'count', empty: 0 });
def('f.cash_max_45m', { types: ['MFS_CASHOUT'], key: 'account', win: 45, agg: 'max' });
def('f.cashouts_10m', { types: ['MFS_CASHOUT'], key: 'account', win: 10, agg: 'count', empty: 0 });
def('f.cp_senders_30m', { types: ['TRANSFER'], key: 'payee', win: 30, agg: 'distinct', field: (e) => e.account_id, inc: true, empty: 0 });
def('f.cust_amt_60m', { types: ['TRANSFER', 'LOGIN'], key: 'customer', win: 60, agg: 'sum', empty: 0 });
def('f.dev_big_60m', { types: ['TRANSFER', 'MFS_CASHOUT'], key: 'device', win: 60, agg: 'count', filter: (e) => typeof e.amount === 'number' && e.amount >= 10000, empty: 0 });
def('f.dev_fail_30m', { types: ['LOGIN'], key: 'device', win: 30, agg: 'count', filter: (e) => e.success === false, empty: 0 });
def('f.dev_people_60m', { types: ['LOGIN', 'TRANSFER'], key: 'device', win: 60, agg: 'distinct', field: (e) => (e.customer ? e.customer.id : undefined), empty: 0 });
def('f.devices_60m', { types: ['LOGIN'], key: 'customer', win: 60, agg: 'distinct', field: (e) => e.device_id, empty: 0 });
def('f.failed_25m', { types: ['LOGIN'], key: 'customer', win: 25, agg: 'count', filter: (e) => e.success === false, empty: 0 });
for (const n of [20, 30, 45, 60]) {
  def(`f.failed_logins_${n}m`, { types: ['LOGIN'], key: 'customer', win: n, agg: 'count', filter: (e) => e.success === false, empty: 0 });
}
def('f.last_memo', { types: ['TRANSFER'], key: 'account', agg: 'last', field: (e) => e.memo });
def('f.last_out_memo', { types: ['TRANSFER', 'MFS_CASHOUT'], key: 'account', agg: 'last', field: (e) => e.memo });
def('f.last_reset_method', { types: ['PASSWORD_RESET'], key: 'customer', agg: 'last', field: (e) => e.method });
def('f.mins_since_device_change', { types: ['DEVICE_CHANGE'], key: 'customer', agg: 'since' });
def('f.mins_since_fail', { types: ['LOGIN'], key: 'customer', agg: 'since', filter: (e) => e.success === false });
def('f.mins_since_login', { types: ['LOGIN'], key: 'customer', agg: 'since', filter: (e) => e.success === true });
def('f.mins_since_out', { types: OUT, key: 'account', agg: 'since' });
def('f.mins_since_reset', { types: ['PASSWORD_RESET'], key: 'customer', agg: 'since' });
def('f.mins_since_sim_swap', { types: ['SIM_SWAP'], key: 'customer', agg: 'since' });
def('f.new_device', { types: ['DEVICE_CHANGE'], key: 'customer', agg: 'last', field: (e) => e.new_device_id });
def('f.out_cnt_60m', { types: OUT, key: 'account', win: 60, agg: 'count', empty: 0 });
for (const n of [10, 15, 20, 25, 30]) {
  def(`f.out_count_${n}m`, { types: OUT, key: 'account', win: n, agg: 'count', empty: 0 });
}
def('f.out_new_sum_90m', { types: ['TRANSFER'], key: 'account', win: 90, agg: 'sum', filter: (e) => !e.counterparty || e.counterparty.first_seen === undefined || e.counterparty.first_seen === null, empty: 0 });
def('f.out_sum_30m_inc', { types: OUT, key: 'account', win: 30, agg: 'sum', inc: true, empty: 0 });
for (const n of [15, 30, 60, 90]) {
  def(`f.out_sum_${n}m`, { types: OUT, key: 'account', win: n, agg: 'sum', empty: 0 });
}
def('f.payers_60m', { types: ['TRANSFER'], key: 'payee', win: 60, agg: 'distinct', field: (e) => e.account_id, empty: 0 });
def('f.senders_15m', { types: ['TRANSFER'], key: 'payee', win: 15, agg: 'distinct', field: (e) => e.account_id, inc: true, empty: 0 });
def('f.senders_to_cp_60m', { types: ['TRANSFER'], key: 'payee', win: 60, agg: 'distinct', field: (e) => e.account_id, inc: true, empty: 0 });
def('f.small_card_10m', { types: ['CARD_TXN'], key: 'card', win: 10, agg: 'count', filter: (e) => typeof e.amount === 'number' && e.amount <= 100, empty: 0 });
def('f.tr_max_60m', { types: ['TRANSFER'], key: 'account', win: 60, agg: 'max' });

const BUILTINS = new Set([
  'account.balance', 'txn.hour', 'txn.geo_is_home', 'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new', 'counterparty.first_seen_days', 'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
]);

const tms = (ts) => Date.parse(ts);
const present = (v) => v !== undefined && v !== null;

function computeFeature(spec, ev, history) {
  const keyOf = KEYS[spec.key];
  const kv = keyOf(ev);
  if (!present(kv)) return undefined; // current event has no value at the key
  const t = tms(ev.ts);
  const qualifies = (e) => spec.types.includes(e.type)
    && keyOf(e) === kv
    && (!spec.filter || spec.filter(e));

  if (spec.agg === 'last' || spec.agg === 'since') {
    for (let i = history.length - 1; i >= 0; i--) {
      const e = history[i];
      if (!qualifies(e)) continue;
      if (spec.agg === 'since') return Math.floor((t - tms(e.ts)) / 60000);
      const v = spec.field(e);
      return present(v) ? v : undefined;
    }
    return undefined;
  }

  const lo = t - spec.win * 60000;
  const items = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const e = history[i];
    const te = tms(e.ts);
    if (te < lo) break; // history is in ts order
    if (te <= t && qualifies(e)) items.push(e);
  }
  if (spec.inc && qualifies(ev)) items.push(ev);

  switch (spec.agg) {
    case 'count':
      return items.length;
    case 'distinct': {
      const set = new Set();
      for (const e of items) {
        const v = spec.field(e);
        if (present(v)) set.add(typeof v + ':' + JSON.stringify(v));
      }
      return set.size;
    }
    case 'sum': {
      let s = 0;
      for (const e of items) if (typeof e.amount === 'number') s += e.amount;
      return s;
    }
    case 'max': {
      let m;
      for (const e of items) {
        const a = amountOf(e);
        if (typeof a === 'number' && (m === undefined || a > m)) m = a;
      }
      return m;
    }
    default:
      return undefined;
  }
}

function eventField(ev, path) {
  let cur = ev;
  for (const p of path.split('.')) {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, p)) return undefined;
    cur = cur[p];
  }
  return present(cur) ? cur : undefined;
}

function dayNumber(dateStr) { // YYYY-MM-DD -> days since epoch
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

function builtin(name, ev, sess) {
  const out = MONEY_OUT.has(ev.type);
  const isTransfer = ev.type === 'TRANSFER';
  switch (name) {
    case 'account.balance':
      return out ? sess.balances.get(ev.account_id) : undefined;
    case 'txn.hour':
      return out ? parseInt(ev.ts.slice(11, 13), 10) : undefined;
    case 'txn.geo_is_home':
      if (!out || typeof ev.geo !== 'string') return undefined;
      return ev.geo === (ev.customer ? ev.customer.home_geo : undefined);
    case 'txn.amount_pct_of_monthly_avg': {
      if (!out || typeof ev.amount !== 'number') return undefined;
      const avg = ev.customer && typeof ev.customer.avg_monthly_out === 'number' ? ev.customer.avg_monthly_out : 0;
      return Number((BigInt(ev.amount) * 100n) / BigInt(Math.max(1, avg)));
    }
    case 'counterparty.is_new':
      return isTransfer ? ev.counterparty.first_seen === null || ev.counterparty.first_seen === undefined : undefined;
    case 'counterparty.first_seen_days': {
      if (!isTransfer || !present(ev.counterparty.first_seen)) return undefined;
      return dayNumber(ev.ts.slice(0, 10)) - dayNumber(ev.counterparty.first_seen);
    }
    case 'counterparty.confirmed_fraud':
      return isTransfer ? sess.fraudPayees.has(ev.counterparty.account_id) : undefined;
    case 'counterparty.mins_since_beneficiary_add': {
      if (!isTransfer) return undefined;
      const cid = ev.customer ? ev.customer.id : undefined;
      const payee = ev.counterparty.account_id;
      const t = tms(ev.ts);
      for (let i = sess.history.length - 1; i >= 0; i--) {
        const e = sess.history[i];
        if (e.type === 'BENEFICIARY_ADD' && e.customer && e.customer.id === cid
          && e.beneficiary && e.beneficiary.account_id === payee) {
          return Math.floor((t - tms(e.ts)) / 60000);
        }
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

function isKnownFact(name) {
  return name.startsWith('event.') || BUILTINS.has(name) || Object.prototype.hasOwnProperty.call(FEATURES, name);
}

// Value of any fact keyword for the current event (undefined = missing).
function computeFact(name, ev, sess) {
  if (name.startsWith('event.')) return eventField(ev, name.slice(6));
  if (BUILTINS.has(name)) return builtin(name, ev, sess);
  const spec = FEATURES[name];
  // count/distinct/sum already yield 0 when nothing counts; computeFeature
  // returns undefined only for "missing" (no key on this event, or max/last/since of nothing).
  if (spec) return computeFeature(spec, ev, sess.history);
  return undefined; // not in the keyword table -> missing
}

// Facts reported in the response: built-ins and features only (no event.*).
function isReportedFact(name) {
  return BUILTINS.has(name) || Object.prototype.hasOwnProperty.call(FEATURES, name);
}

module.exports = { computeFact, isKnownFact, isReportedFact, FEATURES, BUILTINS };
