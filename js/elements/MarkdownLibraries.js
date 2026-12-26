/**
 * marked, highlight.js and KaTeX come from CDNs once there is a Markdown note (or a cloud board, which may have some),
 * not at every start: most boards have none, and a blocked server can take minutes to fail. Until they are here (or
 * without them) a note shows its text as written.
 */
const LIBRARIES = [
    [['https://cdn.jsdelivr.net/npm/marked@12.0.2/marked.min.js',
        'sha384-/TQbtLCAerC3jgaim+N78RZSDYV7ryeoBCVqTuzRrFec2akfBkHS7ACQ3PQhvMVi']],
    [['https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.11.2/styles/atom-one-dark.min.css',
        'sha384-oaMLBGEzBOJx3UHwac0cVndtX5fxGQIfnAeFZ35RTgqPcYlbprH9o9PUV/F8Le07'],
    ['https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.11.2/highlight.min.js',
        'sha384-pZ4gLQJIEk/VKnGk59xUSQK8Ne/erZQR9cpnPXPLB9iN1tXsVkRVfHYGdFYrSkv1']],
    [['https://cdn.jsdelivr.net/npm/katex@0.16.47/dist/katex.min.css',
        'sha384-nH0MfJ44wi1dd7w6jinlyBgljjS8EJAh2JBoRad8a3VDw2K69vfaaqm4WnR+gXtA'],
    ['https://cdn.jsdelivr.net/npm/katex@0.16.47/dist/katex.min.js',
        'sha384-CwjPRVHTvLiMBFjEoij+QZViMV5rhTOIp7CJzl24JEqpRDA1sJFHVXXLURktbYYp']]
];
let loading = null, arrived = 0;

/** Changes whenever a note may look different because of a library. */
export const getLibraryEpoch = () => arrived;
export const librariesPending = () => arrived < LIBRARIES.length;

function addToPage([url, integrity]) {
    return new Promise(resolve => {
        const isStyle = url.endsWith('.css'), element = document.createElement(isStyle ? 'link' : 'script');
        Object.assign(element, { integrity, crossOrigin: 'anonymous', onload: resolve, onerror: resolve },
            isStyle ? { rel: 'stylesheet', href: url } : { src: url });
        document.head.appendChild(element);
    });
}

/** Settles when every library has arrived or failed. */
export function loadMarkdownLibraries() {
    if (typeof document === 'undefined' || !document.head) return Promise.resolve();
    return loading ??= Promise.all(LIBRARIES.map(async files => {
        await Promise.all(files.map(addToPage));
        arrived++;
        window.appInstance?.renderer?.markDirty();
    }));
}

/** Download without running: the first note appears at once, and sw.js has the files for later without a network. */
export function prefetchMarkdownLibraries() {
    if (loading) return;
    for (const [url, integrity] of LIBRARIES.flat()) fetch(url, { integrity, priority: 'low' }).catch(() => { /* offline or blocked */ });
}
