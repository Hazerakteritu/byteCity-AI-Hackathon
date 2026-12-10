'use strict';
// English rule text -> compiled rule (Rule Language §1.1, §1.7).
//
// A deterministic, hand-written parser. The desk's wording is free, but it
// always follows the published conventions (§1.7): numbers in digits, fixed
// boundary words ("X or more" = gte ...), quoted open-text values, explicit
// grouping ("either ... or", "both ... and", "all of these:", "it is not the
// case that"), and fixed outcome words. The parser works in four stages:
//   1. outcome  : decision / reason / freeze / stop, then cut out of the text
//   2. rewrite  : multi-word phrases -> single tokens (ormore, inop, outkinds…)
//   3. structure: recursive descent over the tokens -> all / any / not tree
//   4. clause   : each leaf phrase -> { fact, op, value } via the keyword table

const { collectFacts } = require('./rules');

const REASONS = [
  ['social engineering scam', 'SOCIAL_ENGINEERING_SCAM'],
  ['social engineering', 'SOCIAL_ENGINEERING_SCAM'],
  ['account takeover', 'ACCOUNT_TAKEOVER'],
  ['mule activity', 'MULE_ACTIVITY'],
  ['card testing', 'CARD_TESTING'],
  ['dormant reactivation', 'DORMANT_REACTIVATION'],
  ['no fraud reason', 'NONE'],
];

const NUMWORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const COUNT = '(one|two|three|four|five|six|seven|eight|nine|ten|\\d+)';

