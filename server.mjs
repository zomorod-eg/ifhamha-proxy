import http from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { server as wispServer } from "@mercuryworkshop/wisp-js/server";

// ---------------------------------------------------------------------------
// Stateless by design: this server writes nothing to disk, keeps no copy of
// any page it relays, and stores no sessions or cookies. Every proxied byte is
// streamed straight through a Wisp TCP stream and is gone when the stream
// closes. The only in-memory state is Node itself, the small bounded DNS cache
// configured below, and the per-stream buffers that die with each connection.
// ---------------------------------------------------------------------------

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, "public");
const NM = path.join(__dirname, "node_modules");

const MIME = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".wasm": "application/wasm",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ico": "image/x-icon",
	".webmanifest": "application/manifest+json",
	".map": "application/json; charset=utf-8",
};

// Longest-prefix wins. Everything else falls through to ./public.
const MOUNTS = [
	["/scramjet/", path.join(NM, "@mercuryworkshop/scramjet/dist")],
	["/controller/", path.join(NM, "@mercuryworkshop/scramjet-controller/dist")],
	["/vendor/epoxy.js", path.join(NM, "@mercuryworkshop/epoxy-transport/dist/index.mjs")],
	["/vendor/epoxy.wasm", path.join(NM, "@mercuryworkshop/epoxy-tls/full/epoxy.wasm")],
	["/vendor/epoxy-min.wasm", path.join(NM, "@mercuryworkshop/epoxy-tls/minimal/epoxy.wasm")],
];

function resolveFile(urlPath) {
	let clean = decodeURIComponent(urlPath.split("?")[0]);
	if (clean === "/") clean = "/index.html";
	for (const [prefix, target] of MOUNTS) {
		if (clean === prefix || clean.startsWith(prefix)) {
			const rest = clean.slice(prefix.length).replace(/^\/+/, "");
			return prefix.endsWith("/") ? path.join(target, rest) : target;
		}
	}
	return path.join(PUBLIC, clean.replace(/^\/+/, ""));
}

// Bounded, short-lived DNS cache for the relay (no page content is cached).
wispServer.options.dns_ttl = 30;
wispServer.options.dns_cache_size = 256;
wispServer.options.send_buffer_size = 128;

const server = http.createServer(async (req, res) => {
	const urlPath = req.url || "/";
	const pathOnly = urlPath.split("?")[0];

	if (pathOnly === "/healthz") {
		const mem = process.memoryUsage();
		res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
		res.end(
			JSON.stringify({
				ok: true,
				uptime: Math.round(process.uptime()),
				rss_mb: Math.round((mem.rss / 1048576) * 10) / 10,
				heap_mb: Math.round((mem.heapUsed / 1048576) * 10) / 10,
			})
		);
		return;
	}

	if (req.method !== "GET" && req.method !== "HEAD") {
		res.writeHead(405, { "content-type": "text/plain" }).end("Method Not Allowed");
		return;
	}

	const file = resolveFile(urlPath);
	if (!file.startsWith(PUBLIC) && !file.startsWith(NM)) {
		res.writeHead(403, { "content-type": "text/plain" }).end("Forbidden");
		return;
	}

	try {
		const info = await stat(file);
		if (!info.isFile()) throw new Error("not a file");
		const ext = path.extname(file).toLowerCase();
		const headers = {
			"content-type": MIME[ext] || "application/octet-stream",
			"content-length": info.size,
			"cache-control": ext === ".html" || file.endsWith("sw.js") ? "no-store" : "public, max-age=300",
			"cross-origin-opener-policy": "same-origin",
			"cross-origin-embedder-policy": "require-corp",
			"cross-origin-resource-policy": "same-origin",
			"x-content-type-options": "nosniff",
		};
		res.writeHead(200, headers);
		if (req.method === "HEAD") return res.end();
		createReadStream(file).pipe(res);
	} catch {
		// Unknown extension-less paths get the shell so a refresh still boots the app.
		if (!path.extname(pathOnly)) {
			try {
				const shell = path.join(PUBLIC, "index.html");
				const info = await stat(shell);
				res.writeHead(200, {
					"content-type": MIME[".html"],
					"content-length": info.size,
					"cache-control": "no-store",
					"cross-origin-opener-policy": "same-origin",
					"cross-origin-embedder-policy": "require-corp",
				});
				createReadStream(shell).pipe(res);
				return;
			} catch {}
		}
		res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
	}
});

server.keepAliveTimeout = 75_000;
server.headersTimeout = 80_000;
server.requestTimeout = 0;

server.on("upgrade", (req, socket, head) => {
	socket.setTimeout(0);
	socket.setNoDelay(true);
	if ((req.url || "").startsWith("/wisp/")) {
		wispServer.routeRequest(req, socket, head);
	} else {
		socket.destroy();
	}
});

server.on("clientError", (_err, socket) => {
	try {
		socket.destroy();
	} catch {}
});

const port = Number(process.env.PORT || 8080);
server.listen(port, "0.0.0.0", () => {
	console.log(`proxy listening on http://0.0.0.0:${port}`);
});
