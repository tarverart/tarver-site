/* Cloudflare Access stands in front of /stats/ and signs each request it lets through. The page also checks that signature itself,
   so if Access were ever switched off by mistake the page would answer "Not found" instead of showing the numbers.
   ACCESS_TEAM_DOMAIN (e.g. tarver.cloudflareaccess.com) and ACCESS_AUD (the application's Audience tag) are set in wrangler.jsonc. */
let certCache = { team: '', at: 0, keys: [] };
async function accessKeys(team, fresh = false) {
	if (!fresh && certCache.team === team && Date.now() - certCache.at < 3600e3) return certCache.keys;
	const r = await fetch(`https://${team}/cdn-cgi/access/certs`);
	if (!r.ok) throw new Error('certs ' + r.status);
	const j = await r.json();
	certCache = { team, at: Date.now(), keys: j.keys || [] };
	return certCache.keys;
}
function b64url(s) {
	s = s.replace(/-/g, '+').replace(/_/g, '/');
	const bin = atob(s + '==='.slice((s.length + 3) % 4));
	return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
export async function accessAllows(request, env, fetchKeys = accessKeys) {
	const team = (env.ACCESS_TEAM_DOMAIN || '').trim(), aud = (env.ACCESS_AUD || '').trim();
	if (!team || !aud) return false;
	const jwt = request.headers.get('Cf-Access-Jwt-Assertion');
	if (!jwt) return false;
	const parts = jwt.split('.');
	if (parts.length !== 3) return false;
	try {
		const dec = (p) => JSON.parse(new TextDecoder().decode(b64url(p)));
		const head = dec(parts[0]), claims = dec(parts[1]);
		if (head.alg !== 'RS256') return false;
		const now = Math.floor(Date.now() / 1000);
		const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
		if (!auds.includes(aud) || claims.iss !== `https://${team}` || !(claims.exp > now) || (claims.nbf && claims.nbf > now + 60)) return false;
		/* Access rotates its signing key every 6 weeks: a key we have not seen yet means fetch the list again, once. */
		const jwk = (await fetchKeys(team)).find((k) => k.kid === head.kid) || (await fetchKeys(team, true)).find((k) => k.kid === head.kid);
		if (!jwk) return false;
		const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
		return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
	} catch {
		return false;
	}
}
