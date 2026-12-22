import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../dev-server.mjs', import.meta.url));

function start(port, t) {
    const child = spawn(process.execPath, [SCRIPT, String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
    t.after(() => child.kill());
    let output = '';
    const exited = new Promise(resolve => child.on('exit', () => resolve(output)));
    const ready = new Promise(resolve => child.stdout.on('data', chunk => {
        output += chunk;
        if (output.includes('Ctrl+C') || output.includes('已經在執行')) resolve(output);
    }));
    return { ready, exited };
}

/** A free port whose neighbour is (almost certainly) free too. */
function freePort() {
    return new Promise(resolve => {
        const probe = http.createServer().listen(0, '127.0.0.1', () => {
            const { port } = probe.address();
            probe.close(() => resolve(port));
        });
    });
}

test('starting the dev server twice points at the running one instead of moving to another port', async t => {
    const port = await freePort();
    assert.match(await start(port, t).ready, new RegExp(`已啟動：http://localhost:${port}/`));
    const second = await start(port, t).exited;
    assert.match(second, new RegExp(`已經在執行：http://localhost:${port}/`));
    assert.doesNotMatch(second, /已啟動/);
});

test('a port taken by another program moves the dev server on, naming only the right address', async t => {
    const other = http.createServer((_, response) => response.end('something else'));
    await new Promise(resolve => other.listen(0, '127.0.0.1', resolve));
    t.after(() => other.close());
    const { port } = other.address();
    const output = await start(port, t).ready;
    assert.equal(output.match(/已啟動/g).length, 1);
    assert.doesNotMatch(output, new RegExp(`已啟動：http://localhost:${port}/`));
    assert.match(output, new RegExp(`${port} 被其他程式占用`));
});
