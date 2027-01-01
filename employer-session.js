/* Keeps an employer signed in (added 2027-01-01).
   A sign-in token lasts an hour. Candidates' pages already renew theirs; employer pages
   didn't, so employers were dropped back to the sign-in page every hour with no explanation.

   This renews the token in the background while an employer page is open. A page opened
   after the token has run out sends the person to employer-login.html, which renews it
   there and sends them straight back.

   Add data-public to the script tag on pages that also work signed out (post-job.html):
   there, an expired token is renewed on the page itself. */
(function () {
  const SUPABASE_URL = 'https://iqcyofkosjopxsfdufvy.supabase.co';
  const SUPABASE_ANON_KEY = 'sb_publishable_8fNT-RdlQa_K6O9dxPYxkA__mHmbJNH';
  const KEY = 'vt_employer_session';
  const EARLY = 5 * 60 * 1000;       // renew when less than this is left
  const isPublic = !!(document.currentScript && document.currentScript.hasAttribute('data-public'));

  function read() {
    try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; }
  }
  const lifeLeft = s => (s && s.access_token && s.expires_at ? s.expires_at - Date.now() : 0);

  // -> { status: 'ok', session } | { status: 'none' } | { status: 'ended' } (must sign in
  //    again) | { status: 'retry' } (offline or a server hiccup - the session is kept)
  async function renew() {
    const s = read();
    if (!s) return { status: 'none' };
    if (lifeLeft(s) > EARLY) return { status: 'ok', session: s };   // another tab just did it
    if (!s.refresh_token) { localStorage.removeItem(KEY); return { status: 'ended' }; }
    let res, d;
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 10000);
    try {
      res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: s.refresh_token }),
        signal: stop.signal,
      });
      d = await res.json();
    } catch {
      return { status: 'retry' };
    } finally {
      clearTimeout(timer);
    }
    // Signed out, or signed in as someone else, while this was running: leave that alone.
    const now = read();
    if (!now || now.refresh_token !== s.refresh_token) return now ? { status: 'ok', session: now } : { status: 'none' };
    if ([400, 401, 403].includes(res.status)) { localStorage.removeItem(KEY); return { status: 'ended' }; }
    if (!res.ok || !d.access_token) return { status: 'retry' };
    const fresh = { ...s, access_token: d.access_token, refresh_token: d.refresh_token || s.refresh_token,
                    expires_at: Date.now() + (d.expires_in || 3600) * 1000 };
    localStorage.setItem(KEY, JSON.stringify(fresh));
    document.dispatchEvent(new CustomEvent('vt-employer-renewed', { detail: fresh }));
    return { status: 'ok', session: fresh };
  }

  // One renewal at a time, across every open tab: each renewal code works once.
  let running = null;
  function refresh() {
    if (!running) {
      running = (navigator.locks ? navigator.locks.request('vt-employer-renew', renew) : renew())
        .finally(() => { running = null; });
    }
    return running;
  }

  window.VTEmployerSession = { read, refresh, expired: () => { const s = read(); return !!s && lifeLeft(s) <= 0; } };

  const page = location.pathname.split('/').pop().replace(/\.html$/, '');
  if (page === 'employer-login') return;              // the sign-in page runs its own check

  async function check() {
    const s = read();
    if (!s || lifeLeft(s) > EARLY) return;
    const r = await refresh();
    if (r.status === 'ended' && !isPublic) {
      location.href = `employer-login.html?ended=1&next=${encodeURIComponent(page + '.html')}`;
    }
  }
  // An account page that opens with an expired token is already on its way to the sign-in
  // page, so don't start a renewal that leaving would cut off.
  if (isPublic || lifeLeft(read()) > 0) check();
  setInterval(check, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
})();
