/**
 * One-command cloud setup and deployment (run through ../setup-cloud.cmd).
 *
 * Safe to run again: it keeps what already exists and only deploys the current code.
 * Secrets are typed into Wrangler's own hidden prompt; this script never sees or stores them.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const WRANGLER = 'wrangler@4.176.2';
const DATABASE = 'whiteboard-metadata';
const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const TOML = path.join(SERVER_DIR, 'wrangler.toml');
const FRONTEND_CONFIG = path.join(SERVER_DIR, '..', 'js', 'cloud-config.js');
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' };

class SetupError extends Error {}

function step(text) {
    console.log(`\n=== ${text}`);
}

/**
 * Start npm or npx in the server folder. Windows can only start them through a shell, which gets one string
 * (separate arguments print a deprecation warning); every argument here is a fixed, space-free value.
 */
function run([program, ...args], options) {
    return process.platform === 'win32'
        ? spawnSync([program, ...args].join(' '), { cwd: SERVER_DIR, shell: true, ...options })
        : spawnSync(program, args, { cwd: SERVER_DIR, ...options });
}

/** Run Wrangler. By default it owns the terminal; `capture` returns its output instead. */
function wrangler(args, { capture = false, input, allowFailure = false } = {}) {
    const result = run(['npx', '--yes', WRANGLER, ...args], {
        env, encoding: 'utf8', input,
        stdio: [input === undefined ? 'inherit' : 'pipe', capture ? 'pipe' : 'inherit', capture ? 'pipe' : 'inherit']
    });
    if (result.error) throw new SetupError(`無法執行 npx：${result.error.message}`);
    if (result.status !== 0 && !allowFailure) {
        if (capture) console.error(result.stdout, result.stderr);
        throw new SetupError(`這個步驟失敗：wrangler ${args.join(' ')}`);
    }
    return { ok: result.status === 0, output: result.stdout || '' };
}

/** Wrangler may print notices around its JSON, so take the outermost JSON value. */
function parseJson(output) {
    const start = output.search(/[[{]/);
    const end = Math.max(output.lastIndexOf(']'), output.lastIndexOf('}'));
    try { return JSON.parse(output.slice(start, end + 1)); } catch { return null; }
}

async function ask(question, validate) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
        for (;;) {
            const answer = (await terminal.question(question)).trim();
            const problem = validate(answer);
            if (!problem) return answer;
            console.log(problem);
        }
    } finally {
        terminal.close();
    }
}

function readFrontendConfig() {
    const text = fs.readFileSync(FRONTEND_CONFIG, 'utf8');
    const value = name => text.match(new RegExp(`${name}:\\s*'([^']*)'`))?.[1] || '';
    return { apiBaseUrl: value('apiBaseUrl'), clerkPublishableKey: value('clerkPublishableKey') };
}

function writeFrontendConfig(values) {
    let text = fs.readFileSync(FRONTEND_CONFIG, 'utf8');
    for (const [name, value] of Object.entries(values)) {
        text = text.replace(new RegExp(`(${name}:\\s*)'[^']*'`), (_, prefix) => `${prefix}'${value}'`);
    }
    fs.writeFileSync(FRONTEND_CONFIG, text);
}

function editToml(edit) {
    const text = fs.readFileSync(TOML, 'utf8');
    const newline = text.includes('\r\n') ? '\r\n' : '\n';
    fs.writeFileSync(TOML, edit(text.replace(/\r\n/g, '\n')).replace(/\n/g, newline));
}

/** pk_test_… / pk_live_… followed by base64 of "<clerk domain>$". */
function publishableKeyProblem(key) {
    if (key.startsWith('sk_')) return '這是 Secret key，請不要貼在這裡。請貼 pk_ 開頭的 Publishable key。';
    const encoded = key.match(/^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/)?.[1];
    const domain = encoded ? Buffer.from(encoded, 'base64').toString('utf8') : '';
    return /^[a-zA-Z0-9.-]+\$$/.test(domain) ? '' : '格式不對，請貼 pk_test_ 或 pk_live_ 開頭的完整 Publishable key。';
}

async function signIn() {
    step('1/6 登入 Cloudflare');
    let account = parseJson(wrangler(['whoami', '--json'], { capture: true, allowFailure: true }).output);
    if (!account?.loggedIn) {
        console.log('會開啟瀏覽器，請登入並按 Allow。');
        wrangler(['login']);
        account = parseJson(wrangler(['whoami', '--json'], { capture: true, allowFailure: true }).output);
        if (!account?.loggedIn) throw new SetupError('尚未登入 Cloudflare。');
    }
    const accounts = account.accounts || [];
    const configured = fs.readFileSync(TOML, 'utf8').match(/^account_id = "([^"]+)"/m)?.[1];
    if (accounts.length > 1 && !configured) {
        accounts.forEach((item, index) => console.log(`  ${index + 1}. ${item.name}`));
        const choice = await ask('要使用哪個帳號？輸入編號：', value => (accounts[Number(value) - 1] ? '' : '請輸入清單中的編號。'));
        const id = accounts[Number(choice) - 1].id;
        editToml(text => text.replace(/^(name = .*)$/m, `$1\naccount_id = "${id}"`));
    }
    console.log('已登入。');
}

async function configureClerk() {
    step('2/6 登入服務 Clerk 的公開金鑰');
    const current = readFrontendConfig().clerkPublishableKey;
    if (current && !publishableKeyProblem(current)) {
        console.log('已設定，沿用現有金鑰。');
        return;
    }
    console.log('到 https://dashboard.clerk.com 建立一個 Application，再到 Configure > API keys 複製 Publishable key。');
    writeFrontendConfig({ clerkPublishableKey: await ask('Publishable key（pk_ 開頭）：', publishableKeyProblem) });
}

