/* tarverart.com Worker. The site itself is static files in site/, served by Cloudflare without running this script.
   This script runs only for the two addresses listed in wrangler.jsonc (assets.run_worker_first):
     POST /_ev    stores one event from site/track.js in D1 (binding DB), rate limited (binding EVENT_LIMIT)
                  with ?us=1 or ?us=0 it stores nothing, and marks or clears one of our own browsers with a cookie
     GET  /stats/ the private weekly numbers page, behind Cloudflare Access
   and once a day on a schedule (triggers.crons), to delete events older than 14 months.
   What is stored, and why: TRACKING.md. Never stored: IP address, user agent, cookies, names, emails, or any visitor id. */

import { accessAllows } from './access.js';

const HOSTS = new Set(['tarverart.com', 'www.tarverart.com']);
const ORIGINS = new Set(['https://tarverart.com', 'https://www.tarverart.com']);
/* Weeks and days are Jacksonville time. */
const TZ = 'America/New_York';
const BOTS = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|embedly|monitor|pingdom|curl|wget|python|httpclient|okhttp|go-http/i;

export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		if (url.pathname === '/_ev') return collect(request, env, ctx, url);
		if (url.pathname === '/stats') return Response.redirect(url.origin + '/stats/' + url.search, 301);
		if (url.pathname.startsWith('/stats/')) return stats(request, env, url);
		return env.ASSETS.fetch(request);
	},
	async scheduled(controller, env, ctx) {
		if (env.DB) ctx.waitUntil(prune(env.DB));
	},
};

/* ---------- collect ---------- */
const NOTHING = () => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });

async function collect(request, env, ctx, url) {
	if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
	/* Only the live site counts. Previews, localhost and other sites are answered and dropped. */
	if (!HOSTS.has(url.hostname)) return NOTHING();
	const origin = request.headers.get('Origin');
	if (origin && !ORIGINS.has(origin)) return NOTHING();
	const site = request.headers.get('Sec-Fetch-Site');
	if (site && site !== 'same-origin') return NOTHING();
	/* Read, never stored: used only to drop crawlers and scripts. */
	if (BOTS.test(request.headers.get('User-Agent') || '')) return NOTHING();
	const us = url.searchParams.get('us');
	if (us === '1' || us === '0') return markDevice(us);
	if (!env.DB) return NOTHING();
	if (!(await withinLimit(request, env))) return new Response(null, { status: 429, headers: { 'Cache-Control': 'no-store' } });

	let body;
	try {
		const text = await request.text();
		if (text.length > 1024) return NOTHING();
		body = JSON.parse(text);
	} catch {
		return NOTHING();
	}
	const ev = cleanEvent(body);
	if (!ev) return NOTHING();
	ctx.waitUntil(store(env.DB, ev).catch((err) => console.error('event not stored', err && err.message)));
	return NOTHING();
}

/* Our own browsers (TRACKING.md). Domain= makes the mark readable at both tarverart.com and www.tarverart.com. It is set here, not in
   track.js, because Safari ends a script's cookie after 7 days. 400 days is the longest browsers allow. 0 is kept as a value, not
   deleted, so a clear also wins over an older mark left in the other address's localStorage. Not HttpOnly: track.js reads it. */
function markDevice(us) {
	const r = NOTHING();
	r.headers.set('Set-Cookie', `tarver_us=${us}; Domain=tarverart.com; Path=/; Max-Age=34560000; Secure; SameSite=Lax`);
	return r;
}

/* One sender gets at most the limit set in wrangler.jsonc (60 events a minute, far above any real visitor) so no one can
   flood the counts. The sender is told apart by a one-way hash of its IP address. The address itself is never stored or logged,
   and the hash is only a counter key that Cloudflare forgets after the minute. */
async function withinLimit(request, env) {
	if (!env.EVENT_LIMIT) return true;
	try {
		const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
		const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('tarver-ev|' + ip));
		const key = [...new Uint8Array(hash)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
		return (await env.EVENT_LIMIT.limit({ key })).success;
	} catch {
		return true;
	}
}

/* Event names: land, paid, or the data-track name of what was tapped (buy). */
function cleanEvent(b) {
	if (!b || typeof b !== 'object') return null;
	const event = typeof b.e === 'string' && /^[a-z0-9_]{1,32}$/.test(b.e) ? b.e : null;
	if (!event) return null;
	const page = typeof b.p === 'string' && /^\/[A-Za-z0-9/_.-]{0,99}$/.test(b.p) ? b.p : '/other';
	return { event, page, source: tag(b.s), medium: tag(b.m), campaign: tag(b.c), us: b.us === 1 ? 1 : 0 };
}
/* A tag is cleaned first: lowercased, with spaces trimmed from both ends and punctuation from the end, since a link pasted into a
   message often picks up the period or bracket after it. A dash or underscore at the end is part of the name and stays.
   It is then kept if it is letters, numbers, dashes or underscores, up to 150 long (what Stripe keeps).
   Anything else is stored as "invalid", so a broken link shows up and free text (an email, a name with spaces) never lands here. */
