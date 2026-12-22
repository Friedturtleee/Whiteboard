import test from 'node:test';
import assert from 'node:assert/strict';
import { backupFileName, createBackup, isBackupText, readBackup, textKey } from '../js/core/BackupFile.js';

const board = elements => JSON.stringify({ version: 1, elements, camera: { x: 0, y: 0, zoom: 1 } });

test('a backup reads back as the same boards', () => {
    const text = createBackup([{ title: '圖論 "一"', text: board([{ id: 'a' }]) }, { title: 'DP', text: board([]) }]);
    assert.ok(isBackupText(text));
    const boards = readBackup(text);
    assert.deepEqual(boards.map(item => item.title), ['圖論 "一"', 'DP']);
    assert.deepEqual(boards[0].data, JSON.parse(board([{ id: 'a' }])));
    assert.deepEqual(readBackup(createBackup([])), []);
});

test('the export of one board is accepted under its file name, anything else is refused', () => {
    assert.equal(isBackupText(board([])), false);
    assert.deepEqual(readBackup(board([]), 'notes').map(item => item.title), ['notes']);
    assert.throws(() => readBackup('{"a":1}'), /不是白板備份/);
    assert.throws(() => readBackup('nonsense'), /JSON/);
    assert.equal(readBackup('{"kind":"cp-whiteboard-backup","boards":[{"title":"x"},null,{"data":{"elements":[]}}]}').length, 1, 'damaged entries are skipped');
});

test('file names are valid on every system and unique', () => {
    assert.equal(backupFileName('圖/論: "A"?'), '圖 論 A.json');
    assert.equal(backupFileName('  . '), 'whiteboard.json');
    assert.equal(backupFileName('con'), '_con.json');
    assert.equal(backupFileName('v1.'), 'v1.json');
    assert.equal(backupFileName('DP', new Set(['dp.json', 'dp (2).json'])), 'DP (3).json');
    assert.notEqual(textKey('ab'), textKey('ba'));
});
