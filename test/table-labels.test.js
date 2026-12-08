'use strict';
// Every cell a table row prints carries its column's header as a data-label, so
// the same row can stack into a card on a narrow screen. Nothing on the page
// changes because of it: the label is only read by the narrow rules.

const test = require('node:test');
const assert = require('node:assert');

const { table, topTable } = require('../src/views/layout');

test('كل خانة بتاخد عنوان عمودها', () => {
  const row = '<tr><td>A</td><td class="mono">B</td><td><form></form></td></tr>';
  const html = table(['Patient', 'Phone', ''], [row], 'empty');
  assert.ok(html.includes('<td data-label="Patient">A</td>'), 'first cell has no label');
  assert.ok(html.includes('<td class="mono" data-label="Phone">B</td>'), 'a cell with attributes lost its label');
  assert.ok(html.includes('<td><form></form></td>'), 'the empty header column was labelled anyway');
});

test('خانة ليها ليبل من الشاشة بتفضل زي ما هي', () => {
  const row = '<tr><td data-label="Own">A</td><td>B</td></tr>';
  const html = table(['Patient', 'Phone'], [row], 'empty');
  assert.ok(html.includes('<td data-label="Own">A</td>'), 'the screen\'s own label was overwritten');
  assert.ok(html.includes('<td data-label="Phone">B</td>'), 'the next cell did not get its header');
});

test('topTable بيعمل نفس الحاجة', () => {
  const row = '<tr><td>A</td><td>B</td></tr>';
  const html = topTable(['Patient', 'State'], [row], 'empty', { limit: 4 });
  assert.ok(html.includes('data-label="Patient"'), 'topTable did not stamp its cells');
  assert.ok(html.includes('data-label="State"'), 'topTable did not stamp the second column');
});

test('الليبل بيتعمله escape لو فيه علامة', () => {
  const html = table(['A & B'], ['<tr><td>x</td></tr>'], 'empty');
  assert.ok(html.includes('data-label="A &amp; B"'), 'the label was not escaped');
});
