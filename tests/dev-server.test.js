import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A server knows its own folder's servers. In a folder of its own it cannot take one that another test file
// runs at the same time, often on the very next port, for a second start of itself.
const folder = mkdtempSync(join(tmpdir(), 'whiteboard-server-'));
after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
const SCRIPT = join(folder, 'dev-server.mjs');
copyFileSync(new URL('../dev-server.mjs', import.meta.url), SCRIPT);

function start(port, t) {
    const child = spawn(process.execPath, [SCRIPT, String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => child.kill());
    let output = '';
    child.stderr.on('data', chunk => { output += chunk; });
    const exited = new Promise(resolve => child.on('close', () => resolve(output)));
    const ready = new Promise(resolve => child.stdout.on('data', chunk => {
        output += chunk;
        if (output.includes('Ctrl+C') || output.includes('已經在執行')) resolve(output);
    }));
    exited.then(output => { if (!/已啟動|已經在執行/.test(output)) t.diagnostic(`the server ended: ${output}`); });
    return { ready: Promise.race([ready, exited]), exited };
}

/** A port that is free, at least for now. */
function freePort() {
    return new Promise(resolve => {
        const probe = http.createServer().listen(0, '127.0.0.1', () => {
            const { port } = probe.address();
            probe.close(() => resolve(port));
        });
    });
}

test('starting the dev server twice points at the running one instead of moving to another port', { timeout: 30000 }, async t => {
    const [, port] = /已啟動：http:\/\/localhost:(\d+)\//.exec(await start(await freePort(), t).ready);
    const second = await start(port, t).exited;
    assert.match(second, new RegExp(`已經在執行：http://localhost:${port}/`));
    assert.doesNotMatch(second, /已啟動/);
});

test('a port taken by another program moves the dev server on, naming only the right address', { timeout: 30000 }, async t => {
    const other = http.createServer((_, response) => response.end('something else'));
    await new Promise(resolve => other.listen(0, '127.0.0.1', resolve));
    t.after(() => other.close());
    const { port } = other.address();
    const output = await start(port, t).ready;
    assert.equal(output.match(/已啟動/g).length, 1);
    assert.doesNotMatch(output, new RegExp(`已啟動：http://localhost:${port}/`));
    assert.match(output, new RegExp(`${port} 被其他程式占用`));
});
