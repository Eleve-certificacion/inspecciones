/* Interfaz y almacenamiento local */
'use strict';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- Base de datos del equipo (IndexedDB) ---------- */
const DB = {
  db: null,
  open: () => new Promise((ok, no) => {
    const r = indexedDB.open('inspecciones', 2);
    r.onupgradeneeded = () => ['forms', 'insp', 'photos', 'outbox', 'meta'].forEach(s => { if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' }); });
    r.onblocked = () => alert('Cierra las otras pestañas de la app y vuelve a abrirla.');
    r.onsuccess = () => { DB.db = r.result; DB.db.onversionchange = () => DB.db.close(); ok(); };
    r.onerror = () => no(r.error);
  }),
  tx: (store, mode, fn) => new Promise((ok, no) => {
    const t = DB.db.transaction(store, mode), req = fn(t.objectStore(store));
    t.oncomplete = () => ok(req.result);
    t.onerror = t.onabort = () => no(t.error);
  }),
  get: (s, id) => DB.tx(s, 'readonly', o => o.get(id)),
  all: s => DB.tx(s, 'readonly', o => o.getAll()),
  put: (s, v) => DB.tx(s, 'readwrite', o => o.put(v)),
  del: (s, id) => DB.tx(s, 'readwrite', o => o.delete(id))
};
const photo = id => DB.get('photos', id);

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.className = 'show';
  clearTimeout(toast.t); toast.t = setTimeout(() => t.className = '', 3500);
}
function pick(accept, multiple, capture) {
  return new Promise(ok => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept; i.multiple = !!multiple;
    if (capture) i.capture = 'environment';
    i.onchange = () => ok(Array.from(i.files));
    i.click();
  });
}
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
async function savePhoto(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const s = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas');
  cv.width = Math.round(bmp.width * s); cv.height = Math.round(bmp.height * s);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  const blob = await new Promise(ok => cv.toBlob(ok, 'image/jpeg', 0.75));
  const p = { id: uid(), blob, w: cv.width, h: cv.height };
  await DB.put('photos', p);
  return p.id;
}

let view = { name: 'home' };
function go(v) { view = v; render().catch(showErr); window.scrollTo(0, 0); }
/* Si una pantalla falla, se avisa en vez de quedarse "sin hacer nada" */
function showErr(e) { console.error(e); toast(e instanceof ReferenceError && /Sync/.test(e.message) ? 'Falta subir la versión nueva de dbx.js al hosting (la app tiene una versión mezclada).' : 'Error: ' + e.message); }
window.addEventListener('unhandledrejection', e => showErr(e.reason || new Error('desconocido')));
async function render() {
  if (!Auth.user) return viewLogin();
  if (['config', 'settings', 'users', 'mant', 'sync'].includes(view.name) && !Auth.isAdmin()) view = { name: 'home' };
  await ({ home: viewHome, config: viewConfig, fill: viewFill, settings: viewSettings, users: viewUsers, mant: viewMant, sync: viewSync }[view.name])();
}
function header(title, back) {
  return `<header>${back ? '<button class="ghost" data-a="home">‹</button>' : ''}<h1>${esc(title)}</h1><span class="net">${navigator.onLine ? '● en línea' : '○ sin conexión'}</span></header>`;
}

/* ---------- Panel principal ---------- */
async function viewHome() {
  const admin = Auth.isAdmin(), users = Auth.users(), forms = await DB.all('forms'), queue = await DB.all('outbox');
  /* Las inspecciones anteriores a los usuarios no tienen dueño: quedan visibles hasta que alguien las abra */
  const insps = (await DB.all('insp')).filter(i => admin || !i.userId || i.userId === Auth.user.id).sort((a, b) => b.updated - a.updated);
  const owner = i => i.userId ? users.find(u => u.id === i.userId)?.name || 'usuario eliminado' : 'sin asignar';
  const hist = (await Hist.list()).filter(h => admin || !h.userId || h.userId === Auth.user.id).sort((a, b) => b.date - a.date);
  const sync = !queue.length ? 'Sin archivos pendientes' : `${queue.length} archivos pendientes` + (Dbx.connected ? ' · se suben al haber internet' : ' · guardados en este equipo');
  const q = (view.q || '').toLowerCase();
  $('#app').innerHTML = header('Formularios') + `<main>
  <div class="who"><span>👤 <b>${esc(Auth.user.name)}</b> · ${admin ? 'Administrador' : 'Inspector'}</span><button class="sec" data-a="logout">Salir</button></div>
  <p class="muted">${navigator.onLine ? 'En línea' : 'Sin conexión'} · ${sync}</p>
  <input type="search" id="q" placeholder="Buscar formulario..." value="${esc(view.q || '')}">
  ${admin ? `<div class="row"><button data-a="create">Crear +</button><button class="sec" data-a="importCfg">Importar configuración</button><button class="sec" data-a="settings">Dropbox</button></div>
  <div class="row"><button class="sec" data-a="users">Usuarios</button><button class="sec" data-a="mant">Mantenedoras</button></div>
  <div class="row"><button class="sec" data-a="sync">⟳ Actualizar desde Dropbox</button></div>` : ''}
  ${forms.filter(f => (admin || f.active) && f.name.toLowerCase().includes(q)).map(f => `<div class="card"><b>${esc(f.name)}</b> <span class="tag ${f.active ? 'on' : ''}">${f.active ? 'Activo' : 'Inactivo'}</span>
    <div class="muted">${f.sections.length} secciones · ${f.sections.reduce((n, s) => n + s.items.length, 0)} ítems · ${f.template ? 'plantilla ✔' : 'sin plantilla Word'}</div>
    <div class="row">${f.active ? `<button data-a="answer" data-id="${f.id}">Responder</button>` : ''}${admin ? `<button class="sec" data-a="config" data-id="${f.id}">Configurar</button>` : ''}</div></div>`).join('') || `<p class="muted">${admin ? 'No hay formularios. Usa “Importar configuración” o “Crear +”.' : 'No hay formularios activos. Pide al administrador que cargue la configuración.'}</p>`}
  ${insps.length ? '<h2>Inspecciones guardadas</h2>' : ''}
  ${insps.map(i => `<div class="card"><b>${esc(i.title || 'Sin nombre de edificio')}</b><div class="muted">${esc(forms.find(f => f.id === i.formId)?.name)} · ${new Date(i.updated).toLocaleString('es-CL')}${admin ? ' · ' + esc(owner(i)) : ''}</div>
    <div class="row"><button data-a="resume" data-id="${i.id}">Continuar</button>${admin ? `<button class="danger" data-a="delInsp" data-id="${i.id}">Borrar</button>` : ''}</div></div>`).join('')}
  ${hist.length ? '<h2>Ya subidas a Dropbox</h2><p class="muted">Las fotos y datos pesados se borraron de este equipo; quedan en Dropbox.</p>' : ''}
  ${hist.map(h => `<div class="card"><b>${esc(h.building)}</b><div class="muted">${new Date(h.date).toLocaleDateString('es-CL')} · ${esc(h.norma)}${admin ? ' · ' + esc(owner(h)) : ''}</div>
    <div class="row"><a class="btn" href="${esc(Dbx.webLink(h.folder))}" target="_blank" rel="noopener">Abrir carpeta en Dropbox</a>${admin ? `<button class="danger" data-a="histDel" data-id="${h.id}">Quitar</button>` : ''}</div></div>`).join('')}
  </main>`;
  $('#q').oninput = async e => { view.q = e.target.value; const pos = e.target.selectionStart; await viewHome(); $('#q').focus(); $('#q').setSelectionRange(pos, pos); };
}

