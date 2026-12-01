'use strict';
/* Sync between devices through the user's Supabase project: sign-in, push local changes, pull remote ones.
   The data itself keeps living in the browser (IndexedDB); this only mirrors it to the account. */
const SB_URL = 'https://dapdknhuzmwwejpsqyro.supabase.co';
const SB_KEY = 'sb_publishable_-A3kybMOn8k80vkxFZ6kcQ_DuUI8swT'; // public by design; rows are protected per user on the server
const Sync = (() => {
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
    del(k) { try { localStorage.removeItem(k); } catch {} },
  };
  const STORE = { trade: 'trades', day: 'days' };
  let session = ls.get('tj-session', null);
  let dirty = ls.get('tj-dirty', {});   // "kind:key" -> time of the last local change that still has to go up
  const own = {};                       // "kind:key" -> server time of our own last upload, so we don't download it back
  let state = session ? 'idle' : 'out', lastError = '', running = false, again = false, timer = null;
  const q = sel => document.querySelector(sel);

  async function api(path, opts = {}, auth = true) {
    const headers = { apikey: SB_KEY, 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (auth) headers.Authorization = 'Bearer ' + session.access_token;
    const r = await fetch(SB_URL + path, { ...opts, headers });
    const text = await r.text();
    let body = null; try { body = text ? JSON.parse(text) : null; } catch {}
    if (!r.ok) {
      const e = new Error((body && (body.msg || body.message || body.error_description || body.error)) || r.statusText || 'error');
      e.status = r.status; e.code = body && (body.error_code || body.code);
      throw e;
    }
    return body;
  }
  function setSession(d) {
    session = { access_token: d.access_token, refresh_token: d.refresh_token, expires_at: Date.now() + d.expires_in * 1000,
      user: { id: d.user.id, email: d.user.email } };
    ls.set('tj-session', session);
  }
  function dropSession() { session = null; ls.del('tj-session'); setState('out'); }
  async function ensureFresh() {
    if (session.expires_at - Date.now() > 90000) return;
    try {
      setSession(await api('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: JSON.stringify({ refresh_token: session.refresh_token }) }, false));
    } catch (e) {
      if (e.status >= 400 && e.status < 500) dropSession(); // the sign-in is no longer valid; a network error keeps it
      throw e;
    }
  }
  async function signIn(email, password, isNew) {
    const d = await api(isNew ? '/auth/v1/signup' : '/auth/v1/token?grant_type=password',
      { method: 'POST', body: JSON.stringify({ email, password }) }, false);
    if (!d || !d.access_token) throw Object.assign(new Error('confirm'), { code: 'needs_confirm' });
    setSession(d); setState('idle');
    return run();
  }

  const save = () => ls.set('tj-dirty', dirty);
  function mark(kind, key) { dirty[kind + ':' + key] = Date.now(); save(); kick(1500); }
  function kick(ms = 0) { clearTimeout(timer); timer = setTimeout(run, ms); }
  const split = k => { const i = k.indexOf(':'); return [k.slice(0, i), k.slice(i + 1)]; };
  const localGet = (kind, key) => kind === 'settings' ? Promise.resolve(S) : store(STORE[kind], 'readonly', s => s.get(key));

  // First sign-in on this device: what is already in the account wins; local records the account lacks go up.
  async function firstMerge() {
    const remote = new Set((await api('/rest/v1/journal?select=kind,key&limit=100000')).map(m => m.kind + ':' + m.key));
    dirty = {};
    for (const t of await store('trades', 'readonly', s => s.getAll())) if (!remote.has('trade:' + t.id)) dirty['trade:' + t.id] = Date.now();
    for (const d of await store('days', 'readonly', s => s.getAll())) if (!remote.has('day:' + d.date)) dirty['day:' + d.date] = Date.now();
    if (!remote.has('settings:main')) dirty['settings:main'] = Date.now();
    save(); ls.del('tj-cursor'); ls.set('tj-user', session.user.id);
  }
  async function push() {
    for (const k of Object.keys(dirty)) {
      const stamp = dirty[k], [kind, key] = split(k);
      const data = (await localGet(kind, key)) || null;
      const out = await api('/rest/v1/journal?on_conflict=user_id,kind,key&select=updated_at', { method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify({ user_id: session.user.id, kind, key, data, deleted: data == null }) });
      if (out && out[0]) own[k] = out[0].updated_at;
      if (dirty[k] === stamp) { delete dirty[k]; save(); } // changed again meanwhile -> stays for the next round
    }
  }
  async function apply(row) {
    const k = row.kind + ':' + row.key;
    if (k in dirty) return false;
    if (row.kind === 'settings') {
      if (!row.data) return false;
      S = { ...DEFAULTS, ...row.data };
      try { localStorage.setItem('tj-settings', JSON.stringify(S)); } catch {}
    } else if (STORE[row.kind]) {
      if (row.deleted || !row.data) await store(STORE[row.kind], 'readwrite', s => s.delete(row.key));
      else await store(STORE[row.kind], 'readwrite', s => s.put(row.data));
    } else return false;
    return true;
  }
  async function pull() {
    const changed = new Set();
    let cursor = ls.get('tj-cursor', null);
    for (;;) {
      const meta = await api('/rest/v1/journal?select=kind,key,deleted,updated_at&order=updated_at.asc&limit=500'
        + (cursor ? '&updated_at=gt.' + encodeURIComponent(cursor) : ''));
      if (!meta.length) break;
      const want = meta.filter(m => !((m.kind + ':' + m.key) in dirty) && own[m.kind + ':' + m.key] !== m.updated_at);
      for (const m of want.filter(m => m.deleted)) if (await apply({ ...m, data: null })) changed.add(m.kind + ':' + m.key);
      for (const kind of new Set(want.map(m => m.kind))) {
        const keys = want.filter(m => m.kind === kind && !m.deleted).map(m => m.key);
        for (let i = 0; i < keys.length; i += 6) { // a few at a time: rows carry screenshots
          const list = keys.slice(i, i + 6).map(k => '"' + k.replace(/"/g, '') + '"').join(',');
          const rows = await api(`/rest/v1/journal?select=kind,key,data,deleted&kind=eq.${kind}&key=in.(${encodeURIComponent(list)})`);
          for (const row of rows) if (await apply(row)) changed.add(row.kind + ':' + row.key);
        }
      }
      cursor = meta[meta.length - 1].updated_at; ls.set('tj-cursor', cursor);
      if (meta.length < 500) break;
    }
    return changed;
  }
  async function afterPull(changed) {
    await refresh();
    if (changed.has('settings:main')) {
      for (const k of Object.keys(DEFAULTS)) { const i = q('#s-' + k); if (i) i.value = S[k] ?? ''; }
      render();
    }
    const a = document.activeElement;
    const typing = a && /INPUT|TEXTAREA|SELECT/.test(a.tagName) && a.closest('#view-pre, #view-rules');
    if (changed.has('day:' + curDate()) && !typing) loadDayForms();
  }
  async function run() {
    if (!session) return;
    if (running) { again = true; return; }
    running = true; setState('syncing');
    try {
      await ensureFresh();
      if (ls.get('tj-user') !== session.user.id) await firstMerge();
      await push();
      const changed = await pull();
      ls.set('tj-last', Date.now()); lastError = '';
      setState('ok');
      if (changed.size) await afterPull(changed);
    } catch (e) {
      if (session) { lastError = e.message || String(e); setState(e.status ? 'error' : 'offline'); }
    } finally {
      running = false;
      if (again) { again = false; kick(0); }
    }
  }

  /* ----- the button in the side menu and the account window ----- */
  const hhmm = ms => new Date(ms).toTimeString().slice(0, 5);
  function setState(s) {
    state = s;
    const btn = q('#sync-btn'); if (!btn) return;
    const last = ls.get('tj-last', 0), waiting = Object.keys(dirty).length;
    const text = { out: 'כניסה לסנכרון', idle: 'מחובר', syncing: 'מסנכרן…', ok: 'מסונכרן · ' + hhmm(last || Date.now()),
      offline: 'אין חיבור. יסתנכרן אחר כך', error: 'שגיאת סנכרון' }[s];
    btn.dataset.state = s; q('#sync-text').textContent = text;
    q('#auth-out').hidden = !!session; q('#auth-in').hidden = !session;
    if (session) {
      q('#auth-email').textContent = session.user.email;
      q('#auth-status').textContent = s === 'error' ? 'הסנכרון נכשל: ' + lastError
        : s === 'offline' ? `אין חיבור לאינטרנט. ${waiting} שינויים מחכים, ויעלו כשהחיבור יחזור.`
        : s === 'syncing' ? 'מסנכרן עכשיו…'
        : last ? `סונכרן לאחרונה ב־${hhmm(last)}. כל שינוי עולה לבד תוך כמה שניות.` : 'מחובר.';
    }
  }
  const MSG = { invalid_credentials: 'האימייל או הסיסמה לא נכונים.', user_already_exists: 'כבר יש משתמש עם האימייל הזה. לחץ על "כניסה".',
    weak_password: 'הסיסמה קצרה מדי. צריך לפחות 8 תווים.', signup_disabled: 'ההרשמה סגורה. אם כבר נרשמת, לחץ על "כניסה".',
    email_address_invalid: 'כתובת האימייל לא תקינה.', needs_confirm: 'נשלח אליך אימייל לאישור. אשר אותו ואז לחץ על "כניסה".',
    over_request_rate_limit: 'יותר מדי ניסיונות. חכה דקה ונסה שוב.' };
  function start() {
    const dlg = q('#auth'), form = q('#auth-form'), err = q('#auth-err');
    const go = async isNew => {
      if (!form.reportValidity()) return;
      err.hidden = true;
      const buttons = [...form.querySelectorAll('#auth-out button')]; buttons.forEach(b => { b.disabled = true; });
      try { await signIn(form.elements.email.value.trim(), form.elements.password.value, isNew); form.elements.password.value = ''; }
      catch (e) { err.textContent = MSG[e.code] || (e.status ? 'לא הצלחתי להתחבר: ' + e.message : 'אין חיבור לאינטרנט. נסה שוב.'); err.hidden = false; }
      finally { buttons.forEach(b => { b.disabled = false; }); }
    };
    q('#sync-btn').onclick = () => { setState(state); dlg.showModal(); if (session) kick(0); };
    form.addEventListener('submit', e => { e.preventDefault(); go(false); });
    q('#auth-signup').onclick = () => go(true);
    q('#auth-now').onclick = () => kick(0);
    q('#auth-signout').onclick = () => { if (confirm('לצאת מהחשבון במכשיר הזה? הנתונים נשארים כאן, ורק הסנכרון נעצר.')) dropSession(); };
    form.querySelectorAll('.auth-close').forEach(b => { b.onclick = () => dlg.close(); });
    addEventListener('online', () => kick(0));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(0); });
    setInterval(() => { if (!document.hidden) kick(0); }, 60000);
    setState(state);
    kick(0);
  }
  return { mark, start, run, signIn, get session() { return session; } };
})();
