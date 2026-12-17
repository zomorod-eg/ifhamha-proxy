import EpoxyTransport from "/vendor/epoxy.js";

const PREFIX = "/~/sj/";
const WISP_URL =
	(location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/wisp/";

const $ = (id) => document.getElementById(id);
const tabsEl = $("tabs");
const framesEl = $("frames");
const homeEl = $("home");
const addrEl = $("address");
const bootEl = $("boot");
const bootText = $("boot-text");
const bootErr = $("boot-err");
const backBtn = $("go-back");
const reloadBtn = $("go-reload");
const netbar = $("netbar");
const netbarText = $("netbar-text");
const netbarRetry = $("netbar-retry");

const QUICK_LINKS = [
	{ label: "جوجل", badge: "G", url: "https://www.google.com" },
	{ label: "بينج", badge: "B", url: "https://www.bing.com" },
	{ label: "يوتيوب", badge: "YT", url: "https://www.youtube.com" },
	{ label: "فيسبوك", badge: "f", url: "https://www.facebook.com" },
	{ label: "تيك توك", badge: "TT", url: "https://www.tiktok.com" },
	{ label: "إنستجرام", badge: "IG", url: "https://www.instagram.com" },
	{ label: "ويكيبيديا", badge: "W", url: "https://ar.wikipedia.org" },
	{ label: "ChatGPT", badge: "AI", url: "https://chatgpt.com" },
	{ label: "افهمها صح", badge: "E", url: "https://zomorod-eg.github.io/ifhamha-sah/" },
];

let controller = null;
const tabs = [];
let activeTab = null;
let wispOnline = false;
let probing = false;
let failures = 0;

/* ---------------- helpers ---------------- */

function normalizeInput(raw) {
	const value = (raw || "").trim();
	if (!value) return null;
	if (/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(value)) return value;
	if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(value)) return "http://" + value;
	if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$|\?)/.test(value)) return "https://" + value;
	return "https://www.bing.com/search?q=" + encodeURIComponent(value);
}

function hostOf(url) {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return url.slice(0, 24);
	}
}

function cleanTarget(target) {
	try {
		const u = new URL(target);
		for (const key of [...u.searchParams.keys()]) {
			if (key.startsWith("$")) u.searchParams.delete(key);
		}
		return u.toString();
	} catch {
		return target;
	}
}

