// Address of the server for cloud boards; setup-cloud.cmd fills it in. Empty: the whiteboard works without a cloud.
// Everybody can read this file, so secrets never belong here.
window.WHITEBOARD_CLOUD_CONFIG = Object.freeze({
    apiBaseUrl: 'https://whiteboard-server.friedturtleee.workers.dev' // e.g. https://whiteboard-server.example.workers.dev
});