function prepareDatabase() {
    step('3/6 資料庫 D1');
    const find = () => {
        const list = parseJson(wrangler(['d1', 'list', '--json'], { capture: true }).output);
        return Array.isArray(list) ? list.find(item => item.name === DATABASE) : null;
    };
    let database = find();
    if (!database) {
        // Captured so Wrangler cannot offer to edit wrangler.toml itself.
        wrangler(['d1', 'create', DATABASE, '--location', 'apac'], { capture: true, input: '' });
        database = find();
    }
    const id = database?.uuid;
    if (!/^[0-9a-f-]{36}$/i.test(id || '')) throw new SetupError('找不到剛建立的資料庫。請重新執行一次。');
    editToml(text => {
        const block = `[[d1_databases]]\nbinding = "DB"\ndatabase_name = "${DATABASE}"\ndatabase_id = "${id}"\n`;
        const existing = /\[\[d1_databases\]\]\n(?:[^\n[][^\n]*\n?)*/;
        return existing.test(text) ? text.replace(existing, block) : `${text.trimEnd()}\n\n${block}`;
    });
    wrangler(['d1', 'migrations', 'apply', DATABASE, '--remote']);
}

function deploy() {
    step('4/6 部署 Worker');
    const outputFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'whiteboard-')), 'deploy.ndjson');
    env.WRANGLER_OUTPUT_FILE_PATH = outputFile;
    wrangler(['deploy']);
    delete env.WRANGLER_OUTPUT_FILE_PATH;
    const lines = fs.existsSync(outputFile) ? fs.readFileSync(outputFile, 'utf8').trim().split('\n') : [];
    const targets = lines.map(line => parseJson(line)).filter(entry => entry?.type === 'deploy').flatMap(entry => entry.targets || []);
    const url = targets.find(target => /^https:\/\/[^/\s]+\/?$/.test(target))?.replace(/\/$/, '');
    if (!url) throw new SetupError('部署完成，但讀不到 Worker 網址。請把上面顯示的 https://….workers.dev 填到 js/cloud-config.js 的 apiBaseUrl。');
    writeFrontendConfig({ apiBaseUrl: url });
    return url;
}

function configureSecrets() {
    step('5/6 伺服器密鑰');
    const existing = parseJson(wrangler(['secret', 'list'], { capture: true }).output);
    const names = new Set((Array.isArray(existing) ? existing : []).map(item => item.name));
    if (!names.has('TICKET_HASH_SECRET')) {
        wrangler(['secret', 'put', 'TICKET_HASH_SECRET'], { capture: true, input: randomBytes(48).toString('hex') });
        console.log('已產生 TICKET_HASH_SECRET。');
    }
    if (names.has('CLERK_SECRET_KEY')) {
        console.log('CLERK_SECRET_KEY 已設定。要更換時在 server 資料夾執行：npx wrangler secret put CLERK_SECRET_KEY');
        return;
    }
    console.log('接著貼上 Clerk 的 Secret key（同一頁，sk_ 開頭）。輸入時畫面不會顯示內容，貼上後按 Enter。');
    wrangler(['secret', 'put', 'CLERK_SECRET_KEY']);
}

async function verify(url) {
    step('6/6 檢查');
    const origin = fs.readFileSync(TOML, 'utf8').match(/ALLOWED_ORIGINS = "([^",]+)/)?.[1];
    let result = '';
    // A fresh deployment or secret can take a short while to reach every location.
    for (let attempt = 0; attempt < 10; attempt++) {
        try {
            const response = await fetch(`${url}/api/boards`, { headers: { Origin: origin } });
            const body = await response.json().catch(() => ({}));
            result = `${response.status} ${body.error || ''}`;
            // Signed out, so "Unauthorized" is the correct answer of a fully configured server.
            if (response.status === 401 && response.headers.get('access-control-allow-origin') === origin) return;
        } catch (error) {
            result = error.cause?.message || error.message;
        }
        await new Promise(resolve => setTimeout(resolve, 3000));
    }
    throw new SetupError(`伺服器沒有回傳預期結果（${result}）。等一分鐘後再執行一次；若仍相同，請把這行訊息傳給 Claude。`);
}

try {
    const [major, minor] = process.versions.node.split('.').map(Number);
    if (major < 22 || (major === 22 && minor < 19)) {
        throw new SetupError(`需要 Node.js 22.19 以上，目前是 ${process.versions.node}。請到 https://nodejs.org 更新。`);
    }
    if (!fs.existsSync(path.join(SERVER_DIR, 'node_modules', 'yjs'))) {
        step('安裝伺服器套件');
        const install = run(['npm', 'ci'], { stdio: 'inherit' });
        if (install.status !== 0) throw new SetupError('npm ci 失敗。');
    }
    await signIn();
    await configureClerk();
    prepareDatabase();
    const url = deploy();
    configureSecrets();
    await verify(url);
    console.log(`\n完成。雲端伺服器：${url}`);
    console.log('網址與公開金鑰已寫入 js/cloud-config.js。');
    console.log('先用 start-localhost.cmd 試用（必須是 http://localhost:8080），沒問題再執行 upload-to-github.cmd 讓網站生效。');
} catch (error) {
    console.error(`\n[未完成] ${error instanceof SetupError ? error.message : error.stack}`);
    process.exitCode = 1;
}
