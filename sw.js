/**
 * Service worker: the board opens without a network, and browsers offer to install it as an app.
 *
 * The page always comes from the network when there is one, so a new version shows up at the next load as usual;
 * the copy in the cache is only used when the network fails. The page asks for its files as `name?v=<publish time>`
 * (see index.html), which never change under the same address and are served from the cache; so are the versioned
 * libraries and fonts from CDNs. Nothing else (such as the cloud API) passes through here.
 *
 * The offline copy moves on to a new version in one step (keepVersion), once the app has started with it. A visit
 * that is cut off after an update leaves the page and the files of the version before as they were.
 */
const CACHE = 'cp-whiteboard-2';
const LIBRARY_HOSTS = ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
/** The page is one file, whatever share link or hash it is opened with. */
const PAGE = new URL('./', self.registration.scope).href;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        for (const name of await caches.keys()) if (name.startsWith('cp-whiteboard-') && name !== CACHE) await caches.delete(name);
        await self.clients.claim();
    })());
});

async function store(request, response) {
    try { await (await caches.open(CACHE)).put(request, response); } catch { /* storage full: online use goes on as before */ }
}

async function networkFirst(event) {
    const { request } = event, isPage = request.mode === 'navigate';
    try {
        // Ask the server every time (usually answered "not modified"): all files belong to the same version.
        const response = await fetch(request, { cache: 'no-cache' });
        if (!isPage && response.ok && !response.redirected) event.waitUntil(store(request, response.clone()));
        return response;
    } catch (error) {
        const cached = await caches.match(isPage ? PAGE : request);
        if (cached) return cached;
        throw error;
    }
}

/** For what never changes under its address. */
async function cacheFirst(event) {
    const { request } = event;
    // When the app cannot start, index.html downloads its files again: one of them may be the wrong one.
    const isRefresh = request.cache === 'reload' || request.cache === 'no-store';
    const cached = isRefresh ? null : await caches.match(request);
    // Without CORS the status is hidden and `ok` is false: that may be an error page, which must not stay.
    if (cached?.ok) return cached;
    const response = await fetch(request);
    if (response.ok) {
        const stored = store(request, response.clone());
        event.waitUntil(stored);
        if (isRefresh) await stored;               // the page reloads as soon as it has all files
    }
    return response;
}

const publishedAt = response => Date.parse(response?.headers.get('last-modified'));

/** The app runs with this version (WHITEBOARD_FILES in index.html): make it the offline copy once all of it is here. */
async function keepVersion({ all, version, published }) {
    const cache = await caches.open(CACHE);
    const files = new Set(all.map(name => new URL(name + version, PAGE).href));
    const present = new Set((await cache.keys()).map(request => request.url));
    await cache.addAll([...files].filter(url => !present.has(url)));
    if (publishedAt(await cache.match(PAGE)) !== published) {
        const page = await fetch(PAGE, { cache: 'no-cache' });
        // Published again in the meantime: the next visit brings all of the newer version.
        if (!page.ok || page.redirected || (version && publishedAt(page) !== published)) return;
        await cache.put(PAGE, page);
    }
    for (const request of await cache.keys()) {
        const url = new URL(request.url);
        if (url.origin === self.location.origin && url.searchParams.has('v') && !files.has(url.href)) await cache.delete(request);
    }
}

self.addEventListener('message', event => {
    event.waitUntil(keepVersion(event.data).catch(() => { /* offline or storage full: the copy from before stays */ }));
});

self.addEventListener('fetch', event => {
    const { request } = event;
    if (request.method !== 'GET' || request.headers.has('range')) return;
    const url = new URL(request.url);
    if (url.origin === self.location.origin) {
        // Only the app: not 404 pages or other documents that may live on the same site.
        if (request.mode === 'navigate' && url.pathname !== new URL(PAGE).pathname && !url.pathname.endsWith('/index.html')) return;
        event.respondWith(url.searchParams.has('v') ? cacheFirst(event) : networkFirst(event));
    } else if (LIBRARY_HOSTS.includes(url.hostname)) event.respondWith(cacheFirst(event));
});
