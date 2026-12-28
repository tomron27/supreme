'use strict';
(function () {
  const params = new URLSearchParams(location.search);
  const clientId = params.get('client_id') || '';
  const redirectUri = params.get('redirect_uri') || '';
  const state = params.get('state');
  const challenge = params.get('code_challenge') || '';
  const method = params.get('code_challenge_method') || '';
  const resource = params.get('resource');
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const $ = id => document.getElementById(id);
  const status = (text, bad) => { const el = $('status'); el.textContent = text; el.className = bad ? 'status error' : 'status'; };

  // Nothing is redirected until the client and its redirect URI are both valid,
  // so a malformed link can never send the browser somewhere unexpected.
  function fail(text) {
    $('consent').hidden = true;
    $('signin').hidden = true;
    $('intro').textContent = 'הבקשה לא תקינה.';
    status(text, true);
  }
  if (!uuid.test(clientId) || !redirectUri || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge) || method !== 'S256' || params.get('response_type') !== 'code') {
    return fail('חסרים פרמטרים או שהבקשה לא נתמכת. אפשר לסגור את החלון ולנסות שוב מהסוכן.');
  }

  // Set only after the server confirms this client registered this redirect URI.
  // Until then no button may navigate anywhere, or a crafted link could use the
  // cancel button as an open redirect.
  let approvedRedirect = false;
  function redirect(extra) {
    if (!approvedRedirect) return;
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(extra)) if (value !== undefined && value !== null) url.searchParams.set(key, value);
    location.replace(url.href);
  }
  $('deny').addEventListener('click', event => {
    event.preventDefault();
    if (!approvedRedirect) { status('הבקשה עדיין נבדקת. אפשר לסגור את החלון.', true); return; }
    redirect({ error: 'access_denied', state });
  });

  function session(configUrl) {
    // Only this project's session counts: the browser may hold sessions for
    // other Supabase projects, and approving with one of those would be wrong.
    const ref = (() => { try { return new URL(configUrl).hostname.split('.')[0]; } catch { return ''; } })();
    const expected = ref ? `sb-${ref}-auth-token` : '';
    try {
      for (const key of Object.keys(localStorage)) {
        if (!/^sb-.*-auth-token$/.test(key) || (expected && key !== expected)) continue;
        const value = JSON.parse(localStorage.getItem(key) || 'null');
        if (value && typeof value.access_token === 'string' && (!value.expires_at || value.expires_at * 1000 > Date.now() + 30000)) return value;
      }
    } catch { /* Treat unreadable storage as signed out. */ }
    return null;
  }

  (async () => {
    let config;
    try {
      const response = await fetch('/api/oauth/config', { headers: { accept: 'application/json' } });
      if (!response.ok) throw new Error('config');
      config = await response.json();
    } catch { return fail('החיבור לשרת לא זמין כרגע. נסו שוב בעוד רגע.'); }

    let info;
    try {
      const query = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri });
      const response = await fetch('/api/oauth/client?' + query, { headers: { accept: 'application/json' } });
      if (response.status === 404) return fail('האפליקציה שמבקשת גישה אינה מוכרת. אפשר לסגור את החלון.');
      if (!response.ok) throw new Error('client');
      info = await response.json();
    } catch { return fail('לא הצלחתי לבדוק מי מבקש גישה. נסו שוב בעוד רגע.'); }
    approvedRedirect = true;
    const name = typeof info.client_name === 'string' && info.client_name ? info.client_name : 'סוכן';
    $('intro').innerHTML = '';
    const lead = document.createElement('span');
    lead.append(document.createTextNode('‏'));
    const strong = document.createElement('strong');
    strong.textContent = name;
    lead.append(strong, document.createTextNode(' מבקש גישה לרשימת קניות שלך בסוּפְּרִים.'));
    $('intro').append(lead);
    // A client names itself at registration, so the name alone proves nothing.
    // The host the answer goes back to is the part a person can actually check.
    try {
      const host = document.createElement('p');
      host.className = 'hint';
      host.dir = 'ltr';
      host.textContent = '\u21a9 ' + new URL(redirectUri).host;
      $('intro').after(host);
    } catch { /* The address was validated already; nothing to show otherwise. */ }

    const current = session(config.url);
    if (!current) {
      $('back-link').href = location.href;
      $('signin').hidden = false;
      status('');
      return;
    }

    async function rpc(fn, body) {
      const response = await fetch(config.url + '/rest/v1/rpc/' + fn, {
        method: 'POST',
        headers: { apikey: config.key, authorization: 'Bearer ' + current.access_token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(text || response.statusText);
      return text ? JSON.parse(text) : null;
    }

    let lists = [];
    try { lists = await rpc('grocery_list_directory', {}); } catch { lists = []; }
    if (!Array.isArray(lists)) lists = [];
    const usable = lists.filter(list => list && typeof list.id === 'string' && (list.role === 'owner' || list.role === 'editor'));
    const select = $('list');
    select.innerHTML = '';
    for (const list of usable) {
      const option = document.createElement('option');
      option.value = list.id;
      option.textContent = typeof list.name === 'string' && list.name ? list.name : 'רשימה';
      select.append(option);
    }
    if (!usable.length) {
      $('consent').hidden = true;
      return status('אין רשימה שאת/ה יכול/ה לשתף עם סוכן. צריך להיות בעלים או עורך של הרשימה.', true);
    }

    // Come with the list the person was looking at when they copied the address:
    // an explicit list parameter if a client forwarded one, otherwise the list
    // the app itself has open in this browser.
    const remembered = (() => {
      try {
        const userId = current.user && current.user.id;
        return userId ? localStorage.getItem(`supreme:lists:v1:${userId}:selected`) || '' : '';
      } catch { return ''; }
    })();
    const wanted = params.get('list') || remembered;
    if (wanted && usable.some(list => list.id === wanted)) select.value = wanted;

    $('consent').hidden = false;
    $('consent').addEventListener('submit', async event => {
      event.preventDefault();
      const button = $('approve');
      button.disabled = true;
      status('מאשר…');
      try {
        const role = document.querySelector('input[name="role"]:checked');
        const code = await rpc('supreme_mcp_approve', {
          p_client: clientId, p_redirect: redirectUri, p_list: select.value,
          p_role: role ? role.value : 'editor', p_challenge: challenge, p_resource: resource || null,
        });
        if (typeof code !== 'string' || !/^[0-9a-f]{64}$/.test(code)) throw new Error('code');
        redirect({ code, state });
      } catch {
        button.disabled = false;
        status('האישור לא עבר. נסו שוב, ואם זה חוזר כדאי לפתוח את הרשימה ולבדוק את ההרשאה.', true);
      }
    });
    status('');
  })();
})();