const TRAILING = /(?:(?![_-])[\s\p{P}$+<=>^`|~])+$/u;
function tag(v) {
	if (typeof v !== 'string' || v.trim() === '') return 'none';
	v = v.trim().toLowerCase().replace(TRAILING, '');
	return /^[a-z0-9_-]{1,150}$/.test(v) ? v : 'invalid';
}

/* The table makes itself the first time it is needed, so there is no setup step. */
const SCHEMA = [
	`CREATE TABLE IF NOT EXISTS events (
		id INTEGER PRIMARY KEY,
		at TEXT NOT NULL,        -- when, UTC, ISO 8601
		day TEXT NOT NULL,       -- the Jacksonville date, YYYY-MM-DD
		event TEXT NOT NULL,     -- land, buy, paid
		page TEXT NOT NULL,      -- path only, never the query string
		source TEXT NOT NULL,    -- utm_source or none
		medium TEXT NOT NULL,    -- utm_medium or none
		campaign TEXT NOT NULL,  -- utm_campaign or none
		us INTEGER NOT NULL DEFAULT 0  -- 1 when sent from one of our own devices
	)`,
	'CREATE INDEX IF NOT EXISTS events_day ON events (day)',
];
let schemaReady = null;
function ensureSchema(db) {
	if (!schemaReady) schemaReady = db.batch(SCHEMA.map((s) => db.prepare(s))).catch((err) => { schemaReady = null; throw err; });
	return schemaReady;
}
async function store(db, e) {
	await ensureSchema(db);
	const now = new Date();
	await db
		.prepare('INSERT INTO events (at, day, event, page, source, medium, campaign, us) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
		.bind(now.toISOString(), localDay(now), e.event, e.page, e.source, e.medium, e.campaign, e.us)
		.run();
}

/* ---------- retention: events older than 14 months are deleted, once a day ---------- */
const KEEP_MONTHS = 14;
async function prune(db) {
	await ensureSchema(db);
	const cutoff = monthsBefore(localDay(new Date()), KEEP_MONTHS);
	const r = await db.prepare('DELETE FROM events WHERE day < ?').bind(cutoff).run();
	console.log(`retention: deleted ${r.meta.changes} events from before ${cutoff}`);
}
/* 2026-12-15 and 14 gives 2025-10-15. A day the earlier month lacks becomes its last day (Mar 31 less 1 month is Feb 28). */
function monthsBefore(day, n) {
	let [y, m, d] = day.split('-').map(Number);
	m -= n;
	while (m < 1) { m += 12; y -= 1; }
	const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
	return `${y}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/* ---------- dates, Jacksonville time ---------- */
function localDay(d) {
	return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
function addDays(day, n) {
	const d = new Date(day + 'T12:00:00Z');
	d.setUTCDate(d.getUTCDate() + n);
	return d.toISOString().slice(0, 10);
}
function sundayOf(day) {
	return addDays(day, -new Date(day + 'T12:00:00Z').getUTCDay());
}
function nice(day) {
	return new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}
function localTime(iso) {
	return new Date(iso).toLocaleString('en-US', { timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/* ---------- the weekly page ---------- */
const COLS = ['land', 'buy', 'paid'];
const LABEL = { land: 'Landings', buy: 'Buy taps', paid: 'Paid visits' };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const PRIVATE = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };

async function stats(request, env, url) {
	/* Testing on a computer only: wrangler dev --var STATS_LOCAL:1, opened at localhost. Never set on the live site. */
	const local = env.STATS_LOCAL === '1' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
	if (!local && !(await accessAllows(request, env))) return new Response('Not found', { status: 404, headers: PRIVATE });
	if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });

	const today = localDay(new Date());
	const asked = url.searchParams.get('week');
	/* Default: the last full Sunday to Saturday week. */
	const sun = asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? sundayOf(asked) : addDays(sundayOf(today), -7);
	const sat = addDays(sun, 6);
	const thisSun = sundayOf(today);

	let body;
	if (!env.DB) {
		body = '<p class="note">No database is connected to this copy of the site.</p>';
	} else {
		await ensureSchema(env.DB);
		const [bySource, byCampaign, ours, latest] = await env.DB.batch([
			env.DB.prepare('SELECT source, event, COUNT(*) AS n FROM events WHERE day BETWEEN ? AND ? AND us = 0 GROUP BY source, event').bind(sun, sat),
			env.DB.prepare('SELECT source, medium, campaign, event, COUNT(*) AS n FROM events WHERE day BETWEEN ? AND ? AND us = 0 GROUP BY source, medium, campaign, event').bind(sun, sat),
			env.DB.prepare('SELECT COUNT(*) AS n FROM events WHERE day BETWEEN ? AND ? AND us = 1').bind(sun, sat),
			env.DB.prepare('SELECT at, event, page, source, medium, campaign, us FROM events ORDER BY id DESC LIMIT 25'),
		]);
		body =
			table('By source', ['Source'], pivot(bySource.results, ['source'])) +
			table('By source, medium and campaign', ['Source', 'Medium', 'Campaign'], pivot(byCampaign.results, ['source', 'medium', 'campaign'])) +
			`<p class="note">Left out: ${ours.results[0].n} event${ours.results[0].n === 1 ? '' : 's'} from our own devices this week.</p>` +
			latestTable(latest.results);
	}
	const nav =
		`<a href="?week=${addDays(sun, -7)}">Previous week</a>` +
		(sun < thisSun ? ` · <a href="?week=${addDays(sun, 7)}">Next week</a>` : '') +
		(sun !== thisSun ? ` · <a href="?week=${thisSun}">This week so far</a>` : '');
	const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>Weekly numbers | Tarver</title><style>
body{margin:0;padding:24px 16px 48px;font:15px/1.45 system-ui,-apple-system,sans-serif;color:#1f1a14;background:#fbf6ec}
main{max-width:860px;margin:0 auto}h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 8px}
.week{margin:0 0 6px;font-weight:600}.nav,.note{color:#5b5247;font-size:13px}a{color:#c2410c}
.wrap{overflow-x:auto}table{border-collapse:collapse;width:100%;background:#fff;border-radius:8px}
th,td{padding:7px 10px;text-align:left;border-bottom:1px solid #eadfcc;white-space:nowrap}th{font-size:12px;color:#5b5247;font-weight:600}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}tr.total td{font-weight:700;border-bottom:0}tr.us td{color:#8a7f72}
</style></head><body><main>
<h1>Weekly numbers</h1>
<p class="week">${esc(nice(sun))} to ${esc(nice(sat))}${sun === thisSun ? ' (so far)' : ''}</p>
<p class="nav">${nav}</p>
${body}
<p class="note">Days run midnight to midnight, Jacksonville time. Our own devices are left out of every count above. Stripe is the official count of orders. Site visits come from Cloudflare Web Analytics.</p>
</main></body></html>`;
	return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', ...PRIVATE } });
}

/* rows of {keys..., event, n} into one row per key with a count per event, biggest first, plus a total row */
function pivot(rows, keys) {
	const extra = [...new Set(rows.map((r) => r.event).filter((e) => !COLS.includes(e)))].sort();
	const cols = [...COLS, ...extra];
	const map = new Map();
	for (const r of rows) {
		const id = keys.map((k) => r[k]).join('\u0000');
		if (!map.has(id)) map.set(id, { keys: keys.map((k) => r[k]), n: Object.fromEntries(cols.map((c) => [c, 0])) });
		map.get(id).n[r.event] += r.n;
	}
	const list = [...map.values()].sort((a, b) => cols.reduce((d, c) => d || b.n[c] - a.n[c], 0) || a.keys.join().localeCompare(b.keys.join()));
	const total = Object.fromEntries(cols.map((c) => [c, list.reduce((s, r) => s + r.n[c], 0)]));
	return { cols, list, total };
}
function table(title, heads, { cols, list, total }) {
	const th = heads.map((h) => `<th>${h}</th>`).join('') + cols.map((c) => `<th class="n">${esc(LABEL[c] || c + ' taps')}</th>`).join('');
	const rows = list.length
		? list.map((r) => '<tr>' + r.keys.map((k) => `<td>${esc(k)}</td>`).join('') + cols.map((c) => `<td class="n">${r.n[c]}</td>`).join('') + '</tr>').join('')
		: `<tr><td colspan="${heads.length + cols.length}">Nothing recorded this week.</td></tr>`;
	const tot = `<tr class="total"><td colspan="${heads.length}">Total</td>` + cols.map((c) => `<td class="n">${total[c]}</td>`).join('') + '</tr>';
	return `<h2>${title}</h2><div class="wrap"><table><thead><tr>${th}</tr></thead><tbody>${rows}${tot}</tbody></table></div>`;
}
function latestTable(rows) {
	const body = rows.length
		? rows.map((r) => `<tr${r.us ? ' class="us"' : ''}><td>${esc(localTime(r.at))}</td><td>${esc(r.event)}</td><td>${esc(r.page)}</td><td>${esc(r.source)}</td><td>${esc(r.medium)}</td><td>${esc(r.campaign)}</td><td>${r.us ? 'us' : ''}</td></tr>`).join('')
		: '<tr><td colspan="7">Nothing recorded yet.</td></tr>';
	return `<h2>Latest 25 events, any week, ours included</h2><div class="wrap"><table><thead><tr><th>When</th><th>Event</th><th>Page</th><th>Source</th><th>Medium</th><th>Campaign</th><th></th></tr></thead><tbody>${body}</tbody></table></div>`;
}
