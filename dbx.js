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

/* ============================================================
   Actualización MANUAL desde Dropbox: normas (JSON) y mantenedoras (Excel)
   Nunca se ejecuta sola: solo al pulsar el botón y confirmar el resumen.
   ============================================================ */
const SYNC_FIELD_TYPES = ['text', 'date', 'time', 'list'];
const SYNC_MANT_NAMES = { nombre: 'Mantenedor', registro: 'N° Registro', direccion: 'Dirección', rut: 'RUT' };
const canon = o => Array.isArray(o) ? '[' + o.map(canon).join(',') + ']'
  : o && typeof o === 'object' ? '{' + Object.keys(o).sort().map(k => JSON.stringify(k) + ':' + canon(o[k])).join(',') + '}' : JSON.stringify(o) ?? 'null';
const sha = async data => dbxHex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data));
/* Huella de una norma ya cargada (incluye el Word de la plantilla): sirve para saber si cambió */
async function formDigest(f) {
  const { template, ...rest } = f;
  return sha(canon(rest) + '|' + (template ? await sha(template) : ''));
}
const fmtDate = t => t ? new Date(t).toLocaleString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : 'nunca';

const Sync = {
  busy: false,
  /* ---- Rutas configurables (carpeta de normas, archivo Excel, nombre de hoja) ---- */
  get pathNormas() { return Sync.clean(localStorage.getItem('dbxPathNormas')); },
  get pathMant() { return Sync.clean(localStorage.getItem('dbxPathMant')); },
  get sheetMant() { return (localStorage.getItem('dbxMantSheet') || '').trim(); },
  clean(p) { p = (p || '').trim().replace(/\\/g, '/').replace(/\/+/g, '/'); return p ? ('/' + p.replace(/^\/|\/$/g, '')) : null; },

  /* ---- Estado guardado en el teléfono: última sincronización, huellas y respaldos ---- */
  async info() { return (await DB.get('meta', 'syncInfo')) || { id: 'syncInfo', normas: {}, mant: {}, files: {} }; },
  async setInfo(fn) { const i = await Sync.info(); fn(i); await DB.put('meta', i); return i; },
  /* Normas editadas en este teléfono después de la última sincronización (se perderían al reemplazar) */
  async editedLocally() {
    const info = await Sync.info(), out = [];
    for (const rec of Object.values(info.files || {})) {
      const f = await DB.get('forms', rec.formId);
      if (f && rec.digest && await formDigest(f) !== rec.digest) out.push(f.name);
    }
    return out;
  },

  /* ---- Dropbox ---- */
  arg: o => JSON.stringify(o).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')),
  friendly(status, text) {
    if (/not_found/.test(text)) return 'No existe esa ruta en Dropbox. Revisa la ruta configurada.';
    if (/not_file/.test(text)) return 'La ruta del Excel apunta a una carpeta, no a un archivo.';
    if (/not_folder/.test(text)) return 'La ruta de normas apunta a un archivo, no a una carpeta.';
    if (status === 401) return 'Dropbox rechazó la sesión. Vuelve a conectar Dropbox.';
    if (status === 429) return 'Dropbox pide esperar un momento. Reintenta en un minuto.';
    return 'Dropbox respondió ' + status + ': ' + text.slice(0, 120);
  },
  async access() { return (await Dbx.token({ grant_type: 'refresh_token', refresh_token: localStorage.getItem('dbxRefresh') })).access_token; },
  async rpc(access, ep, body) {
    const r = await fetch('https://api.dropboxapi.com/2/' + ep, { method: 'POST', headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(Sync.friendly(r.status, await r.text()));
    return r.json();
  },
  /* Descarga el archivo exacto cuyos metadatos se consultaron y comprueba tamaño y hash */
  async download(access, meta) {
    const r = await fetch('https://content.dropboxapi.com/2/files/download', { method: 'POST', headers: { Authorization: 'Bearer ' + access, 'Dropbox-API-Arg': Sync.arg({ path: meta.id }) } });
    if (!r.ok) throw new Error(Sync.friendly(r.status, await r.text()));
    const blob = await r.blob();
    if (blob.size !== meta.size || (meta.content_hash && meta.content_hash !== await dropboxHash(blob))) throw new Error('La descarga llegó incompleta o el archivo cambió mientras se bajaba. Reintenta.');
    return blob;
  },

  /* ---- Validación de una norma (JSON) ---- */
  checkForm(o) {
    const isO = x => x && typeof x === 'object' && !Array.isArray(x), S = x => typeof x === 'string';
    if (!isO(o)) return 'no es un objeto de norma';
    if (!S(o.id) || !o.id.trim()) return 'falta “id”';
    if (!S(o.name) || !o.name.trim()) return 'falta “name”';
    if (!Array.isArray(o.sections)) return 'falta la lista “sections”';
    const secIds = new Set(), itemIds = new Set();
    for (const [i, s] of o.sections.entries()) {
      if (!isO(s) || !S(s.id) || !s.id || !S(s.name) || !Array.isArray(s.items)) return `la sección ${i + 1} está incompleta (id, name, items)`;
      if (secIds.has(s.id)) return `id de sección repetido: ${s.id}`; secIds.add(s.id);
      for (const it of s.items) {
        if (!isO(it) || !S(it.id) || !it.id || !S(it.code) || !S(it.text)) return `una pregunta de “${s.name}” está incompleta (id, code, text)`;
        if (itemIds.has(it.id)) return `id de pregunta repetido: ${it.id}`; itemIds.add(it.id);
        if (it.opts !== undefined && (!Array.isArray(it.opts) || it.opts.some(v => !['SI', 'NO', 'N/A'].includes(v)))) return `opciones de respuesta inválidas en ${it.code}`;
      }
    }
    if (o.fields !== undefined) {
      if (!Array.isArray(o.fields)) return '“fields” no es una lista';
      const ids = new Set();
      for (const f of o.fields) {
        if (!isO(f) || !S(f.id) || !f.id || !S(f.label)) return 'un punto común no tiene id o label';
        if (!SYNC_FIELD_TYPES.includes(f.type)) return `tipo de campo no válido en “${f.id}”: ${f.type}`;
        if (f.options !== undefined && !Array.isArray(f.options)) return `“options” inválido en “${f.id}”`;
        if (ids.has(f.id)) return `punto común repetido: ${f.id}`; ids.add(f.id);
      }
    }
    if (o.fixed !== undefined && (!Array.isArray(o.fixed) || o.fixed.some(x => !S(x)))) return '“fixed” debe ser una lista de textos';
    if (o.template !== undefined && o.template !== null) {
      if (!S(o.template) || !/^[A-Za-z0-9+/=\s]*$/.test(o.template) || !o.template.startsWith('UEsD')) return 'la plantilla Word (“template”) está dañada';
    }
    return '';
  },
  /* Misma preparación que “Importar configuración”, pero sin tocar nada en la base todavía */
  buildForm(o) {
    const f = JSON.parse(JSON.stringify(o));
    delete f.mantenedoras;                                   /* las mantenedoras vienen del Excel */
    f.template = f.template ? fromB64(f.template) : undefined;
    if (f.template === undefined) delete f.template;
    orderForm(f); ensureCommonFields(f);
    return f;
  },

  /* ---- Validación y lectura del Excel de mantenedoras ---- */
  parseMant(buf, sheetName) {
    let wb;
    try { wb = XLSX.read(buf, { type: 'array' }); } catch { throw new Error('El Excel de Dropbox no se pudo leer (¿está dañado?).'); }
    if (!wb.SheetNames.length) throw new Error('El Excel no tiene hojas.');
    let sheet = wb.SheetNames[0];
    if (sheetName) {
      sheet = wb.SheetNames.find(n => norm(n) === norm(sheetName));
      if (!sheet) throw new Error(`No existe la hoja “${sheetName}”. Hojas del archivo: ${wb.SheetNames.join(', ')}.`);
    }
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, raw: false, defval: '' });
    const h = rows.findIndex(r => r.some(c => MANT_COLS.nombre.test(norm(c))) && r.some(c => MANT_COLS.rut.test(norm(c))));
    if (h < 0) throw new Error('No encontré los encabezados “Mantenedor” y “RUT” en la hoja “' + sheet + '”.');
    const col = {};
    for (const k in MANT_COLS) col[k] = rows[h].findIndex(c => MANT_COLS[k].test(norm(c)));
    const missing = Object.keys(col).filter(k => col[k] < 0).map(k => SYNC_MANT_NAMES[k]);
    if (missing.length) throw new Error('Faltan columnas en el Excel: ' + missing.join(', ') + '. No se aplicó nada.');
    const list = rows.slice(h + 1).map(r => Object.fromEntries(Object.keys(col).map(k => [k, String(r[col[k]] ?? '').trim()]))).filter(m => m.nombre);
    if (!list.length) throw new Error('El Excel no tiene empresas bajo los encabezados.');
    const warnings = [], ruts = list.map(m => norm(m.rut).replace(/ /g, '')).filter(Boolean);
    if (ruts.length !== new Set(ruts).size) warnings.push('Hay RUT repetidos en el Excel.');
    const sinRut = list.filter(m => !m.rut).length;
    if (sinRut) warnings.push(`${sinRut} empresa(s) sin RUT.`);
    return { list: list.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')), sheet, warnings };
  },
  diffMant(oldL, newL) {
    const key = m => norm(m.rut).replace(/ /g, '') || norm(m.nombre), old = new Map(oldL.map(m => [key(m), m])), cur = new Map(newL.map(m => [key(m), m]));
    let added = 0, changed = 0, same = 0;
    for (const [k, m] of cur) { const o = old.get(k); if (!o) added++; else if (['nombre', 'registro', 'direccion', 'rut'].some(f => (o[f] || '') !== (m[f] || ''))) changed++; else same++; }
    return { added, removed: [...old.keys()].filter(k => !cur.has(k)).length, changed, same };
  },

  /* ---- 1) Consultar y preparar (no cambia nada en el teléfono) ---- */
  async prepare(kinds, say = () => {}) {
    const access = await Sync.access(), out = { at: Date.now() };
    if (kinds.includes('normas')) out.normas = await Sync.prepareNormas(access, say).catch(e => ({ error: e.message }));
    if (kinds.includes('mant')) out.mant = await Sync.prepareMant(access, say).catch(e => ({ error: e.message }));
    return out;
  },
  async prepareNormas(access, say) {
    const folder = Sync.pathNormas;
    if (!folder) throw new Error('Configura la carpeta de las normas en Dropbox (ej. /Maestros/Normas).');
    say('Consultando carpeta de normas…');
    let res = await Sync.rpc(access, 'files/list_folder', { path: folder, recursive: false, limit: 200 });
    const entries = [...res.entries];
    while (res.has_more) { res = await Sync.rpc(access, 'files/list_folder/continue', { cursor: res.cursor }); entries.push(...res.entries); }
    const files = entries.filter(e => e['.tag'] === 'file' && /\.json$/i.test(e.name));
    if (!files.length) throw new Error('No hay archivos .json en esa carpeta de Dropbox.');
    const info = await Sync.info(), local = await DB.all('forms'), drafts = (await DB.all('insp')).filter(i => !i.generated);
    const items = [], errors = [], seen = new Map();
    for (const [n, meta] of files.entries()) {
      say(`Revisando norma ${n + 1} de ${files.length}: ${meta.name}`);
      try {
        const rec = info.files?.[meta.id], loc = rec && local.find(x => x.id === rec.formId);
        if (rec && loc && rec.rev === meta.rev && await formDigest(loc) === rec.digest) { items.push({ file: meta.name, meta, form: loc, state: 'igual', cached: true }); continue; }   /* sin cambios, no se descarga */
        const blob = await Sync.download(access, meta);
        let o; try { o = JSON.parse(await blob.text()); } catch { throw new Error('el archivo JSON está dañado'); }
        const err = Sync.checkForm(o); if (err) throw new Error(err);
        if (seen.has(o.id)) throw new Error(`tiene el mismo id que ${seen.get(o.id)}`);
        seen.set(o.id, meta.name);
        items.push({ file: meta.name, meta, form: Sync.buildForm(o) });
      } catch (e) { errors.push(`${meta.name}: ${e.message}`); }
    }
    if (errors.length) return { errors, folder };           /* un archivo dañado detiene TODA la actualización de normas */
    for (const it of items) {
      if (it.cached) continue;
      const loc = local.find(x => x.id === it.form.id);
      it.local = loc ? { sections: loc.sections.length, items: loc.sections.reduce((n, s) => n + s.items.length, 0), fields: (loc.fields || []).length, template: !!loc.template } : null;
      it.state = !loc ? 'nueva' : await formDigest(loc) === await formDigest(it.form) ? 'igual' : 'cambia';
      const rec = info.files?.[it.meta.id];
      it.editedLocally = !!(loc && it.state === 'cambia' && rec?.digest && rec.digest !== await formDigest(loc));
      it.drafts = loc ? drafts.filter(i => i.formId === loc.id).length : 0;
      it.skip = it.state === 'cambia' && it.drafts > 0;      /* no se pisan normas con inspecciones en curso */
    }
    return { items, folder, newest: Math.max(...files.map(f => Date.parse(f.server_modified) || 0)) };
  },
  async prepareMant(access, say) {
    const path = Sync.pathMant;
    if (!path) throw new Error('Configura la ruta del Excel de mantenedoras en Dropbox (ej. /Maestros/mantenedoras.xlsx).');
    say('Consultando Excel de mantenedoras…');
    const meta = await Sync.rpc(access, 'files/get_metadata', { path });
    if (meta['.tag'] !== 'file') throw new Error('La ruta del Excel apunta a una carpeta, no a un archivo.');
    if (!/\.xlsx?$/i.test(meta.name)) throw new Error('El archivo no es .xlsx ni .xls.');
    const info = await Sync.info(), localDigest = await sha(canon(Mant.list));
    const base = { meta, modified: Date.parse(meta.server_modified) || 0, local: Mant.list.length };
    if (info.mant?.rev === meta.rev && info.mant.digest === localDigest) return { ...base, same: true, cached: true, sheet: info.mant.sheet, count: Mant.list.length, diff: { added: 0, removed: 0, changed: 0, same: Mant.list.length } };
    say('Descargando y validando el Excel…');
    const { list, sheet, warnings } = Sync.parseMant(await (await Sync.download(access, meta)).arrayBuffer(), Sync.sheetMant);
    const diff = Sync.diffMant(Mant.list, list), same = !diff.added && !diff.removed && !diff.changed;
    return { ...base, list, sheet, warnings, diff, same, count: list.length, editedLocally: !!(info.mant?.digest && info.mant.digest !== localDigest) };
  },

  /* ---- 2) Aplicar (tras confirmar): respaldo primero, y si algo falla se restaura ---- */
  async apply(plan) {
    const msgs = [];
    if (plan.normas && !plan.normas.error && !plan.normas.errors) msgs.push(await Sync.applyNormas(plan.normas));
    if (plan.mant && !plan.mant.error) msgs.push(await Sync.applyMant(plan.mant));
    return msgs;
  },
  async applyNormas(p) {
    const drafts = (await DB.all('insp')).filter(i => !i.generated);   /* se vuelve a mirar: pudo iniciarse una inspección mientras se leía el resumen */
    const todo = p.items.filter(it => it.state !== 'igual' && !(it.state === 'cambia' && drafts.some(i => i.formId === it.form.id)));
    const skipped = p.items.filter(it => it.state === 'cambia' && drafts.some(i => i.formId === it.form.id)).length;
    if (todo.length) {
      const prev = {};
      for (const it of todo) prev[it.form.id] = (await DB.get('forms', it.form.id)) || null;
      await DB.put('meta', { id: 'backup-normas', at: Date.now(), prev });
      if (!(await DB.get('meta', 'backup-normas'))) throw new Error('No se pudo guardar el respaldo; no se cambió nada.');
      try { for (const it of todo) await DB.put('forms', it.form); }
      catch (e) { await Sync.restoreNormas(true); throw new Error('Falló al guardar las normas; se restauró el respaldo. ' + e.message); }
    }
    const info = await Sync.info();
    for (const it of p.items) {
      if (it.state === 'cambia' && drafts.some(i => i.formId === it.form.id)) continue;
      const cur = await DB.get('forms', it.form.id);
      if (cur) info.files[it.meta.id] = { rev: it.meta.rev, formId: cur.id, digest: await formDigest(cur) };
    }
    info.normas = { at: Date.now(), newest: p.newest, applied: todo.length };
    await DB.put('meta', info);
    return `Normas: ${todo.filter(t => t.state === 'nueva').length} nuevas, ${todo.filter(t => t.state === 'cambia').length} reemplazadas, ${p.items.length - todo.length - skipped} sin cambios` + (skipped ? `, ${skipped} omitidas por tener inspecciones en curso` : '') + '.';
  },
  async applyMant(p) {
    if (!p.same) {
      await DB.put('meta', { id: 'backup-mant', at: Date.now(), list: Mant.list });
      if (!(await DB.get('meta', 'backup-mant'))) throw new Error('No se pudo guardar el respaldo; no se cambió nada.');
      try { await Mant.store(p.list); }
      catch (e) { await Sync.restoreMant(); throw new Error('Falló al guardar las mantenedoras; se restauró el respaldo. ' + e.message); }
    }
    const info = await Sync.info();
    info.mant = { at: Date.now(), rev: p.meta.rev, modified: p.modified, sheet: p.sheet, count: Mant.list.length, digest: await sha(canon(Mant.list)) };
    await DB.put('meta', info);
    return p.same ? 'Mantenedoras: ya estaban al día.' : `Mantenedoras: ${p.count} empresas (+${p.diff.added} nuevas, −${p.diff.removed} quitadas, ${p.diff.changed} modificadas).`;
  },

  /* ---- Rollback al respaldo previo ---- */
  async restoreRisk() {
    const b = await DB.get('meta', 'backup-normas');
    if (!b) return 0;
    const drafts = (await DB.all('insp')).filter(i => !i.generated);
    return drafts.filter(i => i.formId in b.prev).length;
  },
  async restoreNormas(silent) {
    const b = await DB.get('meta', 'backup-normas');
    if (!b) throw new Error('No hay respaldo de normas.');
    const insps = await DB.all('insp'), info = await Sync.info();
    for (const [id, f] of Object.entries(b.prev)) {
      if (f) await DB.put('forms', f);
      else if (!insps.some(i => i.formId === id)) await DB.del('forms', id);
      for (const k of Object.keys(info.files)) if (info.files[k].formId === id) delete info.files[k];   /* la próxima actualización vuelve a comparar */
    }
    await DB.put('meta', info);
    await DB.del('meta', 'backup-normas');
    return Object.keys(b.prev).length;
  },
  async restoreMant() {
    const b = await DB.get('meta', 'backup-mant');
    if (!b) throw new Error('No hay respaldo de mantenedoras.');
    await Mant.store(b.list);
    const info = await Sync.info(); info.mant = {}; await DB.put('meta', info);
    await DB.del('meta', 'backup-mant');
    return b.list.length;
  }
};
