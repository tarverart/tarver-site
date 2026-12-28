/* Tests the counts end to end: the real Worker, a local throwaway database and a real browser. Never touches the live site or its data.
     node test/tracking.mjs [folder of the site to test, default this repo]
   Needs Playwright with Chromium, and wrangler (WRANGLER=/path/to/wrangler, or npx fetches it). About half a minute. */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tarver-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

/* ---------- the Worker, on this computer only ---------- */
const port = await freePort(), inspector = await freePort();
const [cmd, ...pre] = process.env.WRANGLER ? [process.env.WRANGLER] : ['npx', '-y', 'wrangler@4'];
const dev = spawn(cmd, [...pre, 'dev', '--local', '--local-protocol', 'https', '--ip', '127.0.0.1', '--port', port, '--inspector-port', inspector, '--persist-to', tmp, '--show-interactive-dev-session=false'],
	{ cwd: ROOT, detached: true, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
let log = '';
dev.stdout.on('data', (d) => (log += d));
dev.stderr.on('data', (d) => (log += d));
const stop = () => { try { process.kill(-dev.pid); } catch {} fs.rmSync(tmp, { recursive: true, force: true }); };
process.on('exit', stop);
for (let i = 0; !/Ready on/.test(log); i++) {
	if (i > 300 || dev.exitCode !== null) { console.error(log); process.exit(1); }
	await sleep(200);
}

/* ---------- the browser: its proxy leads both real addresses to the local Worker and refuses everything else ---------- */
const proxy = http.createServer((q, a) => a.writeHead(403).end());
proxy.on('connect', (q, sock, head) => {
	sock.on('error', () => {});
	if (!/^(www\.)?tarverart\.com:443$/.test(q.url)) return sock.end('HTTP/1.1 403 Forbidden\r\n\r\n');
	const to = net.connect(port, '127.0.0.1', () => { sock.write('HTTP/1.1 200 OK\r\n\r\n'); to.write(head); to.pipe(sock).pipe(to); });
	to.on('error', () => sock.destroy());
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ proxy: { server: `http://127.0.0.1:${proxy.address().port}` }, args: ['--disable-blink-features=AutomationControlled'] });
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const person = () => browser.newContext({ ignoreHTTPSErrors: true, userAgent: UA, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
const open = async (who, url) => { const p = await who.newPage(); await p.goto(url, { waitUntil: 'load' }); return p; };
const settled = (p) => p.waitForLoadState('networkidle').catch(() => {});
const buy = (p) => p.locator('[data-track="buy"]').first().tap();

/* ---------- the stored rows ---------- */
let seen = 0;
function rows() {
	const dir = path.join(tmp, 'v3/d1/miniflare-D1DatabaseObject');
	for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite') : []) {
		const db = new DatabaseSync(path.join(dir, f), { readOnly: true });
		try { return db.prepare('SELECT * FROM events WHERE id > ? ORDER BY id').all(seen); } catch {} finally { db.close(); }
	}
	return [];
}
/* Waits for n rows, then a little longer to catch any that should not be there. */
async function stored(n) {
	for (let i = 0; i < 40 && rows().length < n; i++) await sleep(100);
	await sleep(600);
	const r = rows();
	if (r.length) seen = r.at(-1).id;
	return r;
}
let failed = 0;
const show = (r) => r.map((x) => `${x.event} ${x.page} us=${x.us}`).join(', ') || 'nothing stored';
function check(name, ok, got) { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}\n      ${got}`); }
const are = (r, ...want) => r.length === want.length && want.every((w, i) => `${r[i].event} ${r[i].page} ${r[i].us}` === w);

const APEX = 'https://tarverart.com', WWW = 'https://www.tarverart.com';
let r, p, who;

/* Dec 28, 2026: marked at tarverart.com, then landed and tapped Buy at www.tarverart.com. */
for (const [a, b] of [[APEX, WWW], [WWW, APEX], [APEX, APEX]]) {
	who = await person();
	await settled(await open(who, a + '/?us=1'));
	await stored(1);
	p = await open(who, b + '/');
	await buy(p);
	r = await stored(2);
	check(`marked at ${a.slice(8)}, then landing and Buy tap at ${b.slice(8)} both save us = 1`, are(r, 'land / 1', 'buy / 1'), show(r));
	if (a !== b) {
		/* Safari deletes what scripts stored after a week without a visit. */
		await p.close();
		for (const h of [a, b]) { const c = await open(who, h + '/robots.txt'); await c.evaluate(() => localStorage.clear()); await c.close(); }
		p = await open(who, b + '/');
		r = await stored(1);
		check('  still us = 1 after the browser clears script storage', are(r, 'land / 1'), show(r));
		await settled(await open(who, b + '/?us=0'));
		await stored(1);
		await open(who, a + '/');
		r = await stored(1);
		check(`  ?us=0 at ${b.slice(8)} also clears ${a.slice(8)}`, are(r, 'land / 0'), show(r));
	}
	await who.close();
}

who = await person();
p = await open(who, APEX + '/');
await buy(p);
r = await stored(2);
const ours = (await who.cookies([APEX, WWW])).filter((c) => c.name === 'tarver_us');
check('a visitor is us = 0 and never gets the cookie', are(r, 'land / 0', 'buy / 0') && !ours.length, `${show(r)}; tarver_us cookies: ${ours.length}`);
await who.close();

who = await person();
p = await open(who, APEX + '/no-such-page?utm_source=dm&utm_medium=organic&utm_campaign=bio');
r = await stored(0);
check('the page not found page stores nothing', are(r), show(r));
await p.locator('.tv-notfound a').tap();
await p.waitForURL(APEX + '/');
r = await stored(1);
check('  going on to the home page is one landing, with the link\'s tags', are(r, 'land / 0') && r[0].source === 'dm' && r[0].campaign === 'bio', `${show(r)} ${r.map((x) => x.source + ' ' + x.campaign)}`);
await who.close();

const TAGS = { ' Tides_2027. ': 'tides_2027', 'bio)': 'bio', 'BIO!?': 'bio', 'bio”.': 'bio', 'bio> ': 'bio', 'bio . ,': 'bio', 'bio_': 'bio_', 'tides-reel': 'tides-reel',
	'': 'none', '  ': 'none', '...': 'invalid', 'two words': 'invalid', 'me@example.com.': 'invalid', 'josé': 'invalid', '.bio': 'invalid' };
who = await person();
p = await open(who, APEX + '/robots.txt');
for (const c of Object.keys(TAGS)) { await p.evaluate((c) => fetch('/_ev', { method: 'POST', body: JSON.stringify({ e: 'land', p: '/', c }) }), c); await sleep(30); }
r = await stored(Object.keys(TAGS).length);
const got = Object.keys(TAGS).map((c, i) => [c, TAGS[c], r[i] && r[i].campaign]);
const bad = got.filter(([, want, is]) => want !== is);
check('tags are cleaned before they are checked', !bad.length, (bad.length ? bad : got).map(([c, want, is]) => `"${c}" → ${is}${want === is ? '' : ` (want ${want})`}`).join(', '));
await who.close();

await browser.close();
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
