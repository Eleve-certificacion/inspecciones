/* Usuarios y roles, empresas mantenedoras, orden de módulos y validación de los NO.
   El acceso por PIN separa perfiles en el equipo; no cifra los datos. */
'use strict';
const norm = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/* ---------- Usuarios ---------- */
const Auth = {
  user: null,
  isAdmin: () => Auth.user?.role === 'admin',
  users: () => JSON.parse(localStorage.getItem('users') || '[]'),
  save: list => localStorage.setItem('users', JSON.stringify(list)),
  async hash(pin, salt) {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + pin));
    return Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');
  },
  async add(name, role, pin) {
    name = name.trim();
    if (!name) throw new Error('Escribe el nombre del usuario');
    if (role === 'admin' && pin.length < 4) throw new Error('El PIN de administrador debe tener al menos 4 caracteres');
    const list = Auth.users();
    if (list.some(u => norm(u.name) === norm(name))) throw new Error('Ya existe un usuario con ese nombre');
    const salt = uid(), u = { id: uid(), name, role, salt, hash: pin ? await Auth.hash(pin, salt) : '' };
    Auth.save([...list, u]);
    return u;
  },
  async setPin(id, pin) {
    const list = Auth.users(), u = list.find(x => x.id === id);
    if (u.role === 'admin' && pin.length < 4) throw new Error('El PIN de administrador debe tener al menos 4 caracteres');
    u.hash = pin ? await Auth.hash(pin, u.salt) : '';
    Auth.save(list);
  },
  remember(u) {
    Auth.user = u;
    /* El inspector queda con la sesión abierta; la del administrador termina al cerrar la app */
    localStorage.removeItem('session'); sessionStorage.removeItem('session');
    if (u) (u.role === 'admin' ? sessionStorage : localStorage).setItem('session', u.id);
  },
  async login(id, pin) {
    const u = Auth.users().find(x => x.id === id);
    if (!u || (u.hash && u.hash !== await Auth.hash(pin, u.salt))) throw new Error('PIN incorrecto');
    Auth.remember(u);
  },
  restore() {
    const id = sessionStorage.getItem('session') || localStorage.getItem('session');
    Auth.user = Auth.users().find(u => u.id === id) || null;
  }
};

/* ---------- Orden de los módulos ---------- */
const MODULE_ORDER = [/^cabina$/, /sala de maquina/, /control/, /puertas? de piso/, /puertas? de cabina/, /pozo/, /escotilla/, /techo/];
function orderForm(form) {
  if (form.orderV) return false;
  const rank = s => { const i = MODULE_ORDER.findIndex(re => re.test(norm(s.name))); return i < 0 ? MODULE_ORDER.length : i; };
  form.sections.sort((a, b) => rank(a) - rank(b));
  form.orderV = 1;
  return true;
}

/* ---------- Empresas mantenedoras ---------- */
const MANT_COLS = { nombre: /^(mantenedor|empresa|nombre|razon social)/, registro: /registro/, direccion: /^direccion/, rut: /^rut/ };
const Mant = {
  list: [],
  async load() { Mant.list = (await DB.get('meta', 'mantenedoras'))?.list || []; },
  async store(list) { Mant.list = list; await DB.put('meta', { id: 'mantenedoras', list }); },
  async parse(file) {
    const buf = await file.arrayBuffer();
    let wb;
    if (/\.csv$/i.test(file.name)) {
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('windows-1252').decode(buf); }
      wb = XLSX.read(text, { type: 'string', raw: true });
    } else wb = XLSX.read(buf, { type: 'array' });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
    const h = rows.findIndex(r => r.some(c => MANT_COLS.nombre.test(norm(c))) && r.some(c => MANT_COLS.rut.test(norm(c))));
    if (h < 0) throw new Error('No encontré los encabezados Mantenedor y RUT');
    const col = {};
    for (const k in MANT_COLS) col[k] = rows[h].findIndex(c => MANT_COLS[k].test(norm(c)));
    const list = rows.slice(h + 1).map(r => Object.fromEntries(Object.keys(col).map(k => [k, col[k] < 0 ? '' : String(r[col[k]] ?? '').trim()]))).filter(m => m.nombre);
    if (!list.length) throw new Error('El archivo no tiene empresas');
    return list.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  },
  /* Campos del formulario que pertenecen a la sección EMPRESA MANTENEDORA */
  fields(form) {
    const group = form.fields.filter(f => /mantenedora/i.test(f.group));
    const by = re => group.find(f => re.test(norm(f.label)));
    return { nombre: by(/^mantenedor/), registro: by(/registro/), direccion: by(/^direccion/), rut: by(/^rut/) };
  }
};

/* ---------- Respuestas NO incompletas ---------- */
function missingNo(form, insp, from, to) {
  const out = [];
  form.sections.slice(from, to).forEach((s, n) => s.items.forEach(it => {
    const a = insp.answers[it.id];
    if (a?.v !== 'NO') return;
    const falta = [!(a.obs || '').trim() && 'comentario', !(a.photos || []).length && 'foto'].filter(Boolean);
    if (falta.length) out.push({ section: from + n, item: it, sectionName: s.name, falta: falta.join(' y ') });
  }));
  return out;
}

/* Todas las fotos de una inspección */
function inspPhotos(insp) {
  return [
    ...Object.values(insp.answers).flatMap(a => a.photos || []),
    ...insp.general.flatMap(g => g.photos),
    ...Object.values(insp.modGeneral || {}).flat().flatMap(g => g.photos)
  ];
}
