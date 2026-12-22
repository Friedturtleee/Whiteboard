/**
 * Service worker: the board opens without a network, and browsers offer to install it as an app.
 *
 * The page always comes from the network when there is one, so a new version shows up at the next load as usual;
 * the copy in the cache is only used when the network fails. The page asks for its files as `name?v=<publish time>`
 * (see index.html), which never change under the same address and are served from the cache. Versioned libraries and fonts from
 * CDNs never change under the same address and are served from the cache. Nothing else (cloud API, sign-in)
 * passes through here.
 */
const CACHE = 'cp-whiteboard-2';
const LIBRARY_HOSTS = ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        for (const name of await caches.keys()) if (name.startsWith('cp-whiteboard-') && name !== CACHE) await caches.delete(name);
        await self.clients.claim();
    })());
});

const isUsable = response => response.ok || response.type === 'opaque';

async function store(request, response) {
    try { await (await caches.open(CACHE)).put(request, response); } catch { /* storage full: online use goes on as before */ }
}

async function networkFirst(event) {
    const { request } = event;
    // The page itself is one file, whatever share link or hash it was opened with.
    const key = request.mode === 'navigate' ? new URL('./', self.registration.scope).href : request;
    try {
        // Ask the server every time (usually answered "not modified"): all files belong to the same version.
        const response = await fetch(request, { cache: 'no-cache' });
        if (isUsable(response) && !response.redirected) event.waitUntil(store(key, response.clone()));
        return response;
    } catch (error) {
        const cached = await caches.match(key);
        if (cached) return cached;
        throw error;
    }
}

/** One of the app's files under its versioned address: stored once, replacing the copy of the version before. */
async function versionedFile(event) {
    const { request } = event;
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;
    try {
        const response = await fetch(request);
        if (response.ok) event.waitUntil((async copy => {
            await cache.delete(request, { ignoreSearch: true });
            await store(request, copy);
        })(response.clone()));
        return response;
    } catch (error) {
        const older = await cache.match(request, { ignoreSearch: true });
        if (older) return older;
        throw error;
    }
}

async function cacheFirst(event) {
    const cached = await caches.match(event.request);
    if (cached) return cached;
    const response = await fetch(event.request);
    if (isUsable(response)) event.waitUntil(store(event.request, response.clone()));
    return response;
}

self.addEventListener('fetch', event => {
    const { request } = event;
    if (request.method !== 'GET' || request.headers.has('range')) return;
    const url = new URL(request.url);
    if (url.origin === self.location.origin) {
        // Only the app: not 404 pages or other documents that may live on the same site.
        if (request.mode === 'navigate' && url.pathname !== new URL(self.registration.scope).pathname && !url.pathname.endsWith('/index.html')) return;
        event.respondWith(url.searchParams.has('v') ? versionedFile(event) : networkFirst(event));
    } else if (LIBRARY_HOSTS.includes(url.hostname)) event.respondWith(cacheFirst(event));
});