/* ---------- Configurar formulario ---------- */
async function importExcels(form) {
  const files = await pick('.xlsx', true);
  let n = 0;
  for (const f of files) {
    const secs = await readExcel(await f.arrayBuffer(), f.name);
    for (const s of secs) {
      const old = form.sections.find(x => x.name === s.name);
      if (old && confirm(`La sección "${s.name}" ya existe. ¿Reemplazarla?`)) old.items = s.items; else form.sections.push(s);
      n += s.items.length;
    }
  }
  form.orderV = 0; orderForm(form);
  await DB.put('forms', form);
  if (files.length) toast(n + ' ítems importados');
}
async function viewConfig() {
  const f = await DB.get('forms', view.id);
  view.form = f;
  $('#app').innerHTML = header('Configurar', true) + `<main>
  <label>Nombre de la norma<input data-e="name" value="${esc(f.name)}"></label>
  <label class="check"><input type="checkbox" data-e="active" ${f.active ? 'checked' : ''}> Activo</label>
  <div class="row"><button data-a="excel">Importar Excel</button><button data-a="template">${f.template ? 'Cambiar' : 'Cargar'} plantilla .docx</button></div>
  <div class="muted">${f.template ? 'Plantilla: ' + esc(f.templateName) : 'Sin plantilla'}</div>
  <div class="row"><button class="sec" data-a="exportCfg">Exportar configuración</button><button class="danger" data-a="delForm">Borrar formulario</button></div>
  <h2>Secciones y preguntas</h2>
  ${f.sections.map((s, si) => `<details data-k="s${si}" ${view.open?.['s' + si] ? 'open' : ''}><summary>${esc(s.name)} (${s.items.length})</summary>
    <label>Nombre de la sección<input data-e="sec" data-s="${si}" value="${esc(s.name)}"></label>
    <div class="row"><button class="sec" data-a="up" data-s="${si}">Subir</button><button class="danger" data-a="delSec" data-s="${si}">Borrar sección</button></div>
    ${s.items.map((it, ii) => `<div class="edit"><input class="code" data-e="code" data-s="${si}" data-i="${ii}" value="${esc(it.code)}" placeholder="Punto"><textarea data-e="text" data-s="${si}" data-i="${ii}">${esc(it.text)}</textarea><button class="danger" data-a="delItem" data-s="${si}" data-i="${ii}">✕</button></div>`).join('')}
    <button data-a="addItem" data-s="${si}">+ Pregunta</button></details>`).join('')}
  <button class="sec" data-a="addSec">+ Sección</button>
  <h2>Datos generales y listas desplegables</h2>
  <button class="sec" data-a="lists">Cargar listas desde Excel</button>
  <p class="muted">En ese Excel, la fila 1 lleva el nombre exacto del campo y debajo van sus opciones.</p>
  ${f.fields.map((x, i) => `<details data-k="f${i}" ${view.open?.['f' + i] ? 'open' : ''}><summary>${esc(x.group)} / ${esc(x.label)} ${x.options.length ? '▾' : ''}</summary>
    <label>Tipo<select data-e="type" data-i="${i}">${[['text', 'Texto'], ['date', 'Fecha'], ['time', 'Hora'], ['list', 'Lista desplegable']].map(([v, l]) => `<option value="${v}" ${x.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label>Opciones (una por línea)<textarea data-e="options" data-i="${i}" rows="4">${esc(x.options.join('\n'))}</textarea></label>
    <label>Valor precargado<input data-e="def" data-i="${i}" value="${esc(x.def)}"></label></details>`).join('')}
  </main>`;
  document.querySelectorAll('details').forEach(d => d.ontoggle = () => (view.open = view.open || {})[d.dataset.k] = d.open);
}
async function editConfig(e) {
  if (!Auth.isAdmin()) return;
  const t = e.target, k = t.dataset.e, f = view.form, { s, i } = t.dataset;
  if (k === 'name') f.name = t.value;
  else if (k === 'active') f.active = t.checked;
  else if (k === 'sec') f.sections[s].name = t.value;
  else if (k === 'code' || k === 'text') f.sections[s].items[i][k] = t.value;
  else if (k === 'options') { f.fields[i].options = t.value.split('\n').map(x => x.trim()).filter(Boolean); if (f.fields[i].options.length) f.fields[i].type = 'list'; }
  else f.fields[i][k] = t.value;
  await DB.put('forms', f);
}

/* ---------- Llenado en terreno ---------- */
async function startInspection(form) {
  const insp = { id: uid(), userId: Auth.user.id, formId: form.id, created: Date.now(), updated: Date.now(), title: '', data: {}, answers: {}, general: [{ text: '', photos: [] }], modGeneral: {} };
  form.sections.forEach(s => s.items.forEach(it => { if (it.def && ['SI', 'NO', 'N/A'].includes(it.def)) insp.answers[it.id] = { v: it.def }; }));
  form.fields.forEach(f => { if (f.def) insp.data[f.id] = f.def; });
  await DB.put('insp', insp);
  go({ name: 'fill', id: insp.id, page: 0 });
}
function titleOf(form, insp) {
  const f = form.fields.find(x => /\/ Edificio$/i.test(x.id));
  return (f && insp.data[f.id] || '').trim();
}
let saveChain = Promise.resolve();
function saveInsp() {
  view.insp.updated = Date.now();
  view.insp.title = titleOf(view.form, view.insp);
  const copy = structuredClone(view.insp);
  return saveChain = saveChain.then(() => DB.put('insp', copy));
}
async function thumbs(ids, attrs) {
  let h = '';
  for (let i = 0; i < ids.length; i++) {
    const p = await photo(ids[i]);
    if (p) { const u = URL.createObjectURL(p.blob); viewFill.urls.push(u); h += `<figure><img src="${u}"><button class="danger" data-a="delPhoto" ${attrs} data-p="${i}">✕</button></figure>`; }
  }
  return `<div class="thumbs">${h}</div><div class="row"><button class="sec" data-a="camera" ${attrs}>📷 Cámara</button><button class="sec" data-a="gallery" ${attrs}>🖼 Galería</button></div>`;
}
async function itemHtml(it) {
  const a = view.insp.answers[it.id] || {};
  const falta = a.v === 'NO' && view.flag && missingNo(view.form, view.insp).find(m => m.item.id === it.id)?.falta;
  const opts = Array.isArray(it.opts) && it.opts.length ? ['SI', 'NO', 'N/A'].filter(v => it.opts.includes(v)) : ['SI', 'NO', 'N/A'];
  return `<div class="card item ${falta ? 'bad' : ''}" id="it-${it.id}"><div><b>${esc(it.code)}</b> ${esc(it.text)}</div>
  ${it.help ? `<p class="muted">${esc(it.help)}</p>` : ''}
  <div class="yn">${opts.map(v => `<button class="${a.v === v ? 'sel ' + v.replace('/', '') : ''}" data-a="ans" data-item="${it.id}" data-v="${v}">${v}</button>`).join('')}</div>
  ${a.v === 'NO' ? `<textarea data-obs="${it.id}" placeholder="Comentario (obligatorio)" rows="3">${esc(a.obs)}</textarea>${await thumbs(a.photos || [], `data-item="${it.id}"`)}${falta ? `<p class="warn">⚠ Falta ${falta}</p>` : ''}` : ''}</div>`;
}
async function viewFill() {
  (viewFill.urls || []).forEach(URL.revokeObjectURL); viewFill.urls = [];
  if (view.insp?.id !== view.id) { view.insp = await DB.get('insp', view.id); view.form = await DB.get('forms', view.insp.formId); }
  const { insp, form } = view, pages = ['Datos generales', ...form.sections.map(s => s.name), 'OBSERVACIONES GENERALES', 'Finalizar'];
  const p = view.page, last = pages.length - 1;
  let h = '';
  if (p === 0) {
    let g = '';
    h += '<p class="muted">Los datos generales son opcionales: puedes avanzar y completarlos después.</p>';
    for (const f of form.fields) {
      if (f.group !== g) { g = f.group; h += `<h2>${esc(g)}</h2>`; }
      const v = insp.data[f.id] || '';
      const mant = Mant.fields(form);
      if (f === mant.nombre && Mant.list.length) { h += mantHtml(f); continue; }
      h += `<label>${esc(f.label)}${f.type === 'list'
        ? `<select data-field="${esc(f.id)}"><option value=""></option>${[...new Set([...f.options, v].filter(Boolean))].map(o => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
        : `<input type="${f.type}" data-field="${esc(f.id)}" value="${esc(v)}">`}</label>`;
    }
  } else if (p <= form.sections.length) {
    const sec = form.sections[p - 1];
    for (const it of sec.items) h += await itemHtml(it);
    const list = insp.modGeneral?.[sec.id] || [];
    h += `<h2>Observaciones generales - ${esc(sec.name)}</h2>`;
    for (let i = 0; i < list.length; i++) h += await groupHtml(list[i], i, sec.id);
    h += `<button data-a="addGroup" data-m="${sec.id}">+ Agregar otro grupo de preguntas / observación</button>`;
  } else if (p === last - 1) {
    for (let i = 0; i < insp.general.length; i++) h += await groupHtml(insp.general[i], i);
    h += '<button data-a="addGroup">+ Agregar otro grupo de preguntas</button>';
  } else {
    const items = form.sections.flatMap(s => s.items), count = v => items.filter(it => insp.answers[it.id]?.v === v).length;
    const pend = items.length - count('SI') - count('NO') - count('N/A');
    h = `<div class="card">SI: ${count('SI')} · <b>NO: ${count('NO')}</b> · N/A: ${count('N/A')} · Sin responder: ${pend}</div>
    <label class="check"><input type="checkbox" id="onlyNo" checked> En el Word dejar solo los puntos con NO (siempre quedan los puntos fijos y cada módulo sin observaciones figura como “Sin Observaciones.”)</label>
    <button data-a="generate">Generar informe (Word + PDF)</button><div id="result"></div>`;
  }
  $('#app').innerHTML = header(pages[p], true) + `<main>
  <select id="jump">${pages.map((n, i) => `<option value="${i}" ${i === p ? 'selected' : ''}>${i + 1}/${pages.length} ${esc(n)}</option>`).join('')}</select>
  <input type="search" id="find" placeholder="Buscar elemento..."><div id="hits"></div>${h}</main>
  <footer><button class="sec" data-a="prev" ${p === 0 ? 'disabled' : ''}>Anterior</button><button data-a="next" ${p === last ? 'disabled' : ''}>Siguiente</button></footer>`;
  $('#jump').onchange = e => turnTo(+e.target.value);
  if ($('#mantQ')) { $('#mantQ').oninput = e => mantResults(e.target.value); mantResults(''); }
  $('#find').oninput = e => {
    const q = e.target.value.trim().toLowerCase();
    const hits = q.length < 2 ? [] : form.sections.flatMap((s, si) => s.items.filter(it => (it.code + ' ' + it.text).toLowerCase().includes(q)).map(it => ({ it, si }))).slice(0, 12);
    $('#hits').innerHTML = hits.map(x => `<button class="hit" data-a="jumpItem" data-s="${x.si}" data-item="${x.it.id}">${esc(x.it.code)} ${esc(x.it.text)}</button>`).join('');
  };
}
async function groupHtml(g, i, mod) {
  const at = `data-g="${i}"` + (mod ? ` data-m="${mod}"` : '');
  return `<div class="card"><b>Observación ${i + 1}</b><label>DESCRIPCION<textarea data-gen="${i}" ${mod ? `data-m="${mod}"` : ''} rows="3">${esc(g.text)}</textarea></label><b>Imagen</b>${await thumbs(g.photos, at)}<button class="danger" data-a="delGroup" ${at}>Quitar grupo</button></div>`;
}
const groupList = d => d.m ? ((view.insp.modGeneral = view.insp.modGeneral || {})[d.m] = view.insp.modGeneral[d.m] || []) : view.insp.general;

