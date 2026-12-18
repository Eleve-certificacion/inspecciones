/* Lectura de Excel, rellenado de Word y creación de PDF. Todo ocurre en el equipo. */
'use strict';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const parseXml = s => new DOMParser().parseFromString(s, 'application/xml');
const all = (n, tag) => Array.from(n.getElementsByTagNameNS('*', tag));
const kids = (n, tag) => Array.from(n.children).filter(c => c.localName === tag);
const textOf = n => kids(n, 'p').map(p => Array.from(p.getElementsByTagNameNS(W, 't')).map(t => t.textContent).join('')).join(' ').trim();

/* Clave de comparación de puntos normativos */
function normKey(s) {
  let k = String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, '').replace(/,/g, '.').replace(/\.+$/, '');
  k = k.replace(/^sis(?=\d)/, '').replace(/^inclusion([a-z])$/, 'numeral3letra$1').replace(/^num\.?(?=\d)/, 'numeral');
  return k;
}

/* ---------- Reglas fijas por norma ---------- */
/* Puntos que SIEMPRE van en el Word, tengan o no observación (llevan el texto de la empresa mantenedora de la plantilla).
   Se toman de form.fixed si existe; si no, de esta tabla según el nombre de la norma. */
const FIXED_POINTS = [
  [/(^|\D)3395(\D|$)/, ['6.1.5', '7.8.1.1', '7.9.1', '10.3.2.2']],
  [/(^|\D)440(\D|$)/, ['9.8.1.1', '9.9.1', '12.4.2.1', '14.2.5.1']]
];
const fixedPoints = form => Array.isArray(form.fixed) ? form.fixed : (FIXED_POINTS.find(([re]) => re.test(form.name || ''))?.[1] || []);

/* Datos generales comunes a todas las normas. Todos son OPCIONALES: nunca bloquean el avance ni el informe. */
const COMMON_FIELDS = [
  ['Portada', ['Descripción', 'Equipos', 'Inspector', 'Fecha de inspección', 'Técnico de apoyo', 'Norma de revisión', 'Aprobó', 'Revisión Inspección', 'Número informe', 'Código', 'Revisión', 'Fecha Revisión']],
  ['ANTECEDENTES GENERALES', ['Administrador', 'RUT adm.', 'Edificio', 'RUT edificio', 'Dirección', 'Equipos', 'E-mail', 'Núm. Asc']],
  ['EMPRESA MANTENEDORA', ['Mantenedor', 'N° Registro', 'Dirección', 'RUT', 'Fecha contrato', 'Estado', 'Téc. Mant.', 'Fecha Mant.']],
  ['CARACTERISTICAS DE LOS EQUIPOS', ['Marca', 'Uso', 'Capacidad', 'Velocidad', 'Carga', 'Recorrido', 'Suspensión', 'Paradas']],
  ['TRACCION', ['Cant. cables', 'Diámetro cable', 'Cant. cintas', 'Dimensión cinta']],
  ['LIMITADOR DE VELOCIDAD', ['Velocidad Nominal', 'Enclavamiento mecánico', 'Diámetro cable', 'Enclavamiento eléctrico']]
];
const COMMON_DEFAULTS = [
  [/(^|\D)3395(\D|$)/, { 'Portada / Descripción': 'Informe de inspección técnica', 'Portada / Inspector': 'Eduardo López', 'Portada / Norma de revisión': 'NCh3395/1:2016', 'Portada / Aprobó': 'Eduardo López', 'Portada / Código': 'ELV PG 8.5 Form 08', 'Portada / Revisión': '1', 'Portada / Fecha Revisión': '14-10-2024' }],
  [/(^|\D)440(\D|$)/, { 'Portada / Descripción': 'Informe de inspección técnica', 'Portada / Norma de revisión': 'NCh440/1-2014', 'Portada / Aprobó': 'Eduardo López', 'Portada / Revisión Inspección': '0', 'Portada / Código': 'ELV PG 8.5 Form 08', 'Portada / Revisión': '1', 'Portada / Fecha Revisión': '14-10-2024' }]
];
/* Si la norma aún no tiene datos generales (sin plantilla cargada), los crea vacíos y opcionales.
   Con plantilla cargada los datos salen de la propia plantilla y esta función no toca nada. */
