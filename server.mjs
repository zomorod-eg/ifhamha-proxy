import http from "node:http";
import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { server as wispServer } from "@mercuryworkshop/wisp-js/server";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, "public");
const NM = path.join(__dirname, "node_modules");

// ---- simple access gate -------------------------------------------------
const GATE_PASSWORD = (process.env.PROXY_PASSWORD || "").trim();
const GATE_ON = GATE_PASSWORD.length > 0;
const GATE_COOKIE = "ifhamha_gate";
const GATE_TOKEN = GATE_ON
	? crypto.createHmac("sha256", "ifhamha-proxy-gate-v1").update(GATE_PASSWORD).digest("hex")
	: "";
const OPEN_PATHS = new Set(["/login", "/healthz", "/favicon.svg"]);
const attempts = new Map();

function safeEqual(a, b) {
	const ab = Buffer.from(String(a));
	const bb = Buffer.from(String(b));
	if (ab.length !== bb.length) return false;
	return crypto.timingSafeEqual(ab, bb);
}

function cookieValue(req, name) {
	const raw = req.headers.cookie || "";
	for (const part of raw.split(";")) {
		const [k, ...rest] = part.trim().split("=");
		if (k === name) return decodeURIComponent(rest.join("="));
	}
	return "";
}

function isAllowed(req) {
	if (!GATE_ON) return true;
	return safeEqual(cookieValue(req, GATE_COOKIE), GATE_TOKEN);
}

function clientIp(req) {
	const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
	return fwd || req.socket.remoteAddress || "unknown";
}

function tooManyAttempts(ip) {
	const now = Date.now();
	const rec = attempts.get(ip);
	if (!rec || now > rec.resetAt) {
		attempts.set(ip, { count: 0, resetAt: now + 10 * 60 * 1000 });
		return false;
	}
	return rec.count >= 8;
}

function noteFailure(ip) {
	const rec = attempts.get(ip) || { count: 0, resetAt: Date.now() + 10 * 60 * 1000 };
	rec.count += 1;
	attempts.set(ip, rec);
}

const LOGIN_HTML = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="theme-color" content="#0F1B2D" />
<title>بروكسي — دخول</title>
<style>
	:root { color-scheme: dark; }
	* { box-sizing: border-box; }
	body {
		margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 22px;
		background: radial-gradient(520px 300px at 50% -8%, rgba(250,204,21,.12), transparent 70%), #0f1b2d;
		color: #eaf1fa; font-family: "Cairo", system-ui, -apple-system, "Segoe UI", Tahoma, Arial, sans-serif;
	}
	.card {
		width: 100%; max-width: 360px; text-align: center; padding: 26px 20px 22px;
		border-radius: 20px; background: linear-gradient(180deg, #17293f, #1b2f4d);
		border: 1px solid rgba(255,255,255,.09); box-shadow: 0 18px 50px rgba(0,0,0,.35);
	}
	.mark { width: 58px; height: 58px; margin: 0 auto 14px; color: #facc15; }
	h1 { margin: 0 0 6px; font-size: 20px; }
	p.sub { margin: 0 0 20px; color: #9aafc9; font-size: 13px; }
	input {
		width: 100%; height: 46px; border-radius: 13px; border: 1px solid rgba(255,255,255,.16);
		background: #0a1220; color: #eaf1fa; font: inherit; text-align: center; letter-spacing: 2px;
		padding: 0 12px; outline: none;
	}
	input:focus { border-color: rgba(250,204,21,.55); }
	button {
		width: 100%; height: 46px; margin-top: 12px; border: 0; border-radius: 13px;
		background: #facc15; color: #17233a; font: inherit; font-weight: 800; font-size: 15px; cursor: pointer;
	}
	.err { margin: 12px 0 0; color: #ff7184; font-size: 13px; min-height: 18px; }
</style>
</head>
<body>
	<form class="card" method="post" action="/login">
		<svg class="mark" viewBox="0 0 48 48" aria-hidden="true">
			<circle cx="24" cy="24" r="16" fill="none" stroke="currentColor" stroke-width="3" />
			<path d="M8 24h32M24 8c6.6 6.8 6.6 25.2 0 32M24 8c-6.6 6.8-6.6 25.2 0 32" fill="none" stroke="currentColor" stroke-width="2.4" />
		</svg>
		<h1>بروكسي</h1>
		<p class="sub">اكتب كلمة السر عشان تفتح</p>
		<input name="password" type="password" inputmode="text" autocomplete="current-password" autofocus required />
		<button type="submit">دخول</button>
		<p class="err">__ERROR__</p>
	</form>
</body>
</html>`;

function loginPage(error) {
	return LOGIN_HTML.replace("__ERROR__", error || "");
}
// -------------------------------------------------------------------------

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

const server = http.createServer(async (req, res) => {
	const urlPath = req.url || "/";
	const pathOnly = urlPath.split("?")[0];
	if (pathOnly === "/healthz") {
		res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
		const mem = process.memoryUsage();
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

	if (GATE_ON && pathOnly === "/login") {
		if (req.method === "GET") {
			res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
			res.end(loginPage(""));
			return;
		}
		if (req.method === "POST") {
			const ip = clientIp(req);
			if (tooManyAttempts(ip)) {
				res.writeHead(429, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
				res.end(loginPage("محاولات كتير. استنى ١٠ دقايق وجرب تاني."));
				return;
			}
			let body = "";
			req.on("data", (chunk) => {
				body += chunk;
				if (body.length > 2048) req.destroy();
			});
			req.on("end", () => {
				let given = "";
				try {
					given = new URLSearchParams(body).get("password") || "";
				} catch {}
				if (safeEqual(given.trim(), GATE_PASSWORD)) {
					res.writeHead(303, {
						"set-cookie": `${GATE_COOKIE}=${encodeURIComponent(GATE_TOKEN)}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${60 * 60 * 24 * 30}`,
						location: "/",
						"cache-control": "no-store",
					});
					res.end();
				} else {
					noteFailure(ip);
					res.writeHead(401, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
					res.end(loginPage("كلمة السر غلط."));
				}
			});
			return;
		}
		res.writeHead(405, { "content-type": "text/plain" }).end("Method Not Allowed");
		return;
	}

	if (GATE_ON && !OPEN_PATHS.has(pathOnly) && !isAllowed(req)) {
		const wantsHtml = String(req.headers.accept || "").includes("text/html");
		if (wantsHtml) {
			res.writeHead(302, { location: "/login", "cache-control": "no-store" });
			res.end();
		} else {
			res.writeHead(401, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
			res.end("unauthorized");
		}
		return;
	}
	if (req.method !== "GET" && req.method !== "HEAD") {
		res.writeHead(405, { "content-type": "text/plain" }).end("Method Not Allowed");
		return;
	}
	const file = resolveFile(urlPath);
	const root = PUBLIC;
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
		// SPA-ish fallback: unknown non-asset path serves the shell so a
		// refresh on any UI route still boots the app.
		if (!path.extname(urlPath.split("?")[0])) {
			try {
				const shell = path.join(root, "index.html");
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
	if (GATE_ON && !isAllowed(req)) {
		socket.destroy();
		return;
	}
	if ((req.url || "").startsWith("/wisp/")) {
		wispServer.routeRequest(req, socket, head);
	} else {
		socket.destroy();
	}
});

server.on("clientError", (err, socket) => {
	try {
		socket.destroy();
	} catch {}
});

const port = Number(process.env.PORT || 8080);
server.listen(port, "0.0.0.0", () => {
	console.log(`proxy listening on http://0.0.0.0:${port}`);
});