/* ---------- Empresa mantenedora ---------- */
function mantHtml(f) {
  const v = view.insp.data[f.id] || '';
  if (view.insp.manualMant) return `<label>${esc(f.label)} (ingreso manual)<input data-field="${esc(f.id)}" value="${esc(v)}"></label><button class="sec" data-a="mantList">Elegir de la lista</button>`;
  return `<label>${esc(f.label)}</label><button class="select" data-a="mantOpen">${esc(v || 'Seleccionar empresa...')} ▾</button>
  ${view.mantOpen ? '<div class="combo"><input type="search" id="mantQ" placeholder="Buscar por nombre, RUT o registro..."><div id="mantHits"></div></div>' : ''}`;
}
function mantResults(q) {
  const words = norm(q).split(' ');
  const hits = Mant.list.map((m, i) => ({ m, i })).filter(x => words.every(w => norm(`${x.m.nombre} ${x.m.rut} ${x.m.registro}`).includes(w)));
  $('#mantHits').innerHTML = hits.slice(0, 30).map(x => `<button class="hit" data-a="mantPick" data-i="${x.i}">${esc(x.m.nombre)}<br><span class="muted">${esc(x.m.rut)} · Reg. ${esc(x.m.registro)}</span></button>`).join('')
    + (hits.length > 30 ? `<p class="muted">${hits.length - 30} más: escribe para filtrar</p>` : '')
    + '<button class="hit" data-a="mantOther"><b>Otra / Ingresar manualmente</b></button>';
}

