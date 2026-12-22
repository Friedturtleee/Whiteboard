/**
 * Keeps the list of the app's modules in index.html complete (between the two `module-list` comments).
 * The list lets index.html load every file in one go, each as `file.js?v=<publish time>` (see the comment there).
 *
 *   node tools/module-list.mjs      → update index.html after adding, removing or renaming a file in js/
 *
 * `npm test` fails while the list is out of date. A missing file still works; it is only loaded later and may
 * come from an old browser cache.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../', import.meta.url);
const INDEX = new URL('index.html', root);
const START = '/* module-list */', END = '/* module-list end */';
/** Loaded right after the start by js/import/index.js, so they belong to the first batch. */
const EAGER_DYNAMIC = ['js/import/index.js'];

function importsOf(file) {
    const source = readFileSync(new URL(file, root), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const resolve = specifier => posix.join(posix.dirname(file), specifier.split('?')[0]);
    const all = pattern => [...source.matchAll(pattern)].map(match => match[1]).filter(name => name.startsWith('.')).map(resolve);
    return {
        fixed: all(/^\s*(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/gm).concat(all(/^\s*import\s*['"]([^'"]+)['"]/gm)),
        dynamic: all(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)
    };
}

/** { eager, lazy }: modules needed at the start, and those loaded only when a feature is used. */
export function collectModules() {
    const eager = new Set(), lazy = new Set();
    const visit = (file, group) => {
        if (eager.has(file) || group.has(file)) return;
        group.add(file);
        if (group === eager) lazy.delete(file);
        const { fixed, dynamic } = importsOf(file);
        for (const next of fixed) visit(next, group);
        for (const next of dynamic) visit(next, EAGER_DYNAMIC.includes(file) ? group : lazy);
    };
    visit('js/app.js', eager);
    const names = group => [...group].map(file => file.slice('js/'.length)).sort();
    return { eager: names(eager), lazy: names(lazy).filter(name => !eager.has(`js/${name}`)) };
}

export function renderList({ eager, lazy }) {
    const lines = names => {
        const rows = [''];
        for (const name of names) {
            if (rows.at(-1).length + name.length > 110) rows.push('');
            rows[rows.length - 1] += `${name} `;
        }
        return rows.map(row => `            ${row.trim()}`).join('\n');
    };
    return `${START}\n        var MODULES = \`\n${lines(eager)}\`;\n        var LAZY = \`\n${lines(lazy)}\`;\n        ${END}`;
}

/** index.html with the current list. */
export function updateIndex(html) {
    const eol = html.includes('\r\n') ? '\r\n' : '\n';
    const start = html.indexOf(START), end = html.indexOf(END);
    if (start < 0 || end < start) throw new Error('index.html has no module-list comments');
    return html.slice(0, start) + renderList(collectModules()).replace(/\n/g, eol) + html.slice(end + END.length);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const before = readFileSync(INDEX, 'utf8'), after = updateIndex(before);
    if (after !== before) writeFileSync(INDEX, after);
    console.log(after === before ? 'index.html is up to date.' : `Updated the module list in ${fileURLToPath(INDEX)}`);
}
