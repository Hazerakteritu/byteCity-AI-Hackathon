'use strict';
// Checks the English -> rule compiler against known translations.
// The first cases come straight from Rule Language §1.7 (Night 0, P-03);
// the rest exercise the other conventions of §1.7.
const { compileText } = require('../src/compiler');

const CASES = [
  {
    name: 'R-ATO-02 (R-1 wording)',
    text: "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.",
    expect: {
      when: { all: [
        { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
        { fact: 'counterparty.is_new', op: 'eq', value: true },
        { any: [{ fact: 'event.amount', op: 'gte', value: 50000 }, { fact: 'f.out_count_10m', op: 'gte', value: 1 }] }] },
      then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true },
      stop: true,
    },
  },
  {
    name: 'R-ATO-02 (R-2 wording)',
    text: "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.",
    expect: {
      when: { all: [
        { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
        { fact: 'counterparty.is_new', op: 'eq', value: true },
        { any: [{ fact: 'event.amount', op: 'gte', value: 50000 }, { fact: 'f.out_count_10m', op: 'gte', value: 1 }] }] },
      then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true },
      stop: true,
    },
  },
  {
    name: 'R-ATO-03',
    text: 'If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.',
    expect: {
      when: { all: [
        { fact: 'f.failed_logins_45m', op: 'gte', value: 2 },
        { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 }] },
      then: { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false },
      stop: false,
    },
  },
  {
    name: 'memo contains + new payee',
    text: 'Hold it for the analysts as a social engineering scam when both the memo contains any of these, ignoring case: "invest", "bonus", "lottery" and the payee is one this customer has never paid before, and keep checking the rest.',
    expect: {
      when: { all: [
        { fact: 'event.memo', op: 'contains_any', value: ['invest', 'bonus', 'lottery'] },
        { fact: 'counterparty.is_new', op: 'eq', value: true }] },
      then: { decision: 'HOLD', reason: 'SOCIAL_ENGINEERING_SCAM', freeze: false },
      stop: false,
    },
  },
  {
    name: 'card testing small cards',
    text: 'If the same card made 3 or more card payments of 100 Taka or less in the 10 minutes before this one, decline it as card testing, freeze the account, and don\'t check any further rules.',
    expect: {
      when: { fact: 'f.small_card_10m', op: 'gte', value: 3 },
      then: { decision: 'DECLINE', reason: 'CARD_TESTING', freeze: true },
      stop: true,
    },
  },
  {
    name: 'not + any group + elderly',
    text: 'Hold it for the analysts as a social engineering scam, and keep checking the rest, when all of these are true: the customer is elderly, the amount is more than 20000 Taka, and it is not the case that the payee is one of these: "A-1", "A-2".',
    expect: {
      when: { all: [
        { fact: 'event.customer.segment', op: 'eq', value: 'ELDERLY' },
        { fact: 'event.amount', op: 'gt', value: 20000 },
        { not: { fact: 'event.counterparty.account_id', op: 'in', value: ['A-1', 'A-2'] } }] },
      then: { decision: 'HOLD', reason: 'SOCIAL_ENGINEERING_SCAM', freeze: false },
      stop: false,
    },
  },
  {
    name: 'dormant + distinct agents',
    text: 'Decline it as a dormant reactivation when the customer was last active 180 days ago or more and the number of different MFS agents used for cash-outs from this account in the 90 minutes before this one, counting this one, is 2 or more; don\'t check any further rules.',
    expect: {
      when: { all: [
        { fact: 'event.customer.last_active_days', op: 'gte', value: 180 },
        { fact: 'f.agents_90m', op: 'gte', value: 2 }] },
      then: { decision: 'DECLINE', reason: 'DORMANT_REACTIVATION', freeze: false },
      stop: true,
    },
  },
  {
    name: 'mule senders',
    text: 'If the number of different accounts that sent transfers to this payee in the 15 minutes before this one, including this one, is at least 3, hold it for the analysts as mule activity and keep checking the rest.',
    expect: {
      when: { fact: 'f.senders_15m', op: 'gte', value: 3 },
      then: { decision: 'HOLD', reason: 'MULE_ACTIVITY', freeze: false },
      stop: false,
    },
  },
  {
    name: 'typed value + missing',
    text: 'Approve it with no fraud reason and don\'t check any further rules if either whether the payee is new equals the number 1 or the memo is missing or null.',
    expect: {
      when: { any: [
        { fact: 'counterparty.is_new', op: 'eq', value: 1 },
        { fact: 'event.memo', op: 'is_missing', value: null }] },
      then: { decision: 'APPROVE', reason: 'NONE', freeze: false },
      stop: true,
    },
  },
  {
    name: 'rail + undefined feature',
    text: 'If the transfer is sent by RTGS and the customer\'s risk score is 80 or more, decline it as an account takeover and keep checking the rest.',
    expectWhenFacts: ['event.rail', 'undefined:'],
  },
];

function leafFacts(c, out = []) {
  if (c.all) c.all.forEach((x) => leafFacts(x, out));
  else if (c.any) c.any.forEach((x) => leafFacts(x, out));
  else if (c.not) leafFacts(c.not, out);
  else out.push(c.fact);
  return out;
}

let failed = 0;
for (const t of CASES) {
  let got;
  try { got = compileText(t.text); } catch (e) { got = { error: e.message }; }
  let ok;
  if (t.expect) ok = JSON.stringify(got) === JSON.stringify(t.expect);
  else ok = got.when && leafFacts(got.when).every((f, i) => f.startsWith(t.expectWhenFacts[i]));
  if (!ok) {
    failed++;
    console.log(`FAIL ${t.name}\n  got:      ${JSON.stringify(got)}\n  expected: ${JSON.stringify(t.expect || t.expectWhenFacts)}`);
  } else console.log(`ok   ${t.name}`);
}
console.log(failed ? `${failed} failed` : 'all compiler cases passed');
process.exit(failed ? 1 : 0);