/* ---------- Avance con validación de los NO ---------- */
async function turnTo(page) {
  const { form, insp } = view;
  const missing = page > view.page ? missingNo(form, insp, 0, Math.min(page - 1, form.sections.length)) : [];
  if (!missing.length) return go({ ...view, page, mantOpen: false, flag: false });
  await blockOn(missing);
}
async function blockOn(missing) {
  view.page = missing[0].section + 1;
  view.flag = true;
  await viewFill();
  $('#jump').insertAdjacentHTML('afterend', `<div class="alert"><b>No puedes avanzar. Completa estos puntos marcados NO:</b><ul>${missing.map(m => `<li>${esc(m.sectionName)} · ${esc(m.item.code || m.item.text)}: falta ${m.falta}</li>`).join('')}</ul></div>`);
  $('#it-' + missing[0].item.id).scrollIntoView({ block: 'center' });
  toast(`Falta ${missing[0].falta} en el punto ${missing[0].item.code}`);
}
async function refresh() { const y = window.scrollY; await viewFill(); window.scrollTo(0, y); }

async function generate() {
  const { form, insp } = view, onlyNo = $('#onlyNo').checked, out = $('#result');
  const missing = missingNo(form, insp);
  if (missing.length) return blockOn(missing);
  out.textContent = 'Generando...';
  try {
    await saveChain;
    insp.generated = null; await saveInsp();   /* mientras se arma la cola, el equipo no debe limpiar esta inspección */
    const safe = s => s.replace(/[\\/:*?"<>|]/g, '-').trim().replace(/\.+$/, '');
    const d = new Date(insp.created), pad = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
    /* El nombre del edificio es opcional: sin él, la carpeta lleva la fecha para no mezclar inspecciones */
    const building = safe(titleOf(form, insp)) || `Sin nombre de edificio ${stamp}`;
    const base = `${building} ${safe(form.name)} ${stamp}`;
    const files = [[`Checklist ${base}.pdf`, await makePdf(form, insp, photo, building + ' - ' + stamp.slice(0, 10))]];
    let note = '';
    if (form.template) {
      const { blob, report } = await fillDocx(form.template, form, insp, photo, { onlyNo });
      files.unshift([`Informe ${base}.docx`, blob]);
      if (report.unplaced.length) note = `Puntos que no existen en la plantilla (quedaron en Observaciones generales): ${report.unplaced.join(', ')}`;
      if (report.fixedMissing.length) note += (note ? ' · ' : '') + `Puntos fijos que no están en la plantilla: ${report.fixedMissing.join(', ')}`;
      if (!titleOf(form, insp)) note += (note ? ' · ' : '') + 'Falta el nombre del edificio (puedes completarlo después).';
    } else note = 'Este formulario no tiene plantilla Word.';
    for (const [name, blob] of files) await DB.put('outbox', { id: `/${building}/${name}`, blob, userId: insp.userId, inspId: insp.id });
    const ids = [];
    form.sections.forEach(s => s.items.forEach(it => { const a = insp.answers[it.id]; (a?.photos || []).forEach((id, n) => ids.push([id, `${it.code || 'item'}_${n + 1}`])); }));
    insp.general.forEach((g, i) => g.photos.forEach((id, n) => ids.push([id, `general${i + 1}_${n + 1}`])));
    form.sections.forEach(s => (insp.modGeneral?.[s.id] || []).forEach((g, i) => g.photos.forEach((id, n) => ids.push([id, `${s.name} obs${i + 1}_${n + 1}`]))));
    for (const [id, label] of ids) { const ph = await photo(id); if (ph) await DB.put('outbox', { id: `/${building}/Fotos ${stamp}/${safe(label)}_${id.slice(-4)}.jpg`, blob: ph.blob, userId: insp.userId, inspId: insp.id }); }
    insp.generated = { form: form.name, folder: '/' + building, at: Date.now() };
    await saveInsp();
    viewFill.files = files;
    out.innerHTML = files.map((f, i) => `<button class="sec" data-a="dl" data-i="${i}">⬇ Descargar ${esc(f[0])}</button>`).join('') +
      `<p class="muted">${esc(note)}</p><p class="muted">${Dbx.connected ? 'Se subirá a Dropbox cuando haya internet. Al confirmarse la subida completa, las fotos y datos de esta inspección se borran del teléfono y queda un enlace en el historial.' : 'Dropbox no está conectado: los archivos quedan en cola en este equipo.'}</p>`;
    Dbx.flush();
  } catch (e) { console.error(e); out.textContent = 'Error: ' + e.message; }
}

/* ---------- Dropbox ---------- */
async function viewSettings() {
  const queue = await DB.all('outbox');
  $('#app').innerHTML = header('Dropbox', true) + `<main>
  <p>Estado: <b>${Dbx.connected ? 'Conectado' : 'No conectado'}</b></p>
  <label>App key<input id="key" value="${esc(Dbx.key)}"></label>
  <button data-a="dbxConnect">Conectar Dropbox</button>${Dbx.connected ? '<button class="danger" data-a="dbxOff">Desconectar</button>' : ''}
  <p class="muted">Redirect URI que debes copiar en Dropbox:<br><b>${esc(Dbx.redirect())}</b></p>
  <label>Prefijo para abrir carpetas en Dropbox web (solo si tu app es “App folder”, ej. /Apps/NombreApp)<input id="webPrefix" value="${esc(localStorage.getItem('dbxWebPrefix') || '')}" placeholder="vacío si la app tiene acceso a todo Dropbox"></label>
  <h2>Actualizar normas y mantenedoras</h2><button class="sec" data-a="sync">⟳ Actualizar desde Dropbox</button>
  <h2>Pendientes de subir: ${queue.length}</h2><button class="sec" data-a="sync">Subir ahora</button>
  <ul>${queue.map(f => `<li class="muted">${esc(f.id)}</li>`).join('')}</ul></main>`;
  $('#webPrefix').onchange = e => { localStorage.setItem('dbxWebPrefix', e.target.value.trim()); toast('Prefijo guardado'); };
}

/* ---------- Actualizar desde Dropbox (manual) ---------- */
async function viewSync() {
  const info = await Sync.info(), queue = await DB.all('outbox'), drafts = (await DB.all('insp')).filter(i => !i.generated);
  const bN = await DB.get('meta', 'backup-normas'), bM = await DB.get('meta', 'backup-mant'), edited = await Sync.editedLocally();
  const s = view.sync || {}, p = s.plan, busy = !!s.busy;
  const warns = [
    queue.length && `Hay ${queue.length} archivo(s) pendiente(s) de subir a Dropbox. Actualizar no los toca, pero conviene subirlos primero.`,
    drafts.length && `Hay ${drafts.length} inspección(es) en curso o sin terminar de subir. Las normas que usan NO se reemplazan hasta que terminen.`,
    edited.length && `Normas editadas en este teléfono desde la última sincronización: ${edited.join(', ')}. Si se reemplazan, esos cambios se pierden (queda respaldo).`
  ].filter(Boolean);
  const box = (c, t) => `<p style="border:1px solid ${c};border-radius:8px;padding:8px 10px;margin:6px 0">${t}</p>`;
  let preview = '';
  if (s.error) preview = box('#b42318', '⚠ ' + esc(s.error));
  if (s.done) preview = box('#1a7f3c', '✔ Actualización terminada:<br>' + s.done.map(esc).join('<br>'));
  if (p) {
    const n = p.normas, m = p.mant;
    let any = false;
    preview += '<h2>Resumen de cambios</h2>';
    if (n?.error) preview += box('#b42318', '⚠ Normas: ' + esc(n.error));
    else if (n?.errors) preview += box('#b42318', '⚠ Normas: no se aplicó nada porque hay archivos inválidos:<br>' + n.errors.map(esc).join('<br>'));
    else if (n) {
      const c = k => n.items.filter(i => i.state === k && !i.skip).length, sk = n.items.filter(i => i.skip).length;
      any = any || c('nueva') + c('cambia') > 0;
      preview += `<div class="card"><b>Normas</b> · carpeta ${esc(n.folder)}<div class="muted">Más reciente en Dropbox: ${fmtDate(n.newest)} · Última sincronización aquí: ${fmtDate(info.normas?.at)}</div>
        <p>${c('nueva')} nuevas · ${c('cambia')} se reemplazan · ${c('igual')} sin cambios${sk ? ` · ${sk} omitidas` : ''}</p>
        ${n.items.map(i => `<div class="muted">• <b>${esc(i.form.name)}</b> (${esc(i.file)}, ${fmtDate(Date.parse(i.meta.server_modified))}): ${i.skip ? `<b>omitida</b>, tiene ${i.drafts} inspección(es) en curso` : i.state === 'nueva' ? 'nueva' : i.state === 'igual' ? 'sin cambios' : `cambia${i.local ? ` (${i.local.items}→${i.form.sections.reduce((a, x) => a + x.items.length, 0)} preguntas, ${i.local.fields}→${(i.form.fields || []).length} puntos comunes)` : ''}${i.editedLocally ? ' ⚠ editada aquí, se perderán esos cambios' : ''}`}</div>`).join('')}
        <p class="muted">No se borran normas locales que no estén en Dropbox.</p></div>`;
    }
    if (m?.error) preview += box('#b42318', '⚠ Mantenedoras: ' + esc(m.error));
    else if (m) {
      any = any || !m.same;
      preview += `<div class="card"><b>Mantenedoras</b> · ${esc(m.meta.name)}${m.sheet ? ' · hoja “' + esc(m.sheet) + '”' : ''}<div class="muted">Modificado en Dropbox: ${fmtDate(m.modified)} · Última sincronización aquí: ${fmtDate(info.mant?.at)}</div>
        <p>${m.same ? `Ya están al día (${m.count} empresas).` : `Dropbox: <b>${m.count}</b> empresas · aquí: ${m.local}<br>+${m.diff.added} nuevas · −${m.diff.removed} se quitan · ${m.diff.changed} modificadas`}</p>
        ${m.editedLocally && !m.same ? '<p class="muted">⚠ La lista de este teléfono se cargó o cambió a mano después de la última sincronización; será reemplazada (queda respaldo).</p>' : ''}
        ${(m.warnings || []).map(w => `<p class="muted">⚠ ${esc(w)}</p>`).join('')}</div>`;
    }
    preview += any ? `<div class="row"><button data-a="syncApply">Confirmar y reemplazar</button><button class="sec" data-a="syncCancel">Cancelar</button></div><p class="muted">Antes de reemplazar se guarda un respaldo en este teléfono.</p>`
      : `<p>Todo está al día. No hay nada que reemplazar.</p><button class="sec" data-a="syncCancel">Cerrar</button>`;
  }
  $('#app').innerHTML = header('Actualizar desde Dropbox', true) + `<main>
  ${Dbx.connected ? '' : box('#b42318', 'Dropbox no está conectado. Conéctalo en la pantalla “Dropbox”.')}
  <p class="muted">Solo se actualiza cuando tú lo pides: la app nunca baja ni reemplaza estos datos sola al abrirse.</p>
  ${warns.map(w => box('#d99a00', '⚠ ' + esc(w))).join('')}
  <div class="card"><b>Normas</b> · última sincronización: ${fmtDate(info.normas?.at)}<div class="muted">Dropbox, modificado: ${fmtDate(info.normas?.newest)}</div></div>
  <div class="card"><b>Mantenedoras</b> · última sincronización: ${fmtDate(info.mant?.at)}<div class="muted">${Mant.list.length} empresas aquí · Dropbox, modificado: ${fmtDate(info.mant?.modified)}</div></div>
  <label>Carpeta de las normas (.json) en Dropbox<input id="pNormas" value="${esc(localStorage.getItem('dbxPathNormas') || '')}" placeholder="/Maestros/Normas"></label>
  <label>Excel de mantenedoras (.xlsx / .xls) en Dropbox<input id="pMant" value="${esc(localStorage.getItem('dbxPathMant') || '')}" placeholder="/Maestros/mantenedoras.xlsx"></label>
  <label>Nombre de la hoja (vacío = primera hoja)<input id="pSheet" value="${esc(localStorage.getItem('dbxMantSheet') || '')}" placeholder="Mantenedoras"></label>
  <p class="muted">Las rutas parten desde la raíz que ve la app (si es “App folder”, desde esa carpeta). Columnas del Excel: Mantenedor, N° Registro, Dirección, RUT; si falta alguna, no se aplica nada.</p>
  <div class="row"><button data-a="syncCheck" data-k="both" ${busy || !Dbx.connected ? 'disabled' : ''}>⟳ Actualizar desde Dropbox</button></div>
  <div class="row"><button class="sec" data-a="syncCheck" data-k="normas" ${busy || !Dbx.connected ? 'disabled' : ''}>Solo normas</button><button class="sec" data-a="syncCheck" data-k="mant" ${busy || !Dbx.connected ? 'disabled' : ''}>Solo mantenedoras</button></div>
  ${busy ? `<p><b>⏳ ${esc(s.busy)}</b></p>` : ''}${preview}
  ${bN || bM ? '<h2>Respaldos (volver atrás)</h2>' : ''}
  ${bN ? `<button class="sec" data-a="syncUndo" data-k="normas">Restaurar normas anteriores (respaldo del ${fmtDate(bN.at)})</button>` : ''}
  ${bM ? `<button class="sec" data-a="syncUndo" data-k="mant">Restaurar mantenedoras anteriores (respaldo del ${fmtDate(bM.at)})</button>` : ''}
  </main>`;
  const save = (id, key) => { $(id).onchange = e => { localStorage.setItem(key, e.target.value.trim()); toast('Ruta guardada'); }; };
  save('#pNormas', 'dbxPathNormas'); save('#pMant', 'dbxPathMant'); save('#pSheet', 'dbxMantSheet');
}

/* ---------- Acceso y administración ---------- */
function viewLogin() {
  const users = Auth.users();
  $('#app').innerHTML = `<header><h1>Inspecciones</h1></header><main>${users.length ? `
  <form class="card" id="login"><label>Usuario<select id="who">${users.map(u => `<option value="${u.id}">${esc(u.name)}${u.role === 'admin' ? ' (Administrador)' : ''}</option>`).join('')}</select></label>
  <label>PIN<input id="pin" type="password" autocomplete="off"></label><button>Entrar</button></form>` : `
  <form class="card" id="login"><p><b>Primer uso:</b> crea el administrador de este equipo. Guarda bien el PIN: no se puede recuperar.</p>
  <label>Nombre<input id="name" value="Administrador"></label><label>PIN (mínimo 4)<input id="pin" type="password" autocomplete="new-password"></label>
  <label>Repite el PIN<input id="pin2" type="password" autocomplete="new-password"></label><button>Crear y entrar</button></form>`}</main>`;
  $('#login').onsubmit = async e => {
    e.preventDefault();
    try {
      if (users.length) await Auth.login($('#who').value, $('#pin').value);
      else {
        if ($('#pin').value !== $('#pin2').value) throw new Error('Los PIN no coinciden');
        Auth.remember(await Auth.add($('#name').value, 'admin', $('#pin').value));
      }
      go({ name: 'home' });
      Dbx.flush();
    } catch (err) { toast(err.message); }
  };
}
async function viewUsers() {
  $('#app').innerHTML = header('Usuarios', true) + `<main>
  ${Auth.users().map(u => `<div class="card"><b>${esc(u.name)}</b> · ${u.role === 'admin' ? 'Administrador' : 'Inspector'}${u.hash ? '' : ' · sin PIN'}
    <div class="row"><button class="sec" data-a="userPin" data-id="${u.id}">Cambiar PIN</button><button class="danger" data-a="userDel" data-id="${u.id}">Borrar</button></div></div>`).join('')}
  <h2>Nuevo usuario</h2><div class="card"><label>Nombre<input id="uName"></label>
  <label>Rol<select id="uRole"><option value="inspector">Inspector</option><option value="admin">Administrador</option></select></label>
  <label>PIN (opcional para inspector)<input id="uPin" type="password" autocomplete="new-password"></label><button data-a="userAdd">Agregar usuario</button></div></main>`;
}
async function viewMant() {
  $('#app').innerHTML = header('Mantenedoras', true) + `<main>
  <p>${Mant.list.length} empresas cargadas</p><button data-a="mantImport">Cargar o actualizar desde Excel / CSV</button>
  <p class="muted">Columnas: Mantenedor, N° Registro, Dirección, RUT. La carga reemplaza la lista anterior.</p>
  ${Mant.list.map(m => `<div class="card"><b>${esc(m.nombre)}</b><div class="muted">Reg. ${esc(m.registro)} · ${esc(m.rut)}<br>${esc(m.direccion)}</div></div>`).join('')}</main>`;
}

/* ---------- Exportar / importar configuración ---------- */
const toB64 = buf => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.readAsDataURL(new Blob([buf])); });
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer;

