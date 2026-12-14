# Phase 3 white-box tests
Independent local rerun on 14 December 2026 with Node.js v24.24.0. The function and five cases were reconstructed from pages 3 and 4 of the Sikkah testing report. Coverage applies only to the encoder. This run does not test the deployed printing screens.

To reproduce, save the two listings at the paths below and run the command from their common project root.

## src/lib/escapeTicketText.ts

```ts
const entities: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
export function escapeTicketText(value: string): string {
  return value.replace(/[&<>"']/g, (character) => entities[character]);
}
```

## tests/phase3/ticket.test.mjs

```js
import { test } from 'node:test';
import { strictEqual } from 'node:assert';
import { escapeTicketText } from '../../src/lib/escapeTicketText.ts';

const cases = [
  ['WB01', 'Sara Ali', 'Sara Ali'],
  ['WB02', 'R&D', 'R&amp;D'],
  ['WB03', `<&>"'`, '&lt;&amp;&gt;&quot;&#39;'],
  ['WB04', '', ''],
  ['WB05', "سكة &amp; O'Neil", "سكة &amp;amp; O&#39;Neil"],
];

for (const [id, input, expected] of cases) {
  test(id, () => strictEqual(escapeTicketText(input), expected));
}
```

## Command

```sh
node --test --test-reporter=tap --experimental-test-coverage --test-coverage-include=src/lib/escapeTicketText.ts tests/phase3/ticket.test.mjs
```

## Recorded output

```text
TAP version 13
# Subtest: WB01
ok 1 - WB01
  ---
  duration_ms: 1.370107
  type: 'test'
  ...
# Subtest: WB02
ok 2 - WB02
  ---
  duration_ms: 0.125865
  type: 'test'
  ...
# Subtest: WB03
ok 3 - WB03
  ---
  duration_ms: 0.068197
  type: 'test'
  ...
# Subtest: WB04
ok 4 - WB04
  ---
  duration_ms: 0.109685
  type: 'test'
  ...
# Subtest: WB05
ok 5 - WB05
  ---
  duration_ms: 0.093424
  type: 'test'
  ...
1..5
# tests 5
# suites 0
# pass 5
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 282.570741
# start of coverage report
# ----------------------------------------------------------------------
# file                  | line % | branch % | funcs % | uncovered lines
# ----------------------------------------------------------------------
# src                   |        |          |         | 
#  lib                  |        |          |         | 
#   escapeTicketText.ts | 100.00 |   100.00 |  100.00 | 
# ----------------------------------------------------------------------
# all files             | 100.00 |   100.00 |  100.00 | 
# ----------------------------------------------------------------------
# end of coverage report
```