function decodeProxied(loc) {
	const raw = loc.pathname + loc.search + loc.hash;
	const marker = raw.toLowerCase().indexOf("http%3a%2f%2f");
	if (marker >= 0) {
		try {
			return cleanTarget(decodeURIComponent(raw.slice(marker)));
		} catch {}
	}
	const parts = loc.pathname.split("/").filter(Boolean);
	for (let i = 0; i < parts.length; i++) {
		try {
			const candidate = decodeURIComponent(parts.slice(i).join("/"));
			if (/^https?:\/\//i.test(candidate)) return cleanTarget(candidate + loc.search);
		} catch {}
	}
	return null;
}

function currentUrlOf(tab) {
	try {
		const win = tab.el.contentWindow;
		if (!win) return tab.url;
		const loc = new URL(win.location.href);
		return decodeProxied(loc) || tab.url;
	} catch {
		return tab.url;
	}
}

/* ---------------- connection state ---------------- */

function setNetbar(show, text) {
	netbar.hidden = !show;
	if (text) netbarText.textContent = text;
}

function probeWisp(timeoutMs = 9000) {
	return new Promise((resolve) => {
		let settled = false;
		let socket;
		const finish = (ok) => {
			if (settled) return;
			settled = true;
			try {
				socket && socket.close();
			} catch {}
			resolve(ok);
		};
		try {
			socket = new WebSocket(WISP_URL);
			socket.onopen = () => finish(true);
			socket.onerror = () => finish(false);
			socket.onclose = () => finish(false);
			setTimeout(() => finish(false), timeoutMs);
		} catch {
			finish(false);
		}
	});
}

async function checkConnection(announce = true) {
	if (probing) return wispOnline;
	probing = true;
	const ok = await probeWisp();
	probing = false;
	const changed = ok !== wispOnline;
	wispOnline = ok;
	if (ok) {
		failures = 0;
		setNetbar(false);
	} else if (announce || changed) {
		failures += 1;
		setNetbar(
			true,
			failures >= 4
				? "الشبكة اللي انت عليها بتمنع الاتصال بالسيرفر. جرّب واي فاي تاني أو افتحه من الموبايل."
				: "مفيش اتصال بالسيرفر — بنحاول تاني…"
		);
	}
	return ok;
}

async function retryConnection() {
	setNetbar(true, "بنحاول نتوصّل تاني…");
	const ok = await checkConnection();
	if (ok) {
		const url = activeTab && activeTab.url;
		setNetbar(false);
		if (url) navigate(url);
	} else {
		setNetbar(true, "لسه مفيش اتصال — السيرفر ممكن يكون بينام، جرّب تاني بعد شوية");
	}
}

netbarRetry.addEventListener("click", retryConnection);

// Keep the free instance awake while the page is open.
setInterval(() => {
	if (document.visibilityState !== "visible") return;
	fetch("/healthz", { cache: "no-store" }).catch(() => {});
}, 150_000);

// Watch the Wisp endpoint: fast retries while it is down, slow heartbeat while up.
async function monitorLoop() {
	if (document.visibilityState === "visible") {
		await checkConnection(!wispOnline);
	}
	setTimeout(monitorLoop, wispOnline ? 30_000 : 10_000);
}
setTimeout(monitorLoop, 15_000);

/* ---------------- tabs ---------------- */

function renderTabs() {
	tabsEl.textContent = "";
	for (const tab of tabs) {
		const el = document.createElement("button");
		el.type = "button";
		el.className = "tab" + (tab === activeTab ? " active" : "");
		el.title = tab.url || "تبويب جديد";
		const title = document.createElement("span");
		title.className = "tab-title";
		title.textContent = tab.url ? hostOf(tab.url) : "تبويب جديد";
		const close = document.createElement("span");
		close.className = "tab-x";
		close.innerHTML = '<svg class="i"><use href="#i-close" /></svg>';
		close.addEventListener("click", (ev) => {
			ev.stopPropagation();
			closeTab(tab);
		});
		el.append(title, close);
		el.addEventListener("click", () => activateTab(tab));
		tabsEl.appendChild(el);
	}
}

function activateTab(tab) {
	activeTab = tab;
	for (const t of tabs) t.el.classList.toggle("active", t === tab);
	homeEl.hidden = Boolean(tab && tab.url);
	addrEl.value = tab && tab.url ? currentUrlOf(tab) : "";
	backBtn.disabled = !tab || !tab.url;
	reloadBtn.disabled = !tab || !tab.url;
	renderTabs();
}

function newTab() {
	const el = document.createElement("iframe");
	el.className = "frame";
	el.setAttribute("allow", "clipboard-write; fullscreen; autoplay; encrypted-media; picture-in-picture");
	el.setAttribute("referrerpolicy", "no-referrer");
	framesEl.appendChild(el);
	const tab = { el, frame: controller.createFrame(el), url: "" };
	el.addEventListener("load", () => {
		if (!tab.url) return;
		const live = currentUrlOf(tab);
		if (live && live !== tab.url) tab.url = live;
		if (tab === activeTab) addrEl.value = tab.url;
		renderTabs();
	});
	tabs.push(tab);
	activateTab(tab);
	return tab;
}

function closeTab(tab) {
	const index = tabs.indexOf(tab);
	if (index === -1) return;
	tabs.splice(index, 1);
	tab.el.remove();
	if (activeTab === tab) {
		const next = tabs[index] || tabs[index - 1] || null;
		if (next) activateTab(next);
		else {
			activeTab = null;
			homeEl.hidden = false;
			addrEl.value = "";
			backBtn.disabled = true;
			reloadBtn.disabled = true;
			renderTabs();
		}
	}
}

function navigate(raw) {
	const url = normalizeInput(raw);
	if (!url) return;
	const tab = activeTab || newTab();
	tab.url = url;
	tab.frame.go(url);
	tab.el.classList.add("active");
	activateTab(tab);
	if (!wispOnline) checkConnection(false);
}

/* ---------------- boot ---------------- */

function setBoot(text) {
	bootText.textContent = text;
}

async function waitForServiceWorker(registration) {
	if (navigator.serviceWorker.controller) return navigator.serviceWorker.controller;
	await Promise.race([
		navigator.serviceWorker.ready.then(() => {}),
		new Promise((resolve) => {
			const done = () => {
				navigator.serviceWorker.removeEventListener("controllerchange", done);
				resolve();
			};
			navigator.serviceWorker.addEventListener("controllerchange", done);
			setTimeout(done, 6000);
		}),
	]);
	return navigator.serviceWorker.controller || registration.active || registration.waiting;
}

async function boot() {
	try {
		setBoot("بنحمّل المتصفح…");
		const registration = await navigator.serviceWorker.register("/sw.js", {
			scope: "/",
			updateViaCache: "none",
		});
		registration.update().catch(() => {});
		navigator.serviceWorker.addEventListener("controllerchange", () => {
			if (sessionStorage.getItem("sw-reloaded") === "1") return;
			sessionStorage.setItem("sw-reloaded", "1");
			location.reload();
		});
		const sw = await waitForServiceWorker(registration);
		if (!sw) throw new Error("service worker not active");

		setBoot("بنوصّل الاتصال…");
		const transport = new EpoxyTransport({ wisp: WISP_URL });
		controller = new $scramjetController.Controller({
			serviceworker: sw,
			transport,
		});
		await controller.wait();

		bootEl.hidden = true;
		activateTab(null);
		homeEl.hidden = false;
		checkConnection();
	} catch (error) {
		setBoot("المتصفح مشتغلش");
		bootErr.hidden = false;
		bootErr.textContent = String((error && error.message) || error);
		console.error(error);
	}
}

/* ---------------- wiring ---------------- */

$("home-form").addEventListener("submit", (ev) => {
	ev.preventDefault();
	navigate($("home-input").value);
});
$("address-form").addEventListener("submit", (ev) => {
	ev.preventDefault();
	navigate(addrEl.value);
});
$("new-tab").addEventListener("click", () => {
	newTab();
	homeEl.hidden = false;
	addrEl.value = "";
	$("home-input").focus();
});
$("brand-home").addEventListener("click", () => {
	if (!activeTab) {
		homeEl.hidden = false;
		return;
	}
	activeTab.url = "";
	activeTab.el.classList.remove("active");
	homeEl.hidden = false;
	addrEl.value = "";
	renderTabs();
});
backBtn.addEventListener("click", () => activeTab && activeTab.frame.back());
reloadBtn.addEventListener("click", () => activeTab && activeTab.frame.reload());

for (const link of QUICK_LINKS) {
	const btn = document.createElement("button");
	btn.type = "button";
	btn.className = "quick";
	btn.innerHTML = '<span class="badge">' + link.badge + "</span><span>" + link.label + "</span>";
	btn.addEventListener("click", () => navigate(link.url));
	$("quick-grid").appendChild(btn);
}

setInterval(() => {
	if (!activeTab || !activeTab.url) return;
	const live = currentUrlOf(activeTab);
	if (live && live !== activeTab.url) {
		activeTab.url = live;
		if (document.activeElement !== addrEl) addrEl.value = live;
		renderTabs();
	}
}, 900);

boot();