/* ---------- Acciones ---------- */
const ADMIN_ACTIONS = ['settings', 'config', 'create', 'importCfg', 'exportCfg', 'excel', 'template', 'lists', 'delForm', 'addSec', 'delSec', 'up', 'addItem', 'delItem', 'delInsp', 'users', 'userAdd', 'userPin', 'userDel', 'mant', 'mantImport', 'dbxConnect', 'dbxOff', 'histDel', 'sync', 'syncCheck', 'syncApply', 'syncCancel', 'syncUndo'];
const actions = {
  home: () => go({ name: 'home' }),
  logout: () => { Auth.remember(null); view = { name: 'home' }; render(); },
  users: () => go({ name: 'users' }),
  mant: () => go({ name: 'mant' }),
  async userAdd() { await Auth.add($('#uName').value, $('#uRole').value, $('#uPin').value); toast('Usuario creado'); render(); },
  async userPin(b) {
    const pin = prompt('Nuevo PIN (vacío = sin PIN, solo inspectores)');
    if (pin === null) return;
    await Auth.setPin(b.dataset.id, pin); toast('PIN actualizado'); render();
  },
  userDel(b) {
    const list = Auth.users(), u = list.find(x => x.id === b.dataset.id);
    if (u.id === Auth.user.id) return toast('No puedes borrar tu propio usuario');
    if (confirm(`¿Borrar a ${u.name}? Sus inspecciones se conservan.`)) { Auth.save(list.filter(x => x !== u)); render(); }
  },
  async mantImport() {
    const [file] = await pick('.xlsx,.xls,.csv');
    if (!file) return;
    const list = await Mant.parse(file);
    if (Mant.list.length && !confirm(`Reemplazar las ${Mant.list.length} empresas actuales por ${list.length}?`)) return;
    await Mant.store(list); toast(list.length + ' empresas cargadas'); render();
  },
  mantOpen() { view.mantOpen = !view.mantOpen; return refresh(); },
  async mantPick(b) {
    const m = Mant.list[b.dataset.i], fields = Mant.fields(view.form);
    for (const k in fields) if (fields[k]) view.insp.data[fields[k].id] = m[k];
    view.mantOpen = false; await saveInsp(); refresh();
  },
  async mantOther() {
    for (const f of Object.values(Mant.fields(view.form))) if (f) view.insp.data[f.id] = '';
    view.insp.manualMant = true; view.mantOpen = false; await saveInsp(); refresh();
  },
  async mantList() { view.insp.manualMant = false; view.mantOpen = true; await saveInsp(); refresh(); },
  settings: () => go({ name: 'settings' }),
  config: b => go({ name: 'config', id: b.dataset.id }),
  async create() {
    const name = prompt('Nombre de la norma (ej. NCh 440/1:2014)');
    if (!name) return;
    const f = { id: uid(), name, active: true, sections: [], fields: [], template: null };
    ensureCommonFields(f);
    await DB.put('forms', f);
    go({ name: 'config', id: f.id });
  },
  async importCfg() {
    const [file] = await pick('.json,application/json');
    if (!file) return;
    const f = JSON.parse(await file.text());
    if (!f.sections) return toast('Ese archivo no es una configuración');
    if (f.template) f.template = fromB64(f.template);
    if (f.mantenedoras?.length) await Mant.store(f.mantenedoras);
    delete f.mantenedoras;
    orderForm(f); ensureCommonFields(f);
    await DB.put('forms', f); toast('Configuración importada'); render();
  },
  async exportCfg() {
    const f = { ...view.form, mantenedoras: Mant.list };
    if (f.template) f.template = await toB64(f.template);
    download(new Blob([JSON.stringify(f)], { type: 'application/json' }), `config ${f.name.replace(/[^\w-]+/g, '_')}.json`);
  },
  sync() {
    if (typeof Sync === 'undefined') return toast('Falta subir la versión nueva de dbx.js al hosting.');
    view.sync = null; go({ name: 'sync' });
  },
  async syncCheck(b) {
    if (Sync.busy) return;
    if (!navigator.onLine) return toast('Sin conexión: no se puede consultar Dropbox.');
    const kinds = b.dataset.k === 'both' ? ['normas', 'mant'] : [b.dataset.k], me = view, show = () => { if (view === me) render(); };
    Sync.busy = true; me.sync = { busy: 'Conectando con Dropbox…' }; show();
    try { me.sync = { plan: await Sync.prepare(kinds, msg => { me.sync = { busy: msg }; show(); }) }; }
    catch (e) { me.sync = { error: e.message }; }
    Sync.busy = false; show();
  },
  async syncApply() {
    const me = view, plan = me.sync?.plan;
    if (!plan || Sync.busy) return;
    if (!confirm('¿Reemplazar ahora lo local por lo que hay en Dropbox? Se guarda un respaldo antes.')) return;
    Sync.busy = true; me.sync = { busy: 'Aplicando cambios…' }; render();
    try { me.sync = { done: await Sync.apply(plan) }; toast('Actualización terminada ✔'); }
    catch (e) { me.sync = { error: e.message }; }
    Sync.busy = false; if (view === me) render();
  },
  syncCancel() { view.sync = null; render(); },
  async syncUndo(b) {
    if (b.dataset.k === 'normas') {
      const risk = await Sync.restoreRisk();
      if (!confirm(risk ? `Hay ${risk} inspección(es) iniciadas con la versión nueva; volver atrás puede desordenar sus respuestas. ¿Restaurar igual?` : '¿Volver a las normas anteriores a la última actualización?')) return;
      const n = await Sync.restoreNormas(); view.sync = { done: [`Se restauraron ${n} norma(s) al respaldo.`] };
    } else {
      if (!confirm('¿Volver a la lista de mantenedoras anterior a la última actualización?')) return;
      const n = await Sync.restoreMant(); view.sync = { done: [`Se restauró la lista anterior (${n} empresas).`] };
    }
    render();
  },
  async excel() { await importExcels(view.form); render(); },
  async template() {
    const [file] = await pick('.docx');
    if (!file) return;
    const buf = await file.arrayBuffer(), f = view.form;
    const fields = await readTemplateFields(buf);
    fields.forEach(x => { const old = f.fields.find(o => o.id === x.id); if (old) { Object.assign(x, { type: old.type, options: old.options, def: old.def }); if (old.optional) x.optional = true; if (old.pdfOnly) x.pdfOnly = true; } });
    /* Campos que no están en la plantilla Word (p. ej. Hora de inicio/término, solo PDF) se conservan en su lugar */
    f.fields.forEach((old, k) => {
      if (fields.some(x => x.id === old.id) || old.t !== undefined && !old.pdfOnly) return;
      let at = -1; fields.forEach((x, j) => { if (x.group === old.group) at = j; });
      const prev = f.fields.slice(0, k).reverse().find(o => fields.some(x => x.id === o.id));
      const after = prev ? fields.findIndex(x => x.id === prev.id) : at;
      fields.splice(after >= 0 ? after + 1 : fields.length, 0, old);
    });
    Object.assign(f, { template: buf, templateName: file.name, fields });
    await DB.put('forms', f); toast(`Plantilla cargada: ${fields.length} datos detectados`); render();
  },
  async lists() {
    const [file] = await pick('.xlsx');
    if (!file) return;
    const lists = await readLists(await file.arrayBuffer());
    let n = 0;
    view.form.fields.forEach(x => { const l = lists[x.label] || lists[x.id]; if (l) { x.options = l; x.type = 'list'; n++; } });
    await DB.put('forms', view.form); toast(n + ' listas cargadas'); render();
  },
  async delForm() { if (confirm('¿Borrar este formulario?')) { await DB.del('forms', view.id); go({ name: 'home' }); } },
  async addSec() { const n = prompt('Nombre de la sección'); if (n) { view.form.sections.push({ id: uid(), name: n, items: [] }); await DB.put('forms', view.form); render(); } },
  async delSec(b) { if (confirm('¿Borrar la sección completa?')) { view.form.sections.splice(b.dataset.s, 1); view.open = {}; await DB.put('forms', view.form); render(); } },
  async up(b) { const i = +b.dataset.s, s = view.form.sections; if (i) { [s[i - 1], s[i]] = [s[i], s[i - 1]]; view.open = {}; await DB.put('forms', view.form); render(); } },
  async addItem(b) { view.form.sections[b.dataset.s].items.push({ id: uid(), code: '', text: '' }); await DB.put('forms', view.form); render(); },
  async delItem(b) { if (confirm('¿Borrar la pregunta?')) { view.form.sections[b.dataset.s].items.splice(b.dataset.i, 1); await DB.put('forms', view.form); render(); } },

  async answer(b) { startInspection(await DB.get('forms', b.dataset.id)); },
  async resume(b) {
    const i = await DB.get('insp', b.dataset.id);
    if (!Auth.isAdmin()) {
      if (i.userId && i.userId !== Auth.user.id) return toast('Esa inspección es de otro usuario');
      if (!i.userId) { i.userId = Auth.user.id; await DB.put('insp', i); }
    }
    view.insp = null;
    go({ name: 'fill', id: i.id, page: 0 });
  },
  async delInsp(b) {
    if (!confirm('¿Borrar esta inspección y sus fotos de este equipo?')) return;
    const i = await DB.get('insp', b.dataset.id);
    for (const id of inspPhotos(i)) await DB.del('photos', id);
    await DB.del('insp', i.id); render();
  },
  async histDel(b) { if (confirm('¿Quitar esta línea del historial? Los archivos siguen en Dropbox.')) { await Hist.del(b.dataset.id); render(); } },
  prev: () => turnTo(view.page - 1),
  next: () => turnTo(view.page + 1),
  async jumpItem(b) {
    await turnTo(+b.dataset.s + 1);
    if (view.page === +b.dataset.s + 1 && !view.flag) $('#it-' + b.dataset.item)?.scrollIntoView({ block: 'center' });
  },
  async ans(b) {
    const a = view.insp.answers[b.dataset.item] = view.insp.answers[b.dataset.item] || {};
    a.v = a.v === b.dataset.v ? '' : b.dataset.v;
    await saveInsp(); refresh();
  },
  camera: b => addPhotos(b, true),
  gallery: b => addPhotos(b, false),
  async delPhoto(b) {
    if (!confirm('¿Borrar la foto?')) return;
    const [id] = photoList(b).splice(+b.dataset.p, 1);
    await saveInsp(); await DB.del('photos', id); refresh();
  },
  async addGroup(b) { groupList(b.dataset).push({ text: '', photos: [] }); await saveInsp(); refresh(); },
  async delGroup(b) { if (confirm('¿Quitar este grupo?')) { groupList(b.dataset).splice(b.dataset.g, 1); await saveInsp(); refresh(); } },
  generate,
  dl: b => { const [name, blob] = viewFill.files[b.dataset.i]; download(blob, name); },
  dbxConnect: () => $('#key').value.trim() ? Dbx.connect($('#key').value) : toast('Pega la App key'),
  dbxOff: () => { Dbx.disconnect(); render(); },
  sync: () => !Dbx.connected ? toast('Primero conecta Dropbox') : !navigator.onLine ? toast('Sin internet') : Dbx.flush()
};
function photoList(b) {
  if (b.dataset.g !== undefined) return groupList(b.dataset)[b.dataset.g].photos;
  const a = view.insp.answers[b.dataset.item];
  return a.photos = a.photos || [];
}
async function addPhotos(b, camera) {
  const files = await pick('image/*', !camera, camera);
  for (const f of files) photoList(b).push(await savePhoto(f));
  await saveInsp(); refresh();
}

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-a]');
  if (!b) return;
  if (ADMIN_ACTIONS.includes(b.dataset.a) && !Auth.isAdmin()) return toast('Solo el administrador');
  try { await actions[b.dataset.a](b); } catch (err) { console.error(err); toast('Error: ' + err.message); }
});
document.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.field !== undefined) view.insp.data[t.dataset.field] = t.value;
  else if (t.dataset.obs) view.insp.answers[t.dataset.obs].obs = t.value;
  else if (t.dataset.gen !== undefined) groupList(t.dataset)[t.dataset.gen].text = t.value;
  else return;
  saveInsp();
});
document.addEventListener('change', e => { if (e.target.dataset.e) editConfig(e); });
document.addEventListener('inspdone', e => {
  if (view.insp?.id === e.detail) { view = { name: 'home' }; toast('Inspección subida a Dropbox y liberada del teléfono ✔'); }
});
document.addEventListener('queue', () => { if (view.name === 'settings' || view.name === 'home') render(); });
window.addEventListener('online', () => Dbx.flush());

(async () => {
  await DB.open();
  navigator.storage?.persist?.();
  await Mant.load();
  /* Aplica una sola vez el nuevo orden de módulos a los formularios ya guardados */
  for (const f of await DB.all('forms')) if (orderForm(f) | ensureCommonFields(f)) await DB.put('forms', f);
  Auth.restore();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
  try { if (await Dbx.finishLogin()) toast('Dropbox conectado ✔'); } catch (e) { toast(e.message); }
  await render();
  Dbx.flush();
  /* Sincronización en segundo plano mientras la app está abierta */
  setInterval(() => Dbx.flush(), 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) Dbx.flush(); });
})();
