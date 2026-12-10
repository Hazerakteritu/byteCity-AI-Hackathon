'use strict';
// Evaluate compiled rules (Rule Language §1.3, §1.4).
// Every condition is exactly true or false; missing facts make a leaf false
// (except is_missing), including neq and not_in.

function scalarType(v) {
  if (v === null || v === undefined) return 'missing';
  if (Array.isArray(v)) return 'array';
  return typeof v; // 'string' | 'number' | 'boolean' | 'object'
}

function sameScalar(a, b) {
  const ta = scalarType(a);
  return ta === scalarType(b) && (ta === 'string' || ta === 'number' || ta === 'boolean') && a === b;
}

function evalLeaf(op, f, val) {
  if (op === 'is_missing') return f === undefined || f === null;
  if (f === undefined || f === null) return false;
  const tf = scalarType(f);
  switch (op) {
    case 'eq':
      return scalarType(val) === tf && sameScalar(f, val);
    case 'neq':
      return scalarType(val) === tf && (tf === 'string' || tf === 'number' || tf === 'boolean') && f !== val;
    case 'gt': return tf === 'number' && typeof val === 'number' && f > val;
    case 'gte': return tf === 'number' && typeof val === 'number' && f >= val;
    case 'lt': return tf === 'number' && typeof val === 'number' && f < val;
    case 'lte': return tf === 'number' && typeof val === 'number' && f <= val;
    case 'in':
      if (!Array.isArray(val) || !(tf === 'string' || tf === 'number' || tf === 'boolean')) return false;
      return val.some((x) => sameScalar(x, f));
    case 'not_in':
      if (!Array.isArray(val) || !(tf === 'string' || tf === 'number' || tf === 'boolean')) return false;
      return !val.some((x) => sameScalar(x, f));
    case 'contains_any': {
      if (tf !== 'string' || !Array.isArray(val)) return false;
      const hay = f.normalize('NFC').toLowerCase();
      return val.some((x) => typeof x === 'string' && hay.includes(x.normalize('NFC').toLowerCase()));
    }
    default:
      return false;
  }
}

function evalCond(c, get) {
  if (!c || typeof c !== 'object') return false;
  if (Array.isArray(c.all)) return c.all.every((x) => evalCond(x, get));
  if (Array.isArray(c.any)) return c.any.some((x) => evalCond(x, get));
  if (Object.prototype.hasOwnProperty.call(c, 'not')) return !evalCond(c.not, get);
  if (typeof c.fact === 'string') return evalLeaf(c.op, get(c.fact), c.value);
  return false;
}

function collectFacts(c, out) {
  if (!c || typeof c !== 'object') return out;
  if (Array.isArray(c.all)) c.all.forEach((x) => collectFacts(x, out));
  else if (Array.isArray(c.any)) c.any.forEach((x) => collectFacts(x, out));
  else if (Object.prototype.hasOwnProperty.call(c, 'not')) collectFacts(c.not, out);
  else if (typeof c.fact === 'string') out.add(c.fact);
  return out;
}

const SEVERITY = { APPROVE: 0, HOLD: 1, DECLINE: 2 };

// Run the live ruleset. Returns { matched: [rule], decision, reasons, freeze }.
function runRules(ruleset, get) {
  const matched = [];
  for (const r of ruleset.rules) {
    if (!r.enabled || !r.compiled) continue;
    if (evalCond(r.compiled.when, get)) {
      matched.push(r);
      if (r.compiled.stop) break;
    }
  }
  if (matched.length === 0) {
    return {
      matched,
      decision: ruleset.default.decision,
      reasons: [ruleset.default.reason || 'NONE'],
      freeze: false,
    };
  }
  let decision = 'APPROVE';
  for (const r of matched) {
    if (SEVERITY[r.compiled.then.decision] > SEVERITY[decision]) decision = r.compiled.then.decision;
  }
  const reasons = [];
  for (const r of matched) {
    const rc = r.compiled.then.reason;
    if (rc && rc !== 'NONE' && !reasons.includes(rc)) reasons.push(rc);
  }
  if (reasons.length === 0) reasons.push('NONE');
  const freeze = decision === 'DECLINE'
    && matched.some((r) => r.compiled.then.decision === 'DECLINE' && r.compiled.then.freeze);
  return { matched, decision, reasons, freeze };
}

module.exports = { evalCond, evalLeaf, collectFacts, runRules };
