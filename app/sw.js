/**
 * Minimal service worker — exists only so the PWA is installable.
 * Network-only fetch: localhost / tiny C-server must always reflect live files.
 * No cache-first, no precache (script/CSS cache-busting uses config.js ?v=).
 */
const SW_VERSION = "ga-pdf-editor-sw-network-only-v2";

self.addEventListener("install", (event) => {
    // Activate immediately on first install / update
    event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        (async () => {
            // Drop any accidental old caches from prior experiments
            const keys = await caches.keys();
            await Promise.all(keys.map((k) => caches.delete(k)));
            await self.clients.claim();
            console.log("[sw]", SW_VERSION, "active (network-only)");
        })()
    );
});

// Pure pass-through — browser hits the origin directly (no Cache API).
// Required for some installability checks; must not cache responses.
self.addEventListener("fetch", (event) => {
    const req = event.request;
    if (req.cache === "only-if-cached" && req.mode !== "same-origin") {
        return;
    }
    const url = new URL(req.url);
    if (req.method === "GET" && req.mode !== "navigate" && url.origin === self.location.origin) {
        event.respondWith(fetch(req, { cache: "no-cache" }).catch(() => fetch(req)));
        return;
    }
    event.respondWith(fetch(req));
});
