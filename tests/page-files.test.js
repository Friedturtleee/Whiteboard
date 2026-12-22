import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { updateIndex } from '../tools/module-list.mjs';

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const html = read('index.html').replace(/\r\n/g, '\n');
const scripts = dir => readdirSync(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? (entry.name === 'vendor' ? [] : scripts(`${dir}/${entry.name}`)) : [`${dir}/${entry.name}`]);

test('index.html lists every module (run `node tools/module-list.mjs` after adding or removing a file)', () => {
    assert.equal(updateIndex(html), html);
});

test('index.html loads every stylesheet', () => {
    const listed = html.match(/STYLES = '([^']+)'/)[1].split(' ').map(name => `${name}.css`).sort();
    assert.deepEqual(listed, readdirSync(new URL('../css/', import.meta.url)).filter(name => name.endsWith('.css')).sort());
});

test('a module is imported under one address only, or it would run twice', () => {
    for (const file of scripts('js')) assert.doesNotMatch(read(file), /(?:from|import\()\s*['"]\.[^'"]*\?/, file);
});

test('every icon in use is part of the downloaded icon font', () => {
    const names = html.match(/icon_names=([^&"]+)/)[1].split(',');
    assert.deepEqual(names, [...names].sort(), 'Google wants them in alphabetical order');
    const used = new Set([...html.matchAll(/material-symbols-outlined[^>]*>([a-z0-9_]+)</g)].map(match => match[1]));
    for (const file of scripts('js')) {
        const source = read(file);
        for (const pattern of [/\bicon:\s*'([a-z0-9_]+)'/g, /\b(?:icon|item|command)\('([a-z0-9_]+)'/g, /'((?:expand|chevron|visibility|lock|format|play|first)_[a-z_]+)'/g])
            for (const match of source.matchAll(pattern)) used.add(match[1]);
    }
    const [toolbar] = read('js/app/MarkdownEditor.js').match(/const TOOLS = \[[\s\S]*?\n\];/);
    for (const match of toolbar.matchAll(/^\s*\['([a-z0-9_]+)'/gm)) used.add(match[1]);
    assert.deepEqual([...used].filter(name => !names.includes(name)), []);
});
