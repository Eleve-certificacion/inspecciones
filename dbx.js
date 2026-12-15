/* Dropbox: conexión sin servidor (OAuth PKCE) y cola de subida */
'use strict';
const Dbx = {
  redirect: () => location.origin + location.pathname.replace(/index\.html$/, ''),
  get key() { return localStorage.getItem('dbxKey') || ''; },
  get connected() { return !!localStorage.getItem('dbxRefresh'); },

  async connect(appKey) {
    localStorage.setItem('dbxKey', appKey.trim());
    const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const verifier = b64(crypto.getRandomValues(new Uint8Array(48)));
    localStorage.setItem('dbxVerifier', verifier);
    const challenge = b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    location.href = 'https://www.dropbox.com/oauth2/authorize?' + new URLSearchParams({
      client_id: appKey.trim(), response_type: 'code', redirect_uri: Dbx.redirect(),
      code_challenge: challenge, code_challenge_method: 'S256', token_access_type: 'offline'
    });
  },
  async token(params) {
    const r = await fetch('https://api.dropboxapi.com/oauth2/token', { method: 'POST', body: new URLSearchParams(Object.assign({ client_id: Dbx.key }, params)) });
    if (!r.ok) throw new Error('Dropbox rechazó la conexión (' + r.status + '). Vuelve a conectar.');
    return r.json();
  },
  async finishLogin() {
    const code = new URLSearchParams(location.search).get('code');
    if (!code) return false;
    history.replaceState(null, '', Dbx.redirect());
    const t = await Dbx.token({ grant_type: 'authorization_code', code, redirect_uri: Dbx.redirect(), code_verifier: localStorage.getItem('dbxVerifier') });
    localStorage.setItem('dbxRefresh', t.refresh_token);
    return true;
  },
  disconnect() { localStorage.removeItem('dbxRefresh'); },

  async upload(path, blob, access) {
    const arg = JSON.stringify({ path, mode: 'overwrite', mute: true }).replace(/[\u007f-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    const r = await fetch('https://content.dropboxapi.com/2/files/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + access, 'Dropbox-API-Arg': arg, 'Content-Type': 'application/octet-stream' }, body: blob });
    if (!r.ok) throw new Error('No se pudo subir ' + path + ' (' + r.status + ') ' + (await r.text()).slice(0, 120));
  },

  busy: false,
  async flush() {
    if (Dbx.busy || !Dbx.connected || !navigator.onLine) return;
    Dbx.busy = true;
    try {
      const queue = await DB.all('outbox');
      if (!queue.length) return;
      const access = (await Dbx.token({ grant_type: 'refresh_token', refresh_token: localStorage.getItem('dbxRefresh') })).access_token;
      for (const f of queue) {
        await Dbx.upload(f.id, f.blob, access);
        await DB.del('outbox', f.id);
      }
      toast('Todo subido a Dropbox ✔');
    } catch (e) {
      toast(e.message);
    } finally {
      Dbx.busy = false;
      document.dispatchEvent(new Event('queue'));
    }
  }
};