// --------------------------------------------------------------------------
// Stage 1: outcome
// --------------------------------------------------------------------------
function extractOutcome(s) {
  const decM = s.match(/\b(approve|hold|decline)\b/);
  if (!decM) throw new Error('no decision word');
  const decision = decM[1].toUpperCase();
  let reason = 'NONE';
  let best = Infinity;
  for (const [phrase, code] of REASONS) {
    const i = s.indexOf(phrase);
    if (i >= 0 && i < best) { best = i; reason = code; }
  }
  const freeze = /\bfreez(e|ing)\b/.test(s) && decision === 'DECLINE';
  const stop = /\b(don'?t|do not|never|no need to)\s+(check|evaluate|look at|run|consider)\s+(any\s+)?(further|more|other|remaining|later|subsequent)\b/.test(s)
    || /\bno (further|more|other) rules?\b/.test(s);
  return { decision, reason, freeze, stop };
}

function stripOutcome(s) {
  let c = s;
  c = c.replace(/\b(?:once|if|when|after) (?:that|this|it|the rule|so) (?:matches|has matched|fires|applies|happens|is the case),?/g, ' ');
  c = c.replace(/\b(?:in that case|in which case|if so|when that happens),?/g, ' ');
  c = c.replace(/\b(?:approve|hold|decline)\s+(?:it|this|that|the (?:payment|transaction|transfer|event|request|cash-out))\b(?:\s*\(?\s*for (?:the )?(?:analysts?|review|analyst review)(?: to (?:review|check|look at))?\s*\)?)?/g, ' ');
  c = c.replace(/\b(?:approve|hold|decline)\b/g, ' ');
  c = c.replace(/\b(?:as|with|for|under)\s+(?:an?\s+)?(?:social engineering scam|social engineering|account takeover|mule activity|card testing|dormant reactivation)(?:\s+(?:reason|case))?\b/g, ' ');
  c = c.replace(/\bwith no fraud reason\b/g, ' ');
  c = c.replace(/\b(?:social engineering scam|account takeover|mule activity|card testing|dormant reactivation|no fraud reason)\b/g, ' ');
  c = c.replace(/\b(?:also\s+)?freez(?:e|ing) (?:the|their|this|that|its|his|her) account\b/g, ' ');
  c = c.replace(/\b(?:then\s+)?(?:don'?t|do not|never|no need to)\s+(?:check|evaluate|look at|run|consider)\s+(?:any\s+)?(?:further|more|other|remaining|later|subsequent)(?:\s+rules?)?\b/g, ' ');
  c = c.replace(/\b(?:then\s+)?keep (?:on )?checking (?:the rest(?: of the rules)?|the remaining rules|further rules|other rules)\b/g, ' ');
  c = c.replace(/\bno (?:further|more|other) rules?(?: (?:are|is) (?:checked|evaluated))?\b/g, ' ');
  c = c.replace(/\b(?:this|it|the rule) (?:applies|matches|fires|kicks in|triggers)(?: only)?(?= (?:when|if)\b)/g, ' ');
  c = c.replace(/\s+/g, ' ');
  // trim dangling connectors at both ends
  let prev;
  do {
    prev = c;
    c = c.replace(/^[\s,.;:]+/, '').replace(/[\s,.;:]+$/, '');
    c = c.replace(/\b(?:and|then|so|but|also|,)\s*$/, '');
    c = c.replace(/^(?:and|then|but|also|so|only|that is|namely)\b\s*/, '');
    c = c.replace(/^(?:if|when|whenever|where|in case|provided that|should)\b\s*/, '');
  } while (c !== prev);
  // a lone ", then" left between condition and the removed outcome
  c = c.replace(/,\s*then\s*(?=[,.;]|$)/g, ' ');
  c = c.replace(/(?:[,;.]\s*(?:and\s*)?){2,}/g, ', ');
  return c.trim();
}

// --------------------------------------------------------------------------
// Stage 2: rewrite multi-word phrases into tokens
// --------------------------------------------------------------------------
function rewrite(c) {
  let s = ' ' + c + ' ';
  const R = (re, to) => { s = s.replace(re, to); };
  // "(not) counting this one" -> single tokens, so their commas do not split clauses
  const THIS = '(?:this|the current)(?: one| event| payment| transfer| transaction| cash-out| card payment| login)?';
  R(new RegExp(`,?\\s*\\(?\\b(?:not counting|excluding|without counting|leaving out|apart from) ${THIS}\\)?(?: itself)?,?`, 'g'), ' excthis ');
  R(new RegExp(`,?\\s*\\(?\\b(?:including|counting|together with|plus|and also counting) ${THIS}(?: too| itself| as well)?\\)?,?`, 'g'), ' incthis ');
  R(new RegExp(`,?\\s*\\(?\\b${THIS.replace('(?: one|', '(?: one|')} (?:included|counts|also counts|counted|itself included)(?: too| as well)?\\)?,?`, 'g'), ' incthis ');
  R(/\(\s*both ends (?:of the window )?(?:are )?included\s*\)/g, ' ');
  R(/,?\s*both ends (?:of the window )?(?:are )?included\b/g, ' ');
  // outgoing payment kinds (four kinds are always said together)
  R(/\(?\s*(?:an?\s+|any\s+)?transfers?\s*,\s*(?:an?\s+)?mfs cash-?outs?\s*,\s*(?:an?\s+)?card payments?\s*,?\s*(?:or|and)\s+(?:an?\s+)?bill payments?\s*\)?/g, ' outkinds ');
  R(/\(?\s*(?:an?\s+)?transfers? (?:or|and) (?:an?\s+)?mfs cash-?outs?\s*\)?/g, ' trcash ');
  R(/\(?\s*(?:an?\s+)?mfs cash-?outs? (?:or|and) (?:an?\s+)?transfers?\s*\)?/g, ' trcash ');
  R(/\(?\s*(?:an?\s+)?transfers? (?:or|and) (?:an?\s+)?log ?-?ins?\s*\)?/g, ' trlogin ');
  R(/\(?\s*(?:an?\s+)?log ?-?ins? (?:or|and) (?:an?\s+)?transfers?\s*\)?/g, ' trlogin ');
  R(/\blogged in or (?:made |sent )?(?:a )?transfers?\b|\b(?:made |sent )?(?:a )?transfers? or logged in\b/g, ' trlogin ');
  R(/\(?\s*(?:an?\s+)?transfers? (?:or|and) (?:an?\s+)?cash-?outs?\s*\)?/g, ' trcash ');
  R(/\(?\s*(?:an?\s+)?cash-?outs? (?:or|and) (?:an?\s+)?transfers?\s*\)?/g, ' trcash ');
  R(/\b(?:transferred|sent money) or cashed out\b|\bcashed out or (?:transferred|sent money)\b/g, ' trcash ');
  // whatever is left inside parentheses is descriptive: keep the words, drop separators
  R(/\(([^()]*)\)/g, (m, inner) => ' ' + inner.replace(/[,;:]/g, ' ').replace(/\b(?:or|and)\b/g, ' ') + ' ');
  // empty lists / empty groups
  R(/\b(?:all|each) of an empty list of conditions(?: (?:are|is) (?:met|true)| hold)?(?:,? which is always true)?/g, ' truecond ');
  R(/\b(?:any|at least one)(?: one)? of an empty list of conditions(?: (?:is|are) (?:met|true)| holds?)?(?:,? which is never true)?/g, ' falsecond ');
  R(/\bcontains? any of an empty list(?: of [a-z ]+?)?(?:,? ignoring case)?(?:,? which is (?:never|always) true)?(?=[\s,.;]|$)/g, ' containsop emptylist ');
  R(/\b(?:is|was|are)? ?none of an empty list(?: of [a-z ]+?)?(?:,? which is (?:never|always) true)?(?=[\s,.;]|$)/g, ' notinop emptylist ');
  R(/\b(?:is|was|are)? ?one of an empty list(?: of [a-z ]+?)?(?:,? which is (?:never|always) true)?(?=[\s,.;]|$)/g, ' inop emptylist ');
  // operators
  R(/\bcontains? any of (?:these|the following)(?: (?:words|phrases|strings|values|texts))?,?\s*(?:\(?\s*ignoring (?:the )?case\s*\)?)?\s*:?/g, ' containsop ');
  R(/\b(?:ignoring case,?\s*)contains? any of (?:these|the following)(?: (?:words|phrases|strings|values))?\s*:?/g, ' containsop ');
  R(/\b(?:is|was|are) none of(?: these| the following)?(?: values)?\s*:?/g, ' notinop ');
  R(/\b(?:is|was|are) one of(?: these| the following)?(?: values)?\s*:?/g, ' inop ');
  R(/\b(?:is|was) missing (?:or null|or empty)\b/g, ' ismissingop ');
  R(/\b(?:is|was) (?:null or missing|missing)\b/g, ' ismissingop ');
  R(/\b(?:is|was) (?:not equal to|something other than|anything other than|different from|other than)\b/g, ' neqop ');
  R(/\b(?:does not|doesn't) equal\b/g, ' neqop ');
  R(/\b(?:is|was) (?:equal to|exactly)\b/g, ' eqop ');
  R(/\bequals\b/g, ' eqop ');
  R(/\bno more than\b/g, ' atmost ');
  R(/\bno fewer than\b|\bno less than\b|\bat least\b/g, ' atleast ');
  R(/\bat most\b/g, ' atmost ');
  R(/\b(?:more|greater|higher|larger|bigger) than\b/g, ' morethan ');
  R(/\b(?:less|fewer|lower|smaller) than\b/g, ' lessthan ');
  R(/\bor (?:more|greater|higher|above|over)\b/g, ' ormore ');
  R(/\bor (?:less|fewer|lower|below|under)\b/g, ' orless ');
  // grouping
  R(/\bit(?: is|'s| was) not (?:the case|true) that\b/g, ' notgrp ');
  R(/\bon top of (?:both of )?(?:those|that|these|this|them)(?: two| conditions)?,?/g, ' ');
  R(/\b(?:in addition|additionally|as well as that|on top),?/g, ' ');
  R(new RegExp(`\\b(?:all|each) of (?:these|the following)(?: ${COUNT})?(?: things| conditions| points)?(?: (?:are true|hold|apply|are met|come together|all hold))?\\s*:`, 'g'), (m, n) => ` allgrp ${n ? 'n' + (NUMWORDS[n] || n) : ''} : `);
  R(new RegExp(`\\ball ${COUNT} of (?:these|the following)(?: things| conditions)?(?: (?:are true|hold|apply|are met))?\\s*:`, 'g'), (m, n) => ` allgrp n${NUMWORDS[n] || n} : `);
  R(new RegExp(`\\b(?:any|at least|either) one of (?:these|the following)(?: ${COUNT})?(?: things| conditions)?(?: (?:is true|holds|applies|is met|happens))?\\s*:`, 'g'), (m, n) => ` anygrp ${n ? 'n' + (NUMWORDS[n] || n) : ''} : `);
  R(new RegExp(`\\bone of (?:these|the following)(?: ${COUNT})?(?: things| conditions)?(?: (?:is true|holds|applies|is met|happens))?\\s*:`, 'g'), (m, n) => ` anygrp ${n ? 'n' + (NUMWORDS[n] || n) : ''} : `);
  R(/\bany of (?:these|the following)(?: things| conditions)?(?: (?:is true|holds|applies|is met))?\s*:/g, ' anygrp : ');
  R(new RegExp(`\\b(?:these |the following )?${COUNT} things(?: (?:are true|hold|apply|are met|happen)| come together| all hold| happen together| together| at once)?(?: (?:are true|hold|apply|are met))?\\s*:`, 'g'), (m, n) => ` allgrp n${NUMWORDS[n] || n} : `);
  R(/\bboth of (?:these|the following)\s*:/g, ' allgrp n2 : ');
  R(/\bboth of (?:those|these|them)\b/g, ' ');
  R(/\s+/g, ' ');
  return s.trim();
}

// --------------------------------------------------------------------------
// Stage 3: tokens + structure
// --------------------------------------------------------------------------
const SEP = new Set([',', ';', '.', 'and', 'or']);
const GROUP = new Set(['notgrp', 'both', 'either', 'allgrp', 'anygrp']);
const LISTOPS = new Set(['inop', 'notinop', 'containsop']);

function isValueToken(t) {
  if (!t) return false;
  if (/^qq\d+qq$/.test(t)) return true;
  if (/^-?\d+$/.test(t)) return true;
  if (t === 'true' || t === 'false' || t === 'null' || t === 'the' || t === 'number' || t === 'string') return true;
  return ENUM_WORDS.has(t);
}

function tokenize(s, lists) {
  const raw = s.replace(/([,;:.()])/g, ' $1 ').split(/\s+/).filter((t) => t && t !== '(' && t !== ')');
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const t = raw[i];
    out.push(t);
    if (LISTOPS.has(t)) {
      if (raw[i + 1] === 'emptylist') {
        lists.push([]);
        out.push('list#' + (lists.length - 1));
        i++;
        continue;
      }
      // collect list values: v (, v)* ((,)? (and|or) v)?
      const vals = [];
      let j = i + 1;
      while (raw[j] === ':') j++;
      while (j < raw.length) {
        let k = j;
        if (vals.length > 0) {
          while (k < raw.length && (raw[k] === ',' || raw[k] === 'and' || raw[k] === 'or')) k++;
          if (k === j) break;
        }
        // value may be "the number 5" / "the string qq1qq"
        let v = raw[k];
        let span = 1;
        if (v === 'the' && (raw[k + 1] === 'number' || raw[k + 1] === 'string')) {
          v = raw[k + 1] + ':' + raw[k + 2];
          span = 3;
          if (!/^number:-?\d+$|^string:(?:qq\d+qq|-?\d+)$/.test(v)) break;
        }
        if (!v || (!isValueToken(v) && !/^(number|string):/.test(v))) break;
        if (v === 'the' || v === 'number' || v === 'string') break;
        vals.push(v);
        j = k + span;
      }
      if (vals.length === 0) { out[out.length - 1] = 'is'; continue; } // "is one of the elderly customers"
      lists.push(vals);
      out.push('list#' + (lists.length - 1));
      i = j - 1;
    }
  }
  return out;
}

function parseStructure(tokens, clauseFn) {
  let i = 0;
  const sepRun = () => {
    let j = i; let conj = null;
    while (j < tokens.length && SEP.has(tokens[j])) {
      if (tokens[j] === 'and' || tokens[j] === 'or') conj = tokens[j];
      j++;
    }
    return { end: j, conj, len: j - i };
  };
  const atEnd = () => i >= tokens.length;

  function parseItem() {
    const t = tokens[i];
    if (t === 'notgrp') { i++; return { not: parseItem() }; }
    if (t === 'both') {
      i++;
      const a = parseItem();
      const r = sepRun();
      if (r.len === 0) return a;
      i = r.end;
      const b = parseItem();
      return { all: [a, b] };
    }
    if (t === 'either') {
      i++;
      const items = [parseItem()];
      for (;;) {
        const r = sepRun();
        if (r.len === 0 || r.end >= tokens.length) break;
        if (r.conj === 'or') { i = r.end; items.push(parseItem()); continue; }
        if (r.conj === null) {
          // "either A, B or C": accept the comma if an "or" follows the next item
          const save = i;
          i = r.end;
          parseItem();
          const r2 = sepRun();
          i = save;
          if (r2.conj === 'or') { i = r.end; items.push(parseItem()); continue; }
        }
        break;
      }
      return items.length === 1 ? items[0] : { any: items };
    }
    if (t === 'allgrp' || t === 'anygrp') {
      i++;
      let n;
      if (tokens[i] && /^n\d+$/.test(tokens[i])) { n = parseInt(tokens[i].slice(1), 10); i++; }
      while (tokens[i] === ':') i++;
      const items = [parseItem()];
      let lastConj = null;
      for (;;) {
        if (n !== undefined && items.length >= n) break;
        if (n === undefined && lastConj) break;
        const r = sepRun();
        if (r.len === 0 || r.end >= tokens.length) break;
        i = r.end;
        lastConj = r.conj;
        items.push(parseItem());
      }
      return t === 'allgrp' ? { all: items } : { any: items };
    }
    // a plain clause: run of tokens until a separator or group word
    const start = i;
    for (;;) {
      while (i < tokens.length && !SEP.has(tokens[i]) && !(GROUP.has(tokens[i]) && i > start)) i++;
      // "the latest memo, from before this one, contains ..." : a comma inside one
      // predicate. Join while the piece so far is not a complete predicate.
      if (tokens[i] === ',' && i + 1 < tokens.length && !SEP.has(tokens[i + 1]) && !GROUP.has(tokens[i + 1])
        && clauseFn.incomplete && clauseFn.incomplete(tokens.slice(start, i))) { i++; continue; }
      break;
    }
    if (i === start) { i++; return null; }
    return clauseFn(tokens.slice(start, i).filter((t) => t !== ','));
  }

  function parseSeq() {
    const items = [];
    const conjs = [];
    const first = parseItem();
    if (first) items.push(first);
    while (!atEnd()) {
      const r = sepRun();
      if (r.len === 0) { i++; continue; } // stray token
      i = r.end;
      if (atEnd()) break;
      conjs.push(r.conj);
      const it = parseItem();
      if (it) items.push(it);
    }
    if (items.length === 1) return items[0];
    const hasOr = conjs.includes('or');
    const hasAnd = conjs.includes('and');
    return hasOr && !hasAnd ? { any: items } : { all: items };
  }

  return parseSeq();
}

// --------------------------------------------------------------------------
// Stage 4: clause -> { fact, op, value }
// --------------------------------------------------------------------------
const ENUMS = {
  'event.rail': { npsb: 'NPSB', beftn: 'BEFTN', rtgs: 'RTGS', internal: 'INTERNAL' },
  'event.customer.segment': {
    student: 'STUDENT', students: 'STUDENT', salaried: 'SALARIED', business: 'BUSINESS', elderly: 'ELDERLY',
    expat_family: 'EXPAT_FAMILY', expat: 'EXPAT_FAMILY', general: 'GENERAL',
  },
  'event.entry_mode': { online: 'ONLINE', pos: 'POS' },
  'event.verdict': { fraud: 'FRAUD', legit: 'LEGIT' },
  'event.customer.age_band': { '18-25': '18-25', '26-35': '26-35', '36-45': '36-45', '46-59': '46-59', '60+': '60+' },
};
const TYPE_WORDS = [
  [/\bmfs cash-?outs?\b|\bcash-?outs?\b/, 'MFS_CASHOUT'],
  [/\bcard payments?\b/, 'CARD_TXN'],
  [/\bbill payments?\b/, 'BILL_PAY'],
  [/\bsalary credits?\b/, 'SALARY_CREDIT'],
  [/\bincoming remittances?\b|\bremittances?\b/, 'REMITTANCE_IN'],
  [/\bdevice changes?\b/, 'DEVICE_CHANGE'],
  [/\bsim swaps?\b/, 'SIM_SWAP'],
  [/\bpassword resets?\b/, 'PASSWORD_RESET'],
  [/\bbeneficiary adds?\b/, 'BENEFICIARY_ADD'],
  [/\banalyst verdicts?\b/, 'ANALYST_VERDICT'],
  [/\blog ?-?ins?\b/, 'LOGIN'],
  [/\btransfers?\b/, 'TRANSFER'],
];
const EVENT_TYPE_KEYWORDS = new Set(['ANALYST_VERDICT', 'BENEFICIARY_ADD', 'BILL_PAY', 'CARD_TXN', 'DEVICE_CHANGE', 'LOGIN',
  'MFS_CASHOUT', 'PASSWORD_RESET', 'REMITTANCE_IN', 'RULES_UPDATE', 'SALARY_CREDIT', 'SESSION_END', 'SESSION_START', 'SIM_SWAP', 'TRANSFER']);
const ENUM_WORDS = new Set([
  ...Object.values(ENUMS).flatMap((m) => Object.keys(m)),
  ...[...EVENT_TYPE_KEYWORDS].map((k) => k.toLowerCase()),
]);

const UNDEFINED_FACT = (why) => 'undefined:' + why;

function makeValueParser(strs) {
  return function parseValue(tok) {
    if (tok === undefined) return { ok: false };
    let m;
    if ((m = tok.match(/^string:qq(\d+)qq$/))) return { ok: true, v: strs[+m[1]], quoted: true };
    if ((m = tok.match(/^string:(-?\d+)$/))) return { ok: true, v: m[1], quoted: true };
    if ((m = tok.match(/^number:(-?\d+)$/))) return { ok: true, v: Number(m[1]), typed: true };
    if ((m = tok.match(/^qq(\d+)qq$/))) return { ok: true, v: strs[+m[1]], quoted: true };
    if (/^-?\d+$/.test(tok)) return { ok: true, v: Number(tok) };
    if (tok === 'true') return { ok: true, v: true };
    if (tok === 'false') return { ok: true, v: false };
    if (tok === 'null') return { ok: true, v: null };
    return { ok: true, v: tok, word: true };
  };
}

// Pull "<value>" that follows an operator token in the clause string.
const VAL_RE = '(the number -?\\d+|the string qq\\d+qq|the string -?\\d+|qq\\d+qq|-?\\d+|true|false|null|[a-z0-9+_-]+)';
function valTok(raw) {
  let m;
  if ((m = raw.match(/^the number (-?\d+)$/))) return 'number:' + m[1];
  if ((m = raw.match(/^the string (qq\d+qq|-?\d+)$/))) return 'string:' + m[1];
  return raw;
}

function extractOp(c, lists, parseValue) {
  let m;
  // list operators (tokenized as "<op> list#k")
  if ((m = c.match(/\b(inop|notinop|containsop) list#(\d+)/))) {
    const op = { inop: 'in', notinop: 'not_in', containsop: 'contains_any' }[m[1]];
    const vals = lists[+m[2]].map((t) => parseValue(t));
    return { op, value: vals.map((x) => x.v), words: vals.map((x) => !!x.word), rest: c.replace(m[0], ' ') };
  }
  if ((m = c.match(/\bismissingop\b/))) return { op: 'is_missing', value: null, rest: c.replace(m[0], ' ') };
  const simple = [
    ['neqop', 'neq'], ['eqop', 'eq'], ['atleast', 'gte'], ['atmost', 'lte'], ['morethan', 'gt'], ['lessthan', 'lt'],
  ];
  for (const [tok, op] of simple) {
    const re = new RegExp(`\\b${tok} ${VAL_RE}`);
    if ((m = c.match(re))) {
      const pv = parseValue(valTok(m[1]));
      return { op, value: pv.v, word: pv.word, rest: c.replace(m[0], ' ') };
    }
  }
  // "<n> [units] or more|or less"
  const UNIT = '(?:\\s+(?:taka|tk|bdt|minutes?|mins?|days?|hours?|times?|percent|%|ago|old|outgoing|payments?|failed|logins?|log-?ins?|transfers?|cash-?outs?|card|bill|different|distinct|separate|unique|agents?|accounts?|devices?|customers?|people|senders?))';
  const re2 = new RegExp(`(the number -?\\d+|the string -?\\d+|the string qq\\d+qq|-?\\d+)((?:${UNIT}){0,4})\\s+(ormore|orless)\\b`);
  if ((m = c.match(re2))) {
    const pv = parseValue(valTok(m[1]));
    return { op: m[3] === 'ormore' ? 'gte' : 'lte', value: pv.v, rest: c.replace(m[0], ' ' + m[2] + ' ') };
  }
  // "<n> percent of the average ... or more": boundary word far from its number
  if ((m = c.match(/\b(ormore|orless)\b/))) {
    const nums = c.match(/(?:^|\s)(-?\d+)(?=\s|$)/g) || [];
    if (nums.length === 1) {
      const pv = parseValue(nums[0].trim());
      return { op: m[1] === 'ormore' ? 'gte' : 'lte', value: pv.v, rest: c.replace(nums[0], ' ').replace(m[0], ' ') };
    }
  }
  // "is <value>" / "was <value>" / "are <value>"
  const re3 = /\b(?:is|was|are|be|has been|had been)\s+(the number -?\d+|the string qq\d+qq|the string -?\d+|qq\d+qq|-?\d+|true|false|null)(?=\s|$)/;
  if ((m = c.match(re3))) {
    const pv = parseValue(valTok(m[1]));
    return { op: 'eq', value: pv.v, rest: c.replace(m[0], ' ') };
  }
  // trailing bare value: "... qq0qq"
  if ((m = c.match(/(qq\d+qq)\s*$/))) {
    const pv = parseValue(m[1]);
    return { op: 'eq', value: pv.v, rest: c.replace(m[0], ' ') };
  }
  return null;
}

function has(c, re) { return re.test(c); }

function windowedFact(c, W, inc, flags) {
  const card = has(c, /\bcard\b/);
  const cash = has(c, /\bcash-?outs?\b|\bcash out\b/);
  const out = has(c, /\boutkinds\b|\boutgoing\b/);
  const trcash = has(c, /\btrcash\b/);
  const trlogin = has(c, /\btrlogin\b/);
  const transfer = has(c, /\btransfers?\b|\btransferred\b/);
  const login = has(c, /\blog ?-?ins?\b|\blogged in\b|\blogging in\b|\bsign(?:ed)? ?ins?\b/);
  const fail = has(c, /\bfail(?:ed|ure|ures|s)?\b|\bunsuccessful\b|\bwrong\b/);
  const bill = has(c, /\bbills?\b/);
  const deviceKey = has(c, /\b(?:same|this|that|the|one|a single|its) device\b|\bon (?:the|this|that) device\b|\bfrom (?:the|this|that) device\b|\bdevice used\b/);
  const max = has(c, /\b(?:largest|biggest|highest|maximum|max|largest single|single largest|top)\b/);
  const sum = has(c, /\b(?:sum|total|combined|altogether|adds? up|added up|summed|worth)\b/);
  const distinct = has(c, /\b(?:different|distinct|separate|unique)\b/);
  const newPayee = has(c, /\bnever (?:paid|sent)|\bnew payees?\b|\bnot paid before\b|\bfirst time\b|\bfirst-time\b|\bnever been paid\b|\bunknown payees?\b/);

  if (max) {
    if (card) return { 120: 'f.card_max_120m', 30: 'f.card_max_30m' }[W];
    if (cash) return { 45: 'f.cash_max_45m' }[W];
    if (transfer) return { 60: 'f.tr_max_60m' }[W];
  }
  if (distinct) {
    if (has(c, /\bagents?\b/)) return { 90: 'f.agents_90m' }[W];
    if (has(c, /\bcustomers?\b|\bpeople\b|\bpersons?\b|\busers?\b|\bclients?\b/) && has(c, /\bdevice\b/)) return { 60: 'f.dev_people_60m' }[W];
    if (has(c, /\bdevices\b|\bdifferent devices?\b/)) return { 60: 'f.devices_60m' }[W];
    if (has(c, /\baccounts?\b|\bsenders?\b|\bpayers?\b|\bsources?\b|\bsending\b/)) {
      if (W === 15) return 'f.senders_15m';
      if (W === 30) return 'f.cp_senders_30m';
      if (W === 60) return inc ? 'f.senders_to_cp_60m' : 'f.payers_60m';
      return undefined;
    }
  }
  if (sum) {
    if (trlogin) return { 60: 'f.cust_amt_60m' }[W];
    if (newPayee && (transfer || !out)) return { 90: 'f.out_new_sum_90m' }[W];
    if (out) {
      if (W === 30 && inc) return 'f.out_sum_30m_inc';
      return { 15: 'f.out_sum_15m', 30: 'f.out_sum_30m', 60: 'f.out_sum_60m', 90: 'f.out_sum_90m' }[W];
    }
  }
  if (login && fail) {
    if (deviceKey) return { 30: 'f.dev_fail_30m' }[W];
    if (W === 25) return 'f.failed_25m';
    return { 20: 'f.failed_logins_20m', 30: 'f.failed_logins_30m', 45: 'f.failed_logins_45m', 60: 'f.failed_logins_60m' }[W];
  }
  if (trcash || (flags.big && has(c, /\bdevice\b/))) return { 60: 'f.dev_big_60m' }[W];
  if (out) {
    if (W === 60) return 'f.out_cnt_60m';
    return { 10: 'f.out_count_10m', 15: 'f.out_count_15m', 20: 'f.out_count_20m', 25: 'f.out_count_25m', 30: 'f.out_count_30m' }[W];
  }
  if (card) {
    if (flags.small) return { 10: 'f.small_card_10m' }[W];
    return { 5: 'f.card_cnt_5m', 10: 'f.card_count_10m', 15: 'f.card_txn_15m', 30: 'f.card_30m' }[W];
  }
  if (cash) {
    if (W === 60) return 'f.cash_count_60m';
    if (W === 10) return 'f.cashouts_10m';
    return undefined;
  }
  if (bill) return { 20: 'f.bills_20m' }[W];
  return undefined;
}

function identifyFact(c, ctx) {
  const { W, inc, flags, valueIsString } = ctx;
  if (W !== undefined) return windowedFact(c, W, inc, flags) || UNDEFINED_FACT(`window ${W}: ${c.trim()}`);

  const sim = has(c, /\bsim\b/);
  const benef = has(c, /\bbeneficiar/);
  const reset = has(c, /\bpassword\b|\breset\b/);
  const login = has(c, /\blog ?-?ins?\b|\blogged in\b|\blogging in\b|\bsign(?:ed)? ?ins?\b/);
  const fail = has(c, /\bfail(?:ed|ure|ures|s)?\b|\bunsuccessful\b|\bwrong\b/);
  const devchg = has(c, /\bdevice changes?\b|\bchanged (?:their |the |his |her |its )?(?:device|phone)\b|\b(?:switched|moved)\b.*\bdevice\b|\bdevice (?:was|has been) changed\b/);
  const out = has(c, /\boutkinds\b|\boutgoing\b/);
  const since = has(c, /\bago\b|\bsince\b|\bhow long\b|\bminutes? (?:have|has|had) passed\b|\bminutes? (?:after|from)\b|\bpassed since\b|\belapsed\b/);
  const latest = has(c, /\b(?:last|latest|previous|most recent|earlier|prior|preceding)\b/);

  // day-based customer facts ("last active 180 days ago", "opened 30 days ago")
  if (!has(c, /\bminutes?\b/)) {
    if (has(c, /\blast active\b|\binactive\b|\blast activity\b|\blast (?:used|seen|did anything)\b|\bdormant\b|\bidle\b/)) return 'event.customer.last_active_days';
    if (has(c, /\bopened\b|\baccount age\b|\bdays old\b|\baccount (?:has been|was) open\b/)) return 'event.customer.account_age_days';
  }
  // mins-since features and the beneficiary built-in
  if (since || (has(c, /\bminutes?\b/) && latest)) {
    if (benef) return 'counterparty.mins_since_beneficiary_add';
    if (sim) return 'f.mins_since_sim_swap';
    if (devchg || (has(c, /\bdevice\b/) && !login)) return 'f.mins_since_device_change';
    if (reset) return 'f.mins_since_reset';
    if (login && fail) return 'f.mins_since_fail';
    if (login) return 'f.mins_since_login';
    if (out || has(c, /\bpayments?\b/)) return 'f.mins_since_out';
    if (has(c, /\bfirst paid|\bfirst (?:payment|sent|transfer)\b|\bdays\b/)) return 'counterparty.first_seen_days';
  }
  // last-value features
  if (has(c, /\bmemo\b|\bnote\b|\bmessage\b/)) {
    if (latest) return has(c, /\btrcash\b|\bcash-?outs?\b/) ? 'f.last_out_memo' : 'f.last_memo';
    return 'event.memo';
  }
  if (reset && has(c, /\bmethod\b|\bhow\b|\bway\b|\bvia\b|\bby\b/)) return latest ? 'f.last_reset_method' : 'event.method';
  if (has(c, /\bnew device\b/) && (devchg || latest)) return 'f.new_device';

  // built-ins
  if (has(c, /\bconfirmed\b|\bfraudster\b|\bknown fraud\b/)) return 'counterparty.confirmed_fraud';
  if (has(c, /\bfirst (?:paid|payment|sent|transfer|seen)\b|\bfirst paid\b/) && has(c, /\bdays?\b/)) return 'counterparty.first_seen_days';
  if (has(c, /\bnever (?:paid|sent|transferred)\b|\bnew payee\b|\bpayee (?:is|was) new\b|\bnot paid .*before\b|\bfirst time\b|\bfirst-time\b|\bnever been paid\b|\bpayee is new\b|\bis new\b/)) return 'counterparty.is_new';
  if (has(c, /\bbalance\b|\bcould still spend\b|\bcan still spend\b|\bavailable\b|\bleft to spend\b/)) return 'account.balance';
  if (has(c, /\bpercent\b|%|\bper ?cent\b|\bpercentage\b/)) return 'txn.amount_pct_of_monthly_avg';
  if (has(c, /\bhour\b|\bo'?clock\b/)) return 'txn.hour';
  if (has(c, /\bhome\b|\busual (?:city|district|place|location)\b/)) {
    if (valueIsString) return 'event.customer.home_geo';
    return 'txn.geo_is_home';
  }

  // event fields
  if (has(c, /\bage band\b|\baged?\b|\bage group\b|\byears? old\b/)) return 'event.customer.age_band';
  if (has(c, /\bsegment\b|\bstudents?\b|\bsalaried\b|\belderly\b|\bexpat\b|\bbusiness customers?\b/)) return 'event.customer.segment';
  if (has(c, /\b(?:account|it) (?:was|has been) (?:opened|open)\b|\baccount age\b|\bopened\b|\bdays old\b|\bold is the account\b|\baccount is \S* ?days\b/)) return 'event.customer.account_age_days';
  if (has(c, /\blast active\b|\binactive\b|\bdormant\b|\bidle\b|\blast activity\b|\bsince .*last (?:active|activity|used)\b|\blast (?:used|seen)\b/)) return 'event.customer.last_active_days';
  if (has(c, /\baverage monthly\b|\bmonthly average\b|\busual monthly\b|\bmonthly outgoing\b|\baverage outgoing\b/)) return 'event.customer.avg_monthly_out';
  if (has(c, /\bamount\b|\bsum\b|\bvalue of (?:the|this)\b|\bsize of\b/)) return 'event.amount';
  if (has(c, /\brail\b|\bnpsb\b|\bbeftn\b|\brtgs\b|\binternal\b/)) return 'event.rail';
  if (has(c, /\bmerchant\b|\bshop\b|\bstore\b/)) {
    if (has(c, /\bcategor|\bsells?\b|\bkind of (?:merchant|shop)\b|\btype of (?:merchant|shop)\b|\bbusiness type\b/)) return 'event.merchant.category';
    if (has(c, /\bcountry\b/)) return 'event.merchant.country';
    return 'event.merchant.id';
  }
  if (has(c, /\bremittance\b|\bsource country\b|\bfrom abroad\b|\bcame from\b|\bsent from\b/) && has(c, /\bcountry\b|\bfrom\b/)) return 'event.source_country';
  if (has(c, /\bcountry\b/)) return 'event.merchant.country';
  if (has(c, /\bbiller\b|\bbill\b|\bkind of bill\b/)) return 'event.biller_category';
  if (has(c, /\bsalary\b|\bemployer\b|\bwho paid\b|\bpayer of the salary\b/)) return 'event.source';
  if (has(c, /\bagent\b/)) return 'event.agent_id';
  if (has(c, /\bpayee\b|\bcounterparty\b|\brecipient\b|\breceiver\b|\bbeneficiary\b/)) {
    const pre = benef && !has(c, /\bpayee\b|\bcounterparty\b|\brecipient\b|\breceiver\b/) ? 'event.beneficiary.' : 'event.counterparty.';
    if (has(c, /\bbank\b/)) return pre + 'bank';
    if (has(c, /\bname\b|\bcalled\b|\bnamed\b/)) return pre + 'name';
    if (has(c, /\bfirst seen\b|\bfirst paid on\b|\bdate\b/)) return 'event.counterparty.first_seen';
    return pre + 'account_id';
  }
  if (has(c, /\bentry mode\b|\bonline\b|\bpoint of sale\b|\bpos\b|\bin person\b|\bin store\b|\bcard present\b/)) return 'event.entry_mode';
  if (has(c, /\bcard\b/)) return 'event.card_id';
  if (has(c, /\bold device\b|\bprevious device\b/)) return 'event.old_device_id';
  if (has(c, /\bnew device\b/)) return 'event.new_device_id';
  if (has(c, /\bdevice\b|\bphone\b/)) return 'event.device_id';
  if (has(c, /\bverdict\b/)) return 'event.verdict';
  if (has(c, /\bsucce(?:ss|eded|ssful)\b|\bworked\b/)) return 'event.success';
  if (has(c, /\bcustomer(?:'s)? (?:id|identifier)\b/)) return 'event.customer.id';
  if (has(c, /\baccount (?:id|number)\b|\bown account\b|\bsource account\b|\bfrom account\b|\baccount (?:the money|it|the payment|this) (?:comes|is paid|is sent|goes out) from\b|\b(?:paying|sending|debited) account\b/)) return 'event.account_id';
  if (has(c, /\bevent type\b|\btype of (?:the )?event\b|\bkind of event\b/)) return 'event.type';
  if (has(c, /\bgeo\b|\bcity\b|\bdistrict\b|\blocation\b|\bplace\b|\bwhere\b|\bmade (?:in|from)\b|\bfrom\b/)) return 'event.geo';
  return UNDEFINED_FACT(c.trim());
}

function normalizeEnum(fact, value, isWord) {
  const map = ENUMS[fact];
  const norm = (v) => {
    if (typeof v !== 'string') return v;
    if (fact === 'event.type') {
      const up = v.toUpperCase();
      if (EVENT_TYPE_KEYWORDS.has(up)) return up;
      for (const [re, kw] of TYPE_WORDS) if (re.test(v.toLowerCase())) return kw;
      return v;
    }
    if (!map) return v;
    const k = v.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(map, k)) return map[k];
    return isWord ? v.toUpperCase() : v;
  };
  return Array.isArray(value) ? value.map(norm) : norm(value);
}

// Implicit enum phrasings, e.g. "sent by RTGS", "elderly customers", "made online".
function implicitEnum(c) {
  let m;
  if ((m = c.match(/\b(npsb|beftn|rtgs)\b/))) return { fact: 'event.rail', value: m[1].toUpperCase() };
  if (/\binternal (?:transfer|rail)\b|\bover the internal\b|\bby internal\b|\bvia internal\b|\binternal\b/.test(c)) return { fact: 'event.rail', value: 'INTERNAL' };
  if (/\bexpat famil(?:y|ies)\b|\bexpat\b/.test(c)) return { fact: 'event.customer.segment', value: 'EXPAT_FAMILY' };
  for (const [w, v] of [['students?', 'STUDENT'], ['salaried', 'SALARIED'], ['business', 'BUSINESS'], ['elderly', 'ELDERLY'], ['general', 'GENERAL']]) {
    if (new RegExp(`\\b${w}\\b`).test(c) && /\bcustomers?\b|\bsegment\b|\bis an?\b|\bis\b/.test(c)) return { fact: 'event.customer.segment', value: v };
  }
  if ((m = c.match(/\b(18|26|36|46)\s*(?:-|to)\s*(25|35|45|59)\b/))) return { fact: 'event.customer.age_band', value: `${m[1]}-${m[2]}` };
  if (/\baged? 60(?:\+| ormore| and (?:over|above|older))|\b60\+|\bover 60\b/.test(c)) return { fact: 'event.customer.age_band', value: '60+' };
  if (/\bonline\b/.test(c)) return { fact: 'event.entry_mode', value: 'ONLINE' };
  if (/\bpoint of sale\b|\bpos\b|\bin person\b|\bin store\b|\bat a terminal\b/.test(c)) return { fact: 'event.entry_mode', value: 'POS' };
  return null;
}

const BOOL_FACTS = new Set(['counterparty.is_new', 'counterparty.confirmed_fraud', 'txn.geo_is_home', 'event.success']);
const OP_TOKEN_RE = /\b(?:atleast|atmost|morethan|lessthan|ormore|orless|eqop|neqop|ismissingop|truecond|falsecond)\b|list#\d+|\b(?:is|was|are)\s+(?:true|false|null|qq\d+qq|-?\d+)\b|qq\d+qq/;

function makeClauseParser(strs, lists) {
  const parseValue = makeValueParser(strs);
  const parseClause = function parseClause(tokens) {
    if (tokens.length === 1 && tokens[0] === 'truecond') return { all: [] };
    if (tokens.length === 1 && tokens[0] === 'falsecond') return { any: [] };
    let c = ' ' + tokens.join(' ') + ' ';
    // window "in the N minutes before this one"
    let W;
    c = c.replace(/\b(?:in|during|within|over|across|from)?\s*the (?:last |past |previous |preceding )?(\d+) minutes? (?:before|prior to|preceding|leading up to|up to)\s+(?:this|the current|it|now)\b(?:\s+(?:one|event|payment|transaction|transfer|cash-out|login|card payment|bill payment|request))?/, (m, n) => { W = Number(n); return ' '; });
    if (W === undefined) {
      c = c.replace(/\b(?:in|during|within|over) the (?:last|past|previous) (\d+) minutes?\b/, (m, n) => { W = Number(n); return ' '; });
    }
    let inc = false;
    if (/\bincthis\b/.test(c)) inc = true;
    c = c.replace(/\b(?:incthis|excthis)\b/g, ' ');
    // feature filters that carry their own number
    const flags = { small: false, big: false };
    if (W !== undefined && /\bcard\b/.test(c)) {
      const re = /\b(?:of |for |worth |each |that were |that are )?(?:atmost 100|100(?: taka)? orless|lessthan 101)(?: taka)?(?: each| or less each)?\b/;
      if (re.test(c)) {
        const trial = c.replace(re, ' ');
        if (/\b(?:atleast|atmost|morethan|lessthan|ormore|orless|eqop|neqop|inop|notinop)\b/.test(trial)) { c = trial; flags.small = true; }
      }
    }
    if (W !== undefined && /\bdevice\b/.test(c)) {
      const re = /\b(?:of |for |worth |each |that were |that are )?(?:atleast 10000|10000(?: taka)? ormore)(?: taka)?(?: each)?\b/;
      if (re.test(c)) {
        const trial = c.replace(re, ' ');
        if (/\b(?:atleast|atmost|morethan|lessthan|ormore|orless|eqop|neqop|inop|notinop)\b/.test(trial)) { c = trial; flags.big = true; }
      }
    }
    // age band phrases before numeric operators ("aged 60 or more")
    let m = c.match(/\b(?:aged?|age band(?: of| is)?|in the|between)\s*(18|26|36|46)\s*(?:-|to|and)\s*(25|35|45|59)\b/);
    if (m) return { fact: 'event.customer.age_band', op: 'eq', value: `${m[1]}-${m[2]}` };
    if (/\baged? 60(?:\+| ormore| and (?:over|above|older)| years or older)|\b60\+/.test(c) && !/\bminutes?\b/.test(c)) {
      return { fact: 'event.customer.age_band', op: 'eq', value: '60+' };
    }

    const opRes = extractOp(c, lists, parseValue);
    let op; let value; let rest = c; let isWord = false;
    if (opRes) {
      ({ op, value } = opRes);
      rest = opRes.rest;
      isWord = !!opRes.word || (Array.isArray(opRes.words) && opRes.words.some(Boolean));
    } else {
      const imp = implicitEnum(c);
      if (imp && W === undefined) return { fact: imp.fact, op: 'eq', value: imp.value };
      // event type: "it's a card payment"
      if (/\b(?:it(?:'s| is)|this is|the event is|the payment is)\s+an?\b/.test(c) && !/\bpayee\b/.test(c) && W === undefined) {
        for (const [re, kw] of TYPE_WORDS) if (re.test(c)) return { fact: 'event.type', op: 'eq', value: kw };
      }
      op = 'eq';
      value = !/\b(?:outside|away from|not from|not in|other than)\b.*\bhome\b/.test(c);
      if (W === undefined && /\b(?:has|have|had) (?:already )?(?:paid|sent money to|transferred to) (?:this|the|that) payee before\b|\b(?:known|existing|familiar) payee\b|\bpayee (?:is|was) not new\b/.test(c)) {
        return { fact: 'counterparty.is_new', op: 'eq', value: false };
      }
    }
    const valueIsString = typeof value === 'string' || (Array.isArray(value) && value.some((x) => typeof x === 'string'));
    let fact = identifyFact(rest, { W, inc, flags, valueIsString });
    // an enum value said in plain words with an otherwise unclear fact
    if (fact.startsWith('undefined:') && isWord) {
      const imp = implicitEnum(' ' + (Array.isArray(value) ? value.join(' ') : String(value)) + ' ' + rest);
      if (imp) fact = imp.fact;
    }
    if (isWord || fact === 'event.type') value = normalizeEnum(fact, value, isWord);
    return { fact, op, value };
  };
  // A piece without any operator whose fact is not a yes/no fact is only part
  // of a predicate (its comparison follows after a comma).
  parseClause.incomplete = (tokens) => {
    const c = ' ' + tokens.join(' ') + ' ';
    if (OP_TOKEN_RE.test(c)) return false;
    if (implicitEnum(c)) return false;
    if (/\b(?:it(?:'s| is)|this is|the event is)\s+an?\b/.test(c)) return false;
    const r = parseClause(tokens);
    if (!r || !r.fact) return false;
    return !BOOL_FACTS.has(r.fact);
  };
  return parseClause;
}

// --------------------------------------------------------------------------
// Public API
// --------------------------------------------------------------------------
function compileText(text) {
  let t = String(text).normalize('NFC')
    .replace(/[‘’ʼ′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—]/g, ' - ');
  const strs = [];
  t = t.replace(/"([^"]*)"/g, (m, s) => { strs.push(s); return ` qq${strs.length - 1}qq `; });
  const s = ' ' + t.toLowerCase().replace(/\s+/g, ' ') + ' ';
  const outcome = extractOutcome(s);
  const condText = stripOutcome(s);
  const rewritten = rewrite(condText);
  const lists = [];
  const tokens = tokenize(rewritten, lists);
  let when = tokens.length ? parseStructure(tokens, makeClauseParser(strs, lists)) : { all: [] };
  if (!when) when = { all: [] };
  return {
    when,
    then: { decision: outcome.decision, reason: outcome.reason, freeze: outcome.freeze },
    stop: outcome.stop,
  };
}

const cache = new Map();
function compileTextCached(text) {
  if (!cache.has(text)) {
    let r;
    try { r = { ok: true, rule: compileText(text) }; } catch (e) { r = { ok: false, error: String(e.message || e) }; }
    cache.set(text, r);
  }
  return cache.get(text);
}

function emptyRuleset() {
  return { version: null, default: { decision: 'APPROVE', reason: 'NONE' }, rules: [], factNames: [] };
}

// Compile a ruleset JSON. Rules whose text cannot be compiled never match.
function compileRuleset(rs) {
  const out = {
    version: rs && rs.version,
    default: (rs && rs.default) || { decision: 'APPROVE', reason: 'NONE' },
    rules: [],
    factNames: [],
  };
  const list = (rs && Array.isArray(rs.rules)) ? rs.rules : [];
  for (const r of list) {
    const c = compileTextCached(r.text || '');
    if (!c.ok) console.warn('rule compile failed', r.id, c.error);
    out.rules.push({ id: r.id, priority: r.priority, enabled: r.enabled !== false, compiled: c.ok ? c.rule : null });
  }
  out.rules.sort((a, b) => (a.priority - b.priority) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const facts = new Set();
  for (const r of out.rules) if (r.enabled && r.compiled) collectFacts(r.compiled.when, facts);
  out.factNames = [...facts];
  return out;
}

module.exports = { compileText, compileRuleset, emptyRuleset };
