import test from 'node:test';
import assert from 'node:assert/strict';
import { excerpt, rankCommands, searchableText } from '../js/ui/CommandPalette.js';

const labels = (commands, query) => rankCommands(commands, query).map(command => command.label);

test('better matches come first and every word must match', () => {
    const commands = [
        { label: '匯出 PNG' }, { label: 'Dijkstra 筆記', content: '最短路\nO(E log V)', searchOnly: true },
        { label: 'Text tool' }, { label: 'Export text' }, { label: 'Notes', content: 'some text here', searchOnly: true }
    ];
    assert.deepEqual(labels(commands, 'text'), ['Text tool', 'Export text', 'Notes']);
    assert.deepEqual(labels(commands, 'ＰＮＧ'), ['匯出 PNG'], 'full-width letters');
    assert.deepEqual(labels(commands, '最短 log'), ['Dijkstra 筆記']);
    assert.deepEqual(labels(commands, 'text nothing'), []);
    assert.deepEqual(labels(commands, '  '), ['匯出 PNG', 'Text tool', 'Export text'], 'objects only appear when searched for');
});

test('the excerpt shows the matching line around the word', () => {
    assert.equal(excerpt('first\nsecond line', 'LINE'), 'second line');
    const long = excerpt(`${'a '.repeat(100)}needle${' b'.repeat(100)}`, 'needle');
    assert.ok(long.startsWith('…') && long.endsWith('…') && long.includes('needle') && long.length <= 62);
    assert.equal(excerpt('abc', 'x'), '');
});

test('texts, graph input, cells and items are searchable', () => {
    assert.match(searchableText({ type: 'graph', inputText: '3 2\nA B' }), /A B/);
    assert.match(searchableText({ type: 'matrix', data: [['x', 'S'], ['#', 'E']] }), /# E/);
    assert.match(searchableText({ type: 'stack', items: ['7', '9'] }), /7 9/);
    assert.equal(searchableText({ type: 'pen', points: [] }), '');
});
