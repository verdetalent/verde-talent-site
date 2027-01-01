/* One shared way to get the signed-in candidate's session (added 2027-01-01). Used by
   dashboard.html, jobs.html, saved-jobs.html and employer-job.html.

   A sign-in token lasts an hour. get() renews it when it has run out, and says what
   happened, so a page can tell "signed out" apart from "couldn't reach the server":

     { status: 'ok', session }        signed in
     { status: 'none', session: null }   not signed in
     { status: 'ended', session: null }  was signed in, has to sign in again
     { status: 'retry', session: null }  offline or a server hiccup - still signed in, try later */
(function () {
  const SUPABASE_URL = 'https://iqcyofkosjopxsfdufvy.supabase.co';
  const SUPABASE_ANON_KEY = 'sb_publishable_8fNT-RdlQa_K6O9dxPYxkA__mHmbJNH';
  const KEY = 'vt_session';

  function read() {
    try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; }
  }
  // A minute's margin, so a request doesn't start on a token that expires mid-flight.
  const fresh = s => !!(s && s.access_token && s.expires_at && s.expires_at > Date.now() + 60000);

  async function renew() {
    const s = read();
    if (!s || !s.refresh_token) return { status: 'none', session: null };
    if (fresh(s)) return { status: 'ok', session: s };      // another tab just renewed it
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
      return { status: 'retry', session: null };
    } finally {
      clearTimeout(timer);
    }
    // Signed out, or renewed by alerts.js / applies.js, while this was running: go with that.
    const now = read();
    if (!now) return { status: 'none', session: null };
    if (now.refresh_token !== s.refresh_token && fresh(now)) return { status: 'ok', session: now };
    if ([400, 401, 403].includes(res.status)) {
      localStorage.removeItem(KEY);
      return { status: 'ended', session: null };
    }
    if (!res.ok || !d.access_token) return { status: 'retry', session: null };
    const next = { ...now, access_token: d.access_token, refresh_token: d.refresh_token || s.refresh_token,
                   expires_at: Date.now() + (d.expires_in || 3600) * 1000 };
    localStorage.setItem(KEY, JSON.stringify(next));
    return { status: 'ok', session: next };
  }

  // One renewal at a time, across every open tab.
  let running = null;
  async function get() {
    const s = read();
    if (fresh(s)) return { status: 'ok', session: s };
    if (!running) {
      running = (navigator.locks ? navigator.locks.request('vt-candidate-renew', renew) : renew())
        .finally(() => { running = null; });
    }
    return running;
  }

  window.VTCandidateSession = { get };
})();
