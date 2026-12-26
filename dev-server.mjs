/**
 * dev-server.mjs — 本地開發伺服器（只用 Node 內建模組，不需安裝套件）。
 *
 *   node dev-server.mjs            → http://localhost:8080
 *   node dev-server.mjs 3000       → 指定 port（被其他程式占用時會自動往後找）
 *   node dev-server.mjs --open     → 啟動後用預設瀏覽器打開
 *
 * 已經在執行時再啟動一次，只會打開原本的網址：不同 port 的白板存檔是分開的，換 port 會像白板不見了。
 * 只綁定 127.0.0.1，外部裝置連不到；回應一律 no-store，改完檔案重新整理就會生效。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

const ROOT = fs.realpathSync.native(path.dirname(fileURLToPath(import.meta.url)));
const HOST = '127.0.0.1';
const args = process.argv.slice(2);
const OPEN = args.includes('--open');
const START_PORT = Number(args.find(arg => /^\d+$/.test(arg)) || process.env.PORT) || 8080;
const ID = createHash('sha256').update(ROOT).digest('hex').slice(0, 16);           // 認出同一個資料夾的伺服器
const BLOCKED = /(^|[\\/])(\.git|node_modules|server)([\\/]|$)/i;  // 不對外提供的資料夾
const OWN_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;       // 其他網站可以把自己的網域指到這台電腦來讀檔案

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.md': 'text/markdown; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.woff2': 'font/woff2',
};

function send(res, status, body, type = 'text/plain; charset=utf-8') {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
}

const server = http.createServer((req, res) => {
    res.setHeader('X-Whiteboard-Server', ID);
    if (!OWN_HOST.test(req.headers.host ?? '')) return send(res, 403, 'Forbidden');
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed');
    let pathname;
    try {
        pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
        return send(res, 400, 'Bad Request');
    }
    if (pathname.includes('\0')) return send(res, 400, 'Bad Request');       // fs 會直接拋錯
    if (pathname.endsWith('/')) pathname += 'index.html';
    const file = path.resolve(ROOT, '.' + pathname);
    // Windows 的同一個檔案有好幾種寫法（大小寫、GIT~1），所以檢查實際的路徑。
    fs.realpath.native(file, (missing, real = file) => {
        const relative = path.relative(ROOT, real);
        if (relative.startsWith('..') || path.isAbsolute(relative) || BLOCKED.test(relative)) {
            return send(res, 403, 'Forbidden');
        }
        if (missing) return sendNotFound(res);
        sendFile(req, res, real);
    });
});

function sendNotFound(res) {
    fs.readFile(path.join(ROOT, '404.html'), (error, body) => error
        ? send(res, 404, 'Not Found')
        : send(res, 404, body, MIME['.html']));
}

function sendFile(req, res, file) {
    fs.stat(file, (error, stat) => {
        if (error || !stat.isFile()) return sendNotFound(res);
        res.writeHead(200, {
            'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
            'Content-Length': stat.size,
            'Cache-Control': 'no-store',
        });
        if (req.method === 'HEAD') return res.end();
        // 檔案可能剛好被刪除或鎖住；沒有人接的 error 事件會讓伺服器停掉。
        fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    });
}

function openBrowser(url) {
    const [command, commandArgs] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
        : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    try {
        spawn(command, commandArgs, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
    } catch { /* 開不了瀏覽器就手動貼網址 */ }
}

/** 這個 port 上是不是同一個資料夾的伺服器。 */
function isRunningOn(port) {
    return new Promise(resolve => {
        const request = http.request({ host: HOST, port, method: 'HEAD', timeout: 1500 }, response => {
            response.resume();
            resolve(response.headers['x-whiteboard-server'] === ID);
        });
        request.on('timeout', () => request.destroy()).on('error', () => resolve(false)).end();
    });
}

function listen(port, triesLeft = 20) {
    const url = `http://localhost:${port}/`;
    const onError = async error => {
        server.off('listening', onListening);
        if (error.code === 'EADDRINUSE' && await isRunningOn(port)) {
            console.log(`CP Whiteboard 已經在執行：${url}`);
            if (OPEN) openBrowser(url);
        } else if (['EADDRINUSE', 'EACCES'].includes(error.code) && triesLeft > 0) {    // EACCES：Windows 保留或被獨占的 port
            listen(port + 1, triesLeft - 1);
        } else {
            console.error('無法啟動伺服器：', error.message);
            process.exit(1);
        }
    };
    const onListening = () => {
        server.off('error', onError);
        console.log(`CP Whiteboard 已啟動：${url}`);
        if (port !== START_PORT) console.log(`（${START_PORT} 被其他程式占用。不同 port 看到的白板是分開的。）`);
        console.log('關閉這個視窗或按 Ctrl+C 即可停止。');
        if (OPEN) openBrowser(url);
    };
    server.once('error', onError).once('listening', onListening).listen(port, HOST);
}

listen(START_PORT);
