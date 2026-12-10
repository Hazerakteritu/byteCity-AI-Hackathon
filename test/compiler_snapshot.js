'use strict';
// Regression snapshot: reviewed translations of many rule wordings.
const { compileText } = require('../src/compiler');
const cases = require('./compiler_cases.json');
let failed = 0;
for (const c of cases) {
  const got = compileText(c.text);
  if (JSON.stringify(got) !== JSON.stringify(c.expect)) {
    failed++;
    console.log(`FAIL ${c.text}\n  got:      ${JSON.stringify(got)}\n  expected: ${JSON.stringify(c.expect)}`);
  }
}
console.log(failed ? `${failed}/${cases.length} snapshot cases failed` : `all ${cases.length} snapshot cases passed`);
process.exit(failed ? 1 : 0);
