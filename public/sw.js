// Version bump: changing this string makes every browser install a fresh
// service worker, which evicts any older (broken) cached state on activate.
const SW_VERSION = "6";

importScripts("/controller/controller.sw.js?v=" + SW_VERSION);

self.addEventListener("install", () => {
	self.skipWaiting();
});

self.addEventListener("activate", (event) => {
	event.waitUntil(
		(async () => {
			try {
				const keys = await caches.keys();
				await Promise.all(
					keys.filter((key) => key !== "ifhamha-" + SW_VERSION).map((key) => caches.delete(key))
				);
			} catch {}
			try {
				await self.clients.claim();
			} catch {}
		})()
	);
});

self.addEventListener("fetch", (event) => {
	try {
		if ($scramjetController.shouldRoute(event)) {
			event.respondWith($scramjetController.route(event));
		}
	} catch (error) {
		console.error("sw route failed", error);
	}
});
