/* Dropbox: conexión sin servidor (OAuth PKCE), cola de subida, limpieza posterior y historial liviano */
'use strict';
const dbxHex = buf => Array.from(new Uint8Array(buf), x => x.toString(16).padStart(2, '0')).join('');
/* Hash de contenido de Dropbox: SHA-256 de los SHA-256 de cada bloque de 4 MB. Sirve para comprobar que llegó idéntico. */
async function dropboxHash(blob) {
  const buf = await blob.arrayBuffer(), B = 4 * 1024 * 1024, parts = [];
  for (let o = 0; o < buf.byteLength || !parts.length; o += B) parts.push(new Uint8Array(await crypto.subtle.digest('SHA-256', buf.slice(o, o + B))));
  const joined = new Uint8Array(parts.length * 32);
  parts.forEach((p, i) => joined.set(p, i * 32));
  return dbxHex(await crypto.subtle.digest('SHA-256', joined));
}

/* Historial liviano: solo fecha, edificio y la carpeta de Dropbox de cada inspección ya subida */
const Hist = {
  list: async () => (await DB.get('meta', 'history'))?.list || [],
  async add(e) { await DB.put('meta', { id: 'history', list: [...(await Hist.list()).filter(x => x.id !== e.id), e] }); },
  async del(id) { await DB.put('meta', { id: 'history', list: (await Hist.list()).filter(x => x.id !== id) }); }
};

const Dbx = {
  redirect: () => location.origin + location.pathname.replace(/index\.html$/, ''),
  get key() { return localStorage.getItem('dbxKey') || ''; },
  get connected() { return !!localStorage.getItem('dbxRefresh'); },
  /* Enlace a una carpeta en Dropbox web (se abre con la sesión del propio usuario; no crea enlaces públicos).
     Si la app de Dropbox es de tipo "App folder", el prefijo (ej. /Apps/MiApp) se configura en Dropbox > ajustes. */
  webLink(folder) {
    let pre = (localStorage.getItem('dbxWebPrefix') || '').trim().replace(/^\/*/, '/').replace(/\/+$/, '');
    if (pre === '/') pre = '';
    return 'https://www.dropbox.com/home' + pre + folder.split('/').map(encodeURIComponent).join('/');
  },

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

  /* Sube un archivo y comprueba que Dropbox lo recibió completo (tamaño y hash); si no, falla y se reintenta */
  async upload(path, blob, access) {
    const arg = JSON.stringify({ path, mode: 'overwrite', mute: true }).replace(/[\u007f-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    const r = await fetch('https://content.dropboxapi.com/2/files/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + access, 'Dropbox-API-Arg': arg, 'Content-Type': 'application/octet-stream' }, body: blob });
    if (!r.ok) throw new Error('No se pudo subir ' + path + ' (' + r.status + ') ' + (await r.text()).slice(0, 120));
    const meta = await r.json();
    if (meta.size !== blob.size || (meta.content_hash && meta.content_hash !== await dropboxHash(blob))) throw new Error('Dropbox recibió incompleto ' + path + '; se reintentará');
  },

  /* Inspecciones generadas cuyos archivos ya subieron todos: se borran fotos y datos pesados del equipo
     y queda solo una línea en el historial con el enlace a su carpeta. */
  async sweep() {
    for (const insp of await DB.all('insp')) {
      if (!insp.generated) continue;
      const pending = async () => (await DB.all('outbox')).some(f => f.inspId === insp.id);
      if (await pending()) continue;
      const cur = await DB.get('insp', insp.id);              /* se relee por si se volvió a generar mientras tanto */
      if (!cur?.generated || await pending()) continue;
      await Hist.add({ id: cur.id, userId: cur.userId, date: cur.created, uploaded: Date.now(), building: cur.title || 'Sin nombre de edificio', norma: cur.generated.form, folder: cur.generated.folder });
      for (const id of inspPhotos(cur)) await DB.del('photos', id);
      await DB.del('insp', cur.id);
      document.dispatchEvent(new CustomEvent('inspdone', { detail: cur.id }));
    }
  },

  busy: false,
  async flush() {
    if (Dbx.busy || !Dbx.connected || !navigator.onLine) return;
    Dbx.busy = true;
    try {
      const queue = await DB.all('outbox');
      if (queue.length) {
        const access = (await Dbx.token({ grant_type: 'refresh_token', refresh_token: localStorage.getItem('dbxRefresh') })).access_token;
        for (const f of queue) {
          await Dbx.upload(f.id, f.blob, access);
          await DB.del('outbox', f.id);
        }
        toast('Todo subido a Dropbox ✔');
      }
    } catch (e) {
      toast(e.message);
    }
    try { await Dbx.sweep(); } catch (e) { console.error(e); }
    Dbx.busy = false;
    document.dispatchEvent(new Event('queue'));
  }
};