function ensureCommonFields(form) {
  if (form.fields && form.fields.length) return false;
  const defs = COMMON_DEFAULTS.find(([re]) => re.test(form.name || ''))?.[1] || {};
  form.fields = COMMON_FIELDS.flatMap(([group, labels]) => labels.map(label => {
    const id = group + ' / ' + label;
    return { id, group, label, type: /fecha/i.test(label) && !/revisión$/i.test(label) ? 'date' : 'text', options: [], def: defs[id] || '', optional: true };
  }));
  return true;
}

/* ---------- Excel ---------- */
async function readExcel(buffer, fileName) {
  const zip = await JSZip.loadAsync(buffer);
  const xml = async p => zip.file(p) ? parseXml(await zip.file(p).async('string')) : null;
  const ss = await xml('xl/sharedStrings.xml');
  const shared = ss ? all(ss, 'si').map(si => all(si, 't').filter(t => t.parentNode.localName !== 'rPh').map(t => t.textContent).join('')) : [];
  const rels = {};
  all(await xml('xl/_rels/workbook.xml.rels'), 'Relationship').forEach(r => rels[r.getAttribute('Id')] = r.getAttribute('Target'));
  const sheets = all(await xml('xl/workbook.xml'), 'sheet');
  const out = [];
  for (const s of sheets) {
    const rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    let target = rels[rid].replace(/^\//, '');
    if (!target.startsWith('xl/')) target = 'xl/' + target;
    const doc = await xml(target);
    const rows = all(doc, 'row').map(row => {
      const cells = [];
      all(row, 'c').forEach(c => {
        const col = (c.getAttribute('r') || 'A').replace(/\d/g, '').split('').reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1;
        const t = c.getAttribute('t'), v = all(c, 'v')[0];
        cells[col] = t === 's' ? shared[+v.textContent] : t === 'inlineStr' ? all(c, 't').map(x => x.textContent).join('') : v ? v.textContent : '';
      });
      return cells;
    });
    const sheetName = s.getAttribute('name');
    let title = /^(hoja|sheet)\s*\d*$/i.test(sheetName) ? '' : sheetName;
    const items = [];
    for (const r of rows) {
      const code = String(r[0] || '').trim(), q = String(r[1] || '').trim();
      if (/^(punto|item)$/i.test(code)) { if (!title && /^punto/i.test(code)) title = q; continue; }
      if (!q) continue;
      items.push({ id: uid(), code, text: q });
    }
    if (items.length) out.push({ id: uid(), name: title || fileName.replace(/\.xlsx$/i, ''), items });
  }
  return out;
}

/* Primera fila = nombre del campo; debajo, sus opciones */
async function readLists(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const ssf = zip.file('xl/sharedStrings.xml');
  const shared = ssf ? all(parseXml(await ssf.async('string')), 'si').map(si => all(si, 't').map(t => t.textContent).join('')) : [];
  const lists = {};
  for (const f of zip.file(/^xl\/worksheets\/sheet\d+\.xml$/)) {
    const heads = {};
    all(parseXml(await f.async('string')), 'c').forEach(c => {
      const m = c.getAttribute('r').match(/^([A-Z]+)(\d+)$/), v = all(c, 'v')[0];
      const val = c.getAttribute('t') === 's' ? shared[+v.textContent] : c.getAttribute('t') === 'inlineStr' ? all(c, 't')[0].textContent : v ? v.textContent : '';
      if (!val.trim()) return;
      if (m[2] === '1') heads[m[1]] = val.trim();
      else if (heads[m[1]]) (lists[heads[m[1]]] = lists[heads[m[1]]] || []).push(val.trim());
    });
  }
  return lists;
}

/* ---------- Plantilla Word: campos de datos generales ---------- */
async function readTemplateFields(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const doc = parseXml(await zip.file('word/document.xml').async('string'));
  const body = all(doc, 'body')[0];
  const fields = [];
  let section = 'Portada', t = -1, donePoints = false;
  for (const el of Array.from(body.children)) {
    if (el.localName === 'p') {
      const s = Array.from(el.getElementsByTagNameNS(W, 't')).map(x => x.textContent).join('').trim();
      if (/^\d+\.\d+\s/.test(s) && s.length < 60) section = s.replace(/^[\d.]+\s*/, '');
      continue;
    }
    if (el.localName !== 'tbl') continue;
    t++;
    const rows = kids(el, 'tr');
    if (rows.length > 40) donePoints = true;
    if (donePoints) continue;
    rows.forEach((tr, r) => {
      const c = kids(tr, 'tc');
      if (c.length !== 4) return;
      [0, 2].forEach(i => {
        const label = textOf(c[i]);
        if (!label) return;
        const def = textOf(c[i + 1]);
        fields.push({ id: section + ' / ' + label, group: section, label, type: /fecha/i.test(label) && !/revisión$/i.test(label) ? 'date' : 'text', options: [], def, t, r, c: i + 1 });
      });
    });
  }
  const tags = new Set();
  const full = all(doc, 'p').map(p => Array.from(p.getElementsByTagNameNS(W, 't')).map(x => x.textContent).join('')).join('\n');
  (full.match(/\{\{[^{}]+\}\}/g) || []).forEach(m => tags.add(m.slice(2, -2).trim()));
  tags.forEach(tag => { if (!/^(\d|OBS\s)/i.test(tag) && !fields.some(f => f.label === tag)) fields.push({ id: 'Etiquetas / ' + tag, group: 'Etiquetas', label: tag, type: 'text', options: [], def: '' }); });
  return fields;
}

/* ---------- Rellenado del Word ---------- */
function el(doc, tag, attrs) {
  const n = doc.createElementNS(W, 'w:' + tag);
  for (const k in attrs || {}) n.setAttributeNS(W, 'w:' + k, attrs[k]);
  return n;
}
function makeRun(doc, text, rPr) {
  const r = el(doc, 'r');
  if (rPr) r.appendChild(rPr.cloneNode(true));
  String(text).split('\n').forEach((line, i) => {
    if (i) r.appendChild(el(doc, 'br'));
    const t = el(doc, 't');
    t.setAttribute('xml:space', 'preserve');
    t.textContent = line.replace(/[\u0000-\u0008\u000b-\u001f]/g, '');
    r.appendChild(t);
  });
  return r;
}
function makeP(doc, text, rPr, align) {
  const p = el(doc, 'p'), pPr = el(doc, 'pPr');
  pPr.appendChild(el(doc, 'spacing', { before: '40', after: '40' }));
  pPr.appendChild(el(doc, 'jc', { val: align || 'left' }));
  p.appendChild(pPr);
  if (text) p.appendChild(makeRun(doc, text, rPr));
  return p;
}
/* Sustituye el texto de un párrafo conservando el formato del primer tramo */
function setParagraph(doc, p, text) {
  const runs = kids(p, 'r');
  const rPr = runs.length ? kids(runs[0], 'rPr')[0] : (kids(p, 'pPr')[0] && kids(kids(p, 'pPr')[0], 'rPr')[0]);
  const keep = rPr ? rPr.cloneNode(true) : null;
  if (keep) kids(keep, 'color').forEach(c => keep.removeChild(c));
  Array.from(p.children).forEach(c => { if (c.localName !== 'pPr') p.removeChild(c); });
  p.appendChild(makeRun(doc, text, keep));
}
function setCell(doc, tc, text) {
  let ps = kids(tc, 'p');
  if (!ps.length) { ps = [el(doc, 'p')]; tc.appendChild(ps[0]); }
  setParagraph(doc, ps[0], text);
  ps.slice(1).forEach(p => tc.removeChild(p));
}

async function fillDocx(templateBuffer, form, insp, photoStore, opts) {
  const zip = await JSZip.loadAsync(templateBuffer);
  const doc = parseXml(await zip.file('word/document.xml').async('string'));
  let rels = await zip.file('word/_rels/document.xml.rels').async('string');
  let types = await zip.file('[Content_Types].xml').async('string');
  let imgN = 0;
  const body = all(doc, 'body')[0];
  const tables = kids(body, 'tbl');
  const report = { placed: 0, unplaced: [] };

  /* Cada foto conserva su proporción y su orientación (vertical u horizontal): se escala para caber en un
     recuadro de 7,0 x 7,4 cm y el tamaño en el Word es exactamente el de la imagen, así que no hay franjas
     blancas ni deformación. Se reduce a ~200 ppp para que el .docx pese poco. */
  const FOTO_MAX_CM = { w: 7.0, h: 7.4 }, EMU_CM = 360000, FOTO_PPP = 200;
  async function photoJpeg(ph) {
    const bmp = await createImageBitmap(ph.blob, { imageOrientation: 'from-image' });
    const sw = bmp.width, sh = bmp.height;
    const k = Math.min(FOTO_MAX_CM.w / sw, FOTO_MAX_CM.h / sh);            /* cm por píxel de la foto */
    const px = Math.min(1, FOTO_PPP / 2.54 * k);                            /* factor de reducción (nunca amplía) */
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(sw * px)); cv.height = Math.max(1, Math.round(sh * px));
    const g = cv.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, cv.width, cv.height);
    bmp.close && bmp.close();
    const blob = await new Promise(ok => cv.toBlob(ok, 'image/jpeg', 0.8));
    /* El tamaño en Word sale de la proporción real del lienzo exportado */
    const wCm = Math.min(FOTO_MAX_CM.w, FOTO_MAX_CM.h * cv.width / cv.height), hCm = wCm * cv.height / cv.width;
    return { data: await blob.arrayBuffer(), cx: Math.round(wCm * EMU_CM), cy: Math.round(hCm * EMU_CM) };
  }
  async function picture(photoId) {
    const ph = await photoStore(photoId);
    if (!ph) return null;
    const n = ++imgN, rid = 'rIdInsp' + n;
    const { data, cx, cy } = await photoJpeg(ph);
    zip.file('word/media/insp_' + n + '.jpg', data);
    rels = rels.replace('</Relationships>', `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/insp_${n}.jpg"/></Relationships>`);
    const xml = `<w:p xmlns:w="${W}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:pPr><w:spacing w:before="160" w:after="160" w:line="240" w:lineRule="auto"/><w:ind w:left="0" w:right="0" w:firstLine="0"/><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${9000 + n}" name="Foto ${n}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${9000 + n}" name="insp_${n}.jpg"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    return doc.importNode(parseXml(xml).documentElement, true);
  }
  const fontOf = tr => {
    const r = all(tr, 'rPr').find(x => x.parentNode.localName === 'r');
    const out = el(doc, 'rPr');
    if (r) kids(r, 'rFonts').concat(kids(r, 'sz'), kids(r, 'szCs')).forEach(x => out.appendChild(x.cloneNode(true)));
    return out;
  };
  async function writeCell(tc, entries, rPr) {
    const existing = textOf(tc);
    if (!existing && !all(tc, 'drawing').length) kids(tc, 'p').forEach(p => tc.removeChild(p));
    for (const e of entries) {
      tc.appendChild(makeP(doc, e.text, rPr));
      for (const id of e.photos) { const p = await picture(id); if (p) tc.appendChild(p); }
    }
    if (!kids(tc, 'p').length) tc.appendChild(el(doc, 'p'));
  }

  /* 1. Datos generales */
  const val = f => insp.data[f.id] || '';
  const show = f => f.type === 'date' && val(f) ? val(f).split('-').reverse().join('-') : val(f);
  for (const f of form.fields) {
    if (f.t === undefined || f.pdfOnly || !val(f)) continue;   /* pdfOnly: solo va en el PDF */
    const tbl = tables[f.t], tr = tbl && kids(tbl, 'tr')[f.r], tc = tr && kids(tr, 'tc')[f.c];
    if (tc) setCell(doc, tc, show(f));
  }
  const find = re => { const f = form.fields.find(x => !x.pdfOnly && re.test(x.id) && val(x)); return f ? val(f) : ''; };
  /* Textos de la portada que se reemplazan (cada plantilla de norma usa los suyos; se comparan sin importar mayúsculas ni espacios dobles) */
  const edificio = find(/\/ Edificio$/i), direccion = find(/GENERALES \/ Dirección$/i), equipos = find(/\/ Equipos$/i) && 'Ascensores ' + find(/\/ Equipos$/i);
  const cover = {
    'nombre edificio': edificio, 'comunidad edificio': edificio,
    'dirección, comuna, ciudad': direccion, 'ciudad, comuna': direccion,
    'ascensores xxa y xxa': equipos, 'ascensores 00 y 00': equipos
  };
  const coverKey = s => s.trim().replace(/\s+/g, ' ').toLowerCase();
  all(doc, 'p').forEach(p => {
    const s = Array.from(p.getElementsByTagNameNS(W, 't')).map(t => t.textContent).join('');
    if (cover[coverKey(s)]) { setParagraph(doc, p, cover[coverKey(s)]); return; }
    if (s.includes('{{')) {
      const out = s.replace(/\{\{([^{}]+)\}\}/g, (m, k) => {
        const f = form.fields.find(x => x.label === k.trim());
        return f ? (f.pdfOnly ? '' : show(f)) : m;
      });
      if (out !== s) setParagraph(doc, p, out);
    }
  });

  /* 2. Puntos marcados NO */
  const noItems = [];
  form.sections.forEach(sec => sec.items.forEach(it => {
    const a = insp.answers[it.id];
    if (a && a.v === 'NO') noItems.push({ it, sec, key: normKey(it.word || it.code), entry: { text: (a.obs || '').trim() || it.text, photos: a.photos || [] } });
  }));
  const allKeys = new Set(form.sections.flatMap(s => s.items.map(i => normKey(i.word || i.code))).filter(Boolean));

  let pointsTable = null, best = 0;
  tables.forEach(t => {
    const n = kids(t, 'tr').filter(tr => { const c = kids(tr, 'tc'); return c.length >= 3 && allKeys.has(normKey(textOf(c[0]))); }).length;
    if (n > best) { best = n; pointsTable = t; }
  });

  /* Evita que el texto y su foto queden en páginas distintas */
  const noSplit = tr => {
    let pr = kids(tr, 'trPr')[0];
    if (!pr) { pr = el(doc, 'trPr'); tr.insertBefore(pr, kids(tr, 'tc')[0]); }
    if (!kids(pr, 'cantSplit').length) pr.appendChild(el(doc, 'cantSplit'));
  };
  const done = new Set(), filledRows = new Set();
  if (pointsTable) {
    let zoneTitle = '';
    for (const tr of kids(pointsTable, 'tr')) {
      const c = kids(tr, 'tc');
      if (c.length < 3) { if (c.length === 1 && textOf(c[0])) zoneTitle = textOf(c[0]); continue; }
      const k = normKey(textOf(c[0]));
      const hits = noItems.filter(x => x.key && x.key === k && !done.has(x) && (!x.it.zone || new RegExp(x.it.zone, 'i').test(zoneTitle)));
      if (!hits.length) continue;
      await writeCell(c[c.length - 1], hits.map(h => h.entry), fontOf(c[1]));
      noSplit(tr);
      hits.forEach(h => done.add(h));
      filledRows.add(tr);
      report.placed += hits.length;
    }
  }
  /* Etiquetas {{15.11}} en cualquier parte */
  for (const p of all(doc, 'p')) {
    const s = Array.from(p.getElementsByTagNameNS(W, 't')).map(t => t.textContent).join('');
    const m = s.match(/\{\{\s*([^{}]+?)\s*\}\}/);
    if (!m || /^OBS\s/i.test(m[1])) continue;
    const hits = noItems.filter(x => x.key === normKey(m[1]));
    if (!hits.length && !allKeys.has(normKey(m[1]))) continue;
    setParagraph(doc, p, s.replace(m[0], hits.map(h => h.entry.text).join('\n')));
    let after = p;
    for (const h of hits) {
      for (const id of h.entry.photos) { const pic = await picture(id); if (pic) { after.parentNode.insertBefore(pic, after.nextSibling); after = pic; } }
      if (!done.has(h)) { done.add(h); report.placed++; }
    }
    let row = p; while (row && row.localName !== 'tr') row = row.parentNode;
    if (row && hits.length) filledRows.add(row);
  }

  /* 3. Observaciones por módulo, generales, y puntos NO que no existen en la plantilla */
  const rest = noItems.filter(x => !done.has(x));
  report.unplaced = rest.map(x => x.it.code || x.it.text);
  const filled = list => (list || []).filter(g => g.text.trim() || g.photos.length).map(g => ({ text: g.text.trim(), photos: g.photos }));
  const general = [];
  let number = 0;
  for (const sec of form.sections) {
    const list = rest.filter(x => x.sec === sec).map(x => ({ text: `Punto ${x.it.code}: ${x.entry.text}`, photos: x.entry.photos }));
    const own = filled(insp.modGeneral?.[sec.id]);
    /* Una etiqueta {{OBS Cabina}} en la plantilla decide dónde va ese módulo */
    const tag = all(doc, 'p').find(p => {
      const m = Array.from(p.getElementsByTagNameNS(W, 't')).map(t => t.textContent).join('').trim().match(/^\{\{\s*OBS\s+(.+?)\s*\}\}$/i);
      return m && norm(m[1]) === norm(sec.name);
    });
    if (tag) {
      for (const g of own) {
        tag.parentNode.insertBefore(makeP(doc, g.text), tag);
        for (const id of g.photos) { const p = await picture(id); if (p) tag.parentNode.insertBefore(p, tag); }
      }
      if (tag.parentNode.localName === 'tc' && kids(tag.parentNode, 'p').length === 1) tag.parentNode.appendChild(el(doc, 'p'));
      tag.parentNode.removeChild(tag);
    } else list.push(...own);
    if (list.length) general.push({ title: sec.name }, ...list.map(g => Object.assign(g, { n: ++number })));
  }
  const last = filled(insp.general);
  if (last.length) general.push({ title: 'GENERALES' }, ...last.map(g => Object.assign(g, { n: ++number })));
  let obsDone = false;
  for (const t of tables) {
    const rows = kids(t, 'tr');
    const h = rows.findIndex(tr => { const s = kids(tr, 'tc').map(textOf).join('|').toUpperCase(); return s.includes('OBSERVACION') && s.includes('REGISTRO'); });
    if (h < 0) continue;
    const blanks = [];
    for (let i = h + 1; i < rows.length && kids(rows[i], 'tc').length === 3; i++) blanks.push(rows[i]);
    if (!blanks.length) continue;
    const model = blanks[0].cloneNode(true), end = blanks[blanks.length - 1].nextSibling;
    blanks.forEach(b => t.removeChild(b));
    for (let i = 0; i < general.length; i++) {
      const tr = model.cloneNode(true), c = kids(tr, 'tc'), rPr = fontOf(rows[h - 1] || rows[h]);
      t.insertBefore(tr, end);
      if (general[i].title) {
        /* Fila de título que separa cada módulo */
        setCell(doc, c[0], '');
        const span = kids(tr, 'tc').reduce((n, tc) => n + +(all(tc, 'gridSpan')[0]?.getAttribute('w:val') || 1), 0);
        const width = kids(tr, 'tc').reduce((n, tc) => n + +(all(tc, 'tcW')[0]?.getAttribute('w:w') || 0), 0);
        const tc = c[0], tcPr = kids(tc, 'tcPr')[0] || tc.insertBefore(el(doc, 'tcPr'), tc.firstChild);
        Array.from(tcPr.children).filter(x => ['gridSpan', 'tcW'].includes(x.localName)).forEach(x => tcPr.removeChild(x));
        tcPr.insertBefore(el(doc, 'gridSpan', { val: String(span) }), tcPr.firstChild);
        tcPr.insertBefore(el(doc, 'tcW', { w: String(width), type: 'dxa' }), tcPr.firstChild);
        c.slice(1).forEach(x => tr.removeChild(x));
        const bold = rPr.cloneNode(true); /* <w:b> va justo después de la fuente */
        bold.insertBefore(el(doc, 'b'), Array.from(bold.children).find(x => x.localName !== 'rFonts') || null);
        kids(tc, 'p').forEach(p => tc.removeChild(p));
        const p = makeP(doc, general[i].title, bold, 'center');
        kids(p, 'pPr')[0].insertBefore(el(doc, 'keepNext'), kids(p, 'pPr')[0].firstChild);
        tc.appendChild(p);
        noSplit(tr);
        continue;
      }
      setCell(doc, c[0], String(general[i].n));
      await writeCell(c[1], [{ text: general[i].text, photos: [] }], rPr);
      await writeCell(c[2], [{ text: '', photos: general[i].photos }], rPr);
      noSplit(tr);
    }
    if (!general.length) t.insertBefore(model, end);
    obsDone = true;
    break;
  }
  if (!obsDone && general.length) {
    const sect = kids(body, 'sectPr')[0];
    body.insertBefore(makeP(doc, 'OBSERVACIONES GENERALES'), sect);
    for (const g of general) {
      body.insertBefore(makeP(doc, g.title || g.text), sect);
      for (const id of g.photos || []) { const p = await picture(id); if (p) body.insertBefore(p, sect); }
    }
  }

  /* 4. Puntos del informe.
     - Con "solo NO": quedan los puntos con NO y los puntos fijos de la norma.
     - Un módulo (Punto N) que se queda sin ningún punto NO se mantiene con su encabezado y una fila "Sin Observaciones."
     - Las filas "Sin Observaciones." que traiga la plantilla se reemplazan por las que corresponden. */
  report.fixedMissing = [];
  if (pointsTable) {
    const rows = kids(pointsTable, 'tr');
    const cellsOf = tr => kids(tr, 'tc');
    const isHeader = tr => { const c = cellsOf(tr); return c.length >= 3 && /GENERALIDADES/i.test(textOf(c[1])); };
    const isSinObs = tr => { const c = cellsOf(tr); return c.length >= 3 && /^sin observaciones\.?$/i.test(textOf(c[1]).trim()); };
    const isItem = tr => {
      const c = cellsOf(tr);
      if (c.length < 3 || isHeader(tr)) return false;
      const code = textOf(c[0]);
      return /^(\d+([.,]\d+)+|numeral|num\b)/i.test(code) || allKeys.has(normKey(code));
    };
    const fixedCodes = fixedPoints(form), fixedKeys = new Set(fixedCodes.map(normKey));
    const present = new Set(rows.filter(isItem).map(r => normKey(textOf(cellsOf(r)[0]))));
    report.fixedMissing = fixedCodes.filter(code => !present.has(normKey(code)));

    const setJc = (p, val) => {
      const pPr = kids(p, 'pPr')[0] || p.insertBefore(el(doc, 'pPr'), p.firstChild);
      kids(pPr, 'jc').forEach(x => pPr.removeChild(x));
      const after = ['textDirection', 'textAlignment', 'textboxTightWrap', 'outlineLvl', 'divId', 'cnfStyle', 'rPr', 'sectPr', 'pPrChange'];
      pPr.insertBefore(el(doc, 'jc', { val }), Array.from(pPr.children).find(x => after.includes(x.localName)) || null);
    };
    const model = rows.find(isSinObs) || rows.find(isItem);
    const sinObsRow = () => {
      const tr = model.cloneNode(true), c = cellsOf(tr);
      kids(tr, 'trPr').forEach(x => kids(x, 'cantSplit').forEach(y => x.removeChild(y)));
      setCell(doc, c[0], ''); setCell(doc, c[1], 'Sin Observaciones.'); setCell(doc, c[2], '');
      setJc(kids(c[1], 'p')[0], 'center');
      return tr;
    };

    const remove = new Set(), empty = [];
    rows.forEach((tr, i) => {
      if (!isHeader(tr)) return;
      const section = [];
      for (let j = i + 1; j < rows.length && !isHeader(rows[j]); j++) {
        const r = rows[j], c = cellsOf(r);
        if (isSinObs(r)) remove.add(r);
        else if (isItem(r)) section.push(r);
        else if (c.length >= 3 && !c.map(textOf).join('') && !all(r, 'drawing').length) remove.add(r);
        else if (c.length >= 3) break;
      }
      let kept = 0;
      section.forEach(r => {
        const keep = !opts.onlyNo || filledRows.has(r) || fixedKeys.has(normKey(textOf(cellsOf(r)[0])));
        if (keep) kept++; else remove.add(r);
      });
      if (!kept && model) empty.push(tr);
    });
    remove.forEach(r => r.parentNode && r.parentNode.removeChild(r));
    empty.forEach(tr => tr.parentNode.insertBefore(sinObsRow(), tr.nextSibling));
  }

  if (!/Extension="jpg"/i.test(types)) types = types.replace('<Default ', '<Default Extension="jpg" ContentType="image/jpeg"/><Default ');
  let out = new XMLSerializer().serializeToString(doc);
  if (!out.startsWith('<?xml')) out = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + out;
  zip.file('word/document.xml', out);
  zip.file('word/_rels/document.xml.rels', rels);
  zip.file('[Content_Types].xml', types);
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  return { blob, report };
}

/* ---------- PDF con el checklist completo ---------- */
async function makePdf(form, insp, photoStore, title) {
  const pdf = new jspdf.jsPDF({ unit: 'mm', format: 'a4' });
  const clean = s => String(s || '').replace(/≥/g, '>=').replace(/≤/g, '<=').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[–—]/g, '-').replace(/[^\x20-\xff\n]/g, '');
  pdf.setFontSize(14); pdf.text(clean(form.name + ' - Checklist completo'), 12, 14);
  pdf.setFontSize(10); pdf.text(clean(title), 12, 20);
  const table = (opts) => { pdf.autoTable(Object.assign({ styles: { fontSize: 8, cellPadding: 1.5 }, headStyles: { fillColor: [31, 78, 140] }, margin: { left: 12, right: 12 } }, opts)); return pdf.lastAutoTable.finalY; };
  let y = table({ startY: 24, head: [['Dato', 'Valor']], body: form.fields.map(f => [clean(f.group + ' / ' + f.label), clean(insp.data[f.id] || f.def)]), columnStyles: { 0: { cellWidth: 80 } } });
  const photos = [];
  for (const s of form.sections) {
    const body = s.items.map(it => {
      const a = insp.answers[it.id] || {};
      (a.photos || []).forEach(id => photos.push({ id, label: it.code + ' - ' + s.name }));
      return [clean(it.code), clean(it.text), a.v || '-', clean(a.obs)];
    });
    y = table({ startY: y + 5, head: [[{ content: clean(s.name), colSpan: 4 }], ['Punto', 'Pregunta', 'Resp.', 'Observación']], body, columnStyles: { 0: { cellWidth: 20 }, 2: { cellWidth: 12, halign: 'center' }, 3: { cellWidth: 55 } } });
    const own = (insp.modGeneral?.[s.id] || []).filter(g => g.text.trim() || g.photos.length);
    if (own.length) y = table({ startY: y + 2, head: [['N°', clean('Observaciones generales - ' + s.name)]], body: own.map((g, i) => { g.photos.forEach(id => photos.push({ id, label: s.name + ' obs. ' + (i + 1) })); return [i + 1, clean(g.text)]; }), columnStyles: { 0: { cellWidth: 12 } } });
  }
  const gen = insp.general.filter(g => g.text.trim() || g.photos.length);
  if (gen.length) table({ startY: y + 5, head: [['N°', 'Observaciones generales']], body: gen.map((g, i) => { g.photos.forEach(id => photos.push({ id, label: 'Obs. general ' + (i + 1) })); return [i + 1, clean(g.text)]; }), columnStyles: { 0: { cellWidth: 12 } } });
  for (let i = 0; i < photos.length; i++) {
    if (i % 6 === 0) pdf.addPage();
    const ph = await photoStore(photos[i].id);
    if (!ph) continue;
    const x = 12 + (i % 2) * 95, top = 12 + Math.floor((i % 6) / 2) * 93;
    const s = Math.min(90 / ph.w, 82 / ph.h);
    pdf.addImage(new Uint8Array(await ph.blob.arrayBuffer()), 'JPEG', x, top, ph.w * s, ph.h * s);
    pdf.setFontSize(8); pdf.text(clean(photos[i].label), x, top + 87);
  }
  return pdf.output('blob');
}
