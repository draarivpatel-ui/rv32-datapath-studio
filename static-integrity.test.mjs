import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.basename(here) === 'test' ? path.resolve(here, '..') : here;

test('motion controls have a reduced-motion override and print stays unclipped', () => {
  const css = readFileSync(path.join(root, 'style.css'), 'utf8');
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/, 'motion has a reduced-motion override');
  assert.match(css, /transition-duration:\s*0\.01ms !important/, 'transitions collapse under reduced motion');
  const printStart = css.indexOf('@media print');
  assert.notEqual(printStart, -1, 'print stylesheet remains present');
  assert.match(css.slice(printStart), /max-height:\s*none/, 'print keeps scrollable content unclipped');
});
