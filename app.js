import { initializeApp } from './firebase/firebase-app.js';
import { initializeAuth, getAuth, inMemoryPersistence, connectAuthEmulator, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut } from './firebase/firebase-auth.js';
import { getFirestore, connectFirestoreEmulator, collection, doc, getDoc, getDocs, onSnapshot, query, where, runTransaction, writeBatch, updateDoc, setDoc, serverTimestamp } from './firebase/firebase-firestore.js';
import { config } from './config.js';

const $ = q => document.querySelector(q), LOGO = $('#lg').innerHTML;
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const hoy = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' }).format(new Date());
const fecha = (f, o) => new Date(f + 'T12:00').toLocaleDateString('es-ES', o || { weekday: 'long', day: 'numeric', month: 'long' });
const corta = f => fecha(f, { day: 'numeric', month: 'long' }), may = s => s[0].toUpperCase() + s.slice(1);

// ---------- Conexión. La cuenta normal se recuerda en el móvil; la de administrador, no.
function conecta(nombre, recordar) {
  const app = initializeApp(config, nombre);
  const auth = recordar ? getAuth(app) : initializeAuth(app, { persistence: inMemoryPersistence }), db = getFirestore(app);
  if (config.local) { connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true }); connectFirestoreEmulator(db, '127.0.0.1', 8080); }
  return { auth, db };
}
const ADMIN = 'admin@cafe.invalid', correo = x => `ext${x}@cafe.invalid`, clave = x => `cafe-${x}`, extOk = x => /^\d{2,9}$/.test(x);
const listo = !!config.projectId, U = listo && conecta('usuario', true);
let J = null; // conexión de administrador, solo mientras la página está abierta

let E = { g: [], dias: [], toma: {} }, yo = null, yoId = null, vista = 'hoy', fuera = new Set(), corr = false, tm, deshacer = null, bajas = [], carga = { p: false, d: false }, ocupado = false;
const per = i => E.g.find(p => p.id === i) || { id: i, n: 'Desconocido' }, dia = f => E.dias.find(d => d.f === f), jefe = () => !!yo?.admin;

function error(e) {
  console.error(e?.code || e);
  const c = String(e?.code || e?.message || '');
  if (c.includes('CAMBIADO')) return 'Otra persona lo ha cambiado mientras tanto. Revisa cómo ha quedado.';
  if (c.includes('invalid-credential') || c.includes('user-not-found') || c.includes('wrong-password')) return 'No es correcto. Revísalo.';
  if (c.includes('too-many')) return 'Demasiados intentos. Espera unos minutos.';
  if (c.includes('email-already')) return 'Esa extensión ya está en uso.';
  if (c.includes('permission')) return 'No tienes permiso para hacer eso.';
  if (c.includes('network') || c.includes('unavailable')) return 'No hay conexión. No se ha guardado nada.';
  return 'No se ha podido completar. Inténtalo otra vez.';
}
function avisa(t, fn) {
  const a = $('#aviso'); deshacer = fn || null; a.firstElementChild.textContent = t; a.lastElementChild.style.display = fn ? '' : 'none';
  a.classList.add('on'); clearTimeout(tm); tm = setTimeout(() => a.classList.remove('on'), 7000);
}
$('#aviso button').onclick = () => { $('#aviso').classList.remove('on'); deshacer?.(); };

// ---------- Turno: cafés tomados menos cafés invitados
function cuentas(dias) {
  const c = {}; E.g.forEach(p => c[p.id] = { ...p, t: 0, i: 0, u: '' });
  dias.forEach(d => { d.a.forEach(x => c[x] && c[x].t++); if (c[d.p]) { c[d.p].i += d.a.length; if (d.f > c[d.p].u) c[d.p].u = d.f; } });
  return c;
}
function orden(dias, ids) {
  const c = cuentas(dias);
  return ids.map(i => c[i]).filter(Boolean).sort((a, b) => (b.t - b.i) - (a.t - a.i) || (a.u < b.u ? -1 : a.u > b.u ? 1 : a.o - b.o));
}

// ---------- Guardar. Se comprueba la versión para no pisar lo que haya escrito otro móvil.
async function guardaDia(f, a, p, version, anulado = false) {
  const { db, auth } = f === hoy() ? U : J, por = (await getDoc(doc(db, 'cuentas', auth.currentUser.uid))).data()?.persona;
  if (!navigator.onLine) throw { code: 'network' };
  return runTransaction(db, async t => {
    const r = doc(db, 'dias', f), s = await t.get(r), v = s.exists() ? s.data().version : 0;
    if (v !== version) throw { code: 'CAMBIADO' };
    const d = { pagador: p, asistentes: a, por, en: serverTimestamp(), anulado };
    t.set(r, { ...d, version: v + 1 }); t.set(doc(db, 'cambios', `${f}_${v + 1}`), { ...d, fecha: f, version: v + 1 });
    return v + 1;
  }).catch(async e => {
    // Si otro móvil se adelanta, las reglas rechazan la escritura: se distingue de una falta de permiso.
    if (String(e?.code).includes('permission')) { const s = await getDoc(doc(db, 'dias', f)); if ((s.exists() ? s.data().version : 0) !== version) throw { code: 'CAMBIADO' }; }
    throw e;
  });
}
async function apunta(f, a, p, version) {
  if (ocupado) return; ocupado = true;
  const antes = dia(f);
  try {
    const v = await guardaDia(f, a, p, version); corr = false; pinta();
    avisa(`Apuntado: paga ${per(p).n}.`, async () => {
      try { antes ? await guardaDia(f, antes.a, antes.p, v) : await guardaDia(f, a, p, v, true); avisa('Deshecho.'); } catch (e) { avisa(error(e)); }
    });
  } catch (e) { avisa(error(e)); if (e.code === 'CAMBIADO') { corr = false; pinta(); } } finally { ocupado = false; }
}
async function altaPersona(nombre, ext, orden, admin) {
  const t = conecta('alta' + Date.now() + Math.random(), false);
  const { user } = await createUserWithEmailAndPassword(t.auth, correo(ext), clave(ext));
  const p = doc(collection(J.db, 'personas')), b = writeBatch(J.db);
  b.set(p, { nombre, activo: true, orden, admin: !!admin }); b.set(doc(J.db, 'cuentas', user.uid), { persona: p.id });
  if (admin) b.set(doc(J.db, 'cuentas', J.auth.currentUser.uid), { persona: p.id });
  await b.commit(); await signOut(t.auth);
}

// ---------- Pantallas
const taza = n => `<svg class="tz" viewBox="0 0 280 264" role="img" aria-label="${esc(n || 'Taza de café')}"><circle cx="132" cy="132" r="130" fill="#D5E3EA"/><circle cx="132" cy="132" r="112" fill="#E9F1F4"/><rect x="214" y="118" width="60" height="28" rx="14" fill="#fff"/><circle cx="132" cy="132" r="96" fill="#fff"/><circle cx="132" cy="132" r="84" fill="#5A3521"/><path d="M62 112a73 73 0 0 1 58-52M202 152a73 73 0 0 1-58 52" fill="none" stroke="#B98A5E" stroke-width="6" stroke-linecap="round"/>${n ? `<text x="132" y="142" text-anchor="middle" font-family="Helvetica Neue,Arial" font-weight="700" font-size="${n.length > 14 ? 14 : n.length > 8 ? 20 : 32}" fill="#fff">${esc(n)}</text>` : ''}</svg>`;
// El color de la taza orienta sobre lo que toma cada uno; si no se sabe, café solo.
const tono = t => /con leche|manchad|capuch|latte/i.test(t) ? '#C49468' : /cortad/i.test(t) ? '#8F5D3A' : /\b(t[eé]|infusi[oó]n|manzanilla|poleo)(?![a-zñáéíóú])/i.test(t) ? '#C98A2B' : '#5A3521';
const toma = i => E.toma?.[i] || '';
const gente = (l, si, dis, le) => `<div class="gente">${l.map(p => `<button ${p.id === le ? 'class="le"' : ''} data-g="${esc(p.id)}" aria-pressed="${si(p.id)}" ${dis ? 'disabled' : ''}><i style="--c:${tono(toma(p.id))}"></i><span>${esc(p.n)}</span></button>`).join('')}</div>`;
const cafes = n => `${n} ${n === 1 ? 'café' : 'cafés'}`;
const deHoy = () => { const d = dia(hoy()); return E.g.filter(p => p.on || d?.a.includes(p.id)); };
const presentes = () => deHoy().filter(p => !fuera.has(p.id)).map(p => p.id);
function vHoy() {
  const f = hoy(), d = dia(f), act = deHoy(), fijo = d && !corr, a = fijo ? d.a : presentes(), s = orden(E.dias.filter(x => x.f !== f), a)[0];
  const izq = fijo ? `<h1>Hoy paga</h1>${taza(per(d.p).n)}<p>${cafes(d.a.length)}. Lo apuntó ${esc(per(d.q).n)}.</p><div class="bt"><button class="sec" id="corr">Corregir</button></div>`
    : s ? `<h1>Hoy le toca a</h1>${taza(s.n)}<p>${s.t ? `Ha tomado ${cafes(s.t)} y ha invitado ${s.i}.` : 'Todavía no ha tomado ningún café.'}</p><div class="bt"><button class="pri" id="paga" data-p="${esc(s.id)}">Paga ${esc(s.n)}, ${cafes(a.length)}</button>${a.length > 1 ? '<button class="sec" id="otro">Paga otra persona</button>' : ''}${corr ? '<button class="sec" id="canc">Cancelar</button>' : ''}</div>`
      : `<h1>No hay nadie marcado</h1>${taza('')}<p>Marca al menos a una persona.</p>`;
  return `<div class="hoy"><section class="turno osc">${izq}</section><section class="quien"><div class="cab"><h2>${fijo ? 'Han venido' : '¿Quién ha venido?'}</h2><span class="s">${a.length} de ${act.length}</span></div><p class="s" style="margin-bottom:16px">${may(fecha(f))}. ${fijo ? '' : 'Toca a quien no esté para quitarlo.'}</p>${gente(act, i => a.includes(i), fijo, fijo ? d.p : s?.id)}</section></div>`;
}
function vTurnos() {
  const l = orden(E.dias, E.g.filter(p => p.on).map(p => p.id)), m = Math.max(1, ...l.map(x => x.t - x.i));
  return `<div class="hoja"><h1>Quién va tocando</h1><p>Cafés que cada uno tiene por devolver: los que ha tomado menos los que ha invitado.</p><ul class="lista">${l.map(x => { const s = x.t - x.i; return `<li><div><b>${esc(x.n)}</b><div class="s">Tomó ${x.t}, invitó ${x.i}. ${x.u ? 'Pagó el ' + corta(x.u) : 'Aún no ha pagado'}</div></div><div class="num">${s < 0 ? '−' + -s : s}</div><div class="pista"><i style="width:${s > 0 ? s / m * 100 : 0}%"></i></div></li>`; }).join('')}</ul><p class="s" style="margin-top:16px">Un número con signo menos significa que ha invitado de más y puede esperar.</p></div>`;
}
function vPedido() {
  if (!E.toma) return '<div class="hoja"><h1>Pedido</h1><p>Falta activar esta sección en la base de datos.</p></div>';
  const d = dia(hoy()), a = d && !corr ? d.a : presentes(), m = {}, sin = a.filter(i => !toma(i)).map(i => esc(per(i).n));
  a.filter(toma).forEach(i => { const k = toma(i).toLowerCase(); (m[k] ||= { t: toma(i), q: [] }).q.push(esc(per(i).n)); });
  const l = Object.values(m).sort((x, y) => y.q.length - x.q.length || x.t.localeCompare(y.t, 'es'));
  return `<div class="hoja"><h1>Para pedir hoy</h1><p>${cafes(a.length)}, según quién está marcado en Hoy.</p><ul class="lista" id="pedir">${l.map(x => `<li><div class="pide"><i class="mini si" style="--c:${tono(x.t)}"></i><div class="num">${x.q.length}</div><div><b>${esc(x.t)}</b><div class="s">${x.q.join(', ')}</div></div></div></li>`).join('')}${sin.length ? `<li><div class="pide"><i class="mini"></i><div class="num">${sin.length}</div><div><b>Sin apuntar</b><div class="s">${sin.join(', ')}</div></div></div></li>` : ''}</ul>
<h2>Cómo lo toma cada uno</h2><p class="s">Toca a una persona para apuntarlo o cambiarlo.</p><ul class="lista">${E.g.filter(p => p.on).map(p => `<li><button class="toma" data-t="${esc(p.id)}"><span><b>${esc(p.n)}</b><br>${esc(toma(p.id)) || 'Sin apuntar'}</span><u>${toma(p.id) ? 'Cambiar' : 'Apuntar'}</u></button></li>`).join('')}</ul></div>`;
}
function editaToma(i) {
  dlg(`<form id="ft"><h2>¿Cómo lo toma ${esc(per(i).n)}?</h2><p>Elige uno y, si hace falta, añade el detalle.</p><div class="elige">${['Solo', 'Cortado', 'Con leche', 'Manchado', 'Americano', 'Infusión'].map(x => `<button type="button" data-c="${x}">${x}</button>`).join('')}</div><input id="ct" maxlength="60" autocomplete="off" aria-label="Cómo lo toma" placeholder="Cortado con sacarina" style="margin-top:16px"><div class="err" role="alert"></div><div class="fila"><button type="button" class="sec" data-x>Cancelar</button><button class="pri">Guardar</button></div></form>`);
  $('#ct').value = toma(i);
  $('#dl').querySelectorAll('[data-c]').forEach(b => b.onclick = () => { $('#ct').value = b.dataset.c; });
  $('#ft').onsubmit = async e => {
    e.preventDefault(); const t = $('#ct').value.trim().replace(/\s+/g, ' '), b = $('#ft .pri');
    if (!navigator.onLine) return $('#ft .err').textContent = error({ code: 'network' });
    b.disabled = true;
    try { await setDoc(doc(U.db, 'gustos', i), { cafe: t, por: yoId, en: serverTimestamp() }); cierra(); avisa(t ? `Apuntado: ${per(i).n}, ${t}.` : `Borrado lo que tomaba ${per(i).n}.`); }
    catch (x) { b.disabled = false; $('#ft .err').textContent = error(x); }
  };
}
function vHist() {
  return `<div class="hoja"><h1>Quién ha pagado y cuándo</h1><p>${E.dias.length ? 'Toca un día para ver quién vino.' : 'Todavía no hay ningún día apuntado.'}</p>${jefe() ? '<div class="fila" style="margin:0 0 16px"><button class="sec" id="olv">Añadir un día olvidado</button><button class="sec" id="copia">Copiar el histórico</button></div>' : ''}<ul class="lista">${E.dias.slice().reverse().map(d => `<li style="padding:4px 16px"><button class="dia" data-d="${d.f}"><b>${esc(per(d.p).n)}</b><div class="s">${may(fecha(d.f))}</div></button><span>${cafes(d.a.length)}</span></li>`).join('')}</ul></div>`;
}
function vGrupo() {
  return `<div class="hoja"><h1>Grupo</h1><p>${jefe() ? 'Quien desactives deja de salir y de poder entrar, pero conserva su histórico.' : 'Solo el administrador puede añadir o desactivar personas.'}</p><ul class="lista">${E.g.map(p => `<li><div><b>${esc(p.n)}</b><div class="s">${p.on ? 'Sale marcado cada día' : 'Desactivado'}</div></div>${jefe() && !p.admin ? `<button class="sec" data-on="${esc(p.id)}" aria-label="${p.on ? 'Desactivar' : 'Activar'} a ${esc(p.n)}">${p.on ? 'Desactivar' : 'Activar'}</button>` : ''}</li>`).join('')}</ul>${jefe() ? '<form class="fila" id="alta"><input id="nn" maxlength="30" placeholder="Nombre" aria-label="Nombre" required><input id="ne" inputmode="numeric" placeholder="Extensión" aria-label="Extensión" required><button class="sec">Añadir persona</button></form>' : ''}</div>`;
}

function dlg(h) { const d = $('#dl'); d.innerHTML = h; if (!d.open) d.showModal(); d.querySelectorAll('[data-x]').forEach(b => b.onclick = () => d.close()); }
const cierra = () => $('#dl').close();
function abre(fn) {
  if (J) return fn();
  dlg('<form id="cl"><h2>Contraseña de administrador</h2><p>Se pide para cambiar días pasados o el grupo.</p><input id="cv" type="password" aria-label="Contraseña" autocomplete="off"><div class="err" role="alert"></div><div class="fila"><button type="button" class="sec" data-x>Cancelar</button><button class="pri">Continuar</button></div></form>');
  $('#cl').onsubmit = async e => { e.preventDefault(); try { await entraAdmin($('#cv').value); cierra(); fn(); } catch (x) { $('#cl .err').textContent = error(x); } };
}
async function entraAdmin(c) { const a = conecta('admin' + Date.now(), false); await signInWithEmailAndPassword(a.auth, ADMIN, c); J = a; }

async function ficha(f) {
  const d = dia(f), puede = f === hoy() || jefe();
  dlg(`<h2>${may(fecha(f))}</h2><p>Pagó <b>${esc(per(d.p).n)}</b>. Lo apuntó ${esc(per(d.q).n)}.</p><p>Vinieron ${d.a.length}: ${d.a.map(i => esc(per(i).n)).join(', ')}.</p><div id="ant"></div>${puede ? '' : '<p class="s">Solo el administrador puede corregir días pasados.</p>'}<div class="fila"><button class="sec" data-x>Cerrar</button>${puede ? '<button class="pri" id="ed">Corregir</button>' : ''}</div>`);
  if (puede) $('#ed').onclick = () => { if (f === hoy()) { cierra(); vista = 'hoy'; empieza(); } else abre(() => editor(f)); };
  if (d.v > 1) try {
    const l = (await getDocs(query(collection(U.db, 'cambios'), where('fecha', '==', f)))).docs.map(x => x.data()).sort((a, b) => a.version - b.version).slice(0, -1);
    if ($('#ant')) $('#ant').innerHTML = `<p class="s">Antes de corregirse:<br>${l.map(x => `${esc(per(x.por).n)} apuntó que ${x.anulado ? 'se anulaba el día' : `pagaba ${esc(per(x.pagador).n)}, ${cafes(x.asistentes.length)}`}.`).join('<br>')}</p>`;
  } catch (e) { console.error(e.code); }
}
function editor(f) {
  const v = dia(f), base = v?.v ?? bajas.find(x => x.f === f)?.v ?? 0, a = new Set(v ? v.a : E.g.filter(p => p.on).map(p => p.id)); let p = v?.p;
  const l = E.g.filter(x => x.on || a.has(x.id));
  const pin = () => {
    if (!a.has(p)) p = null;
    dlg(`<h2>${may(fecha(f))}</h2><p>¿Quién vino?</p>${gente(l, i => a.has(i))}<p style="margin-top:16px">¿Quién pagó?</p><div class="gente">${l.filter(x => a.has(x.id)).map(x => `<button data-pg="${esc(x.id)}" aria-pressed="${x.id === p}"><i></i><b style="font-weight:inherit">${esc(x.n)}</b></button>`).join('')}</div><div class="fila"><button class="sec" data-x>Cancelar</button><button class="pri" id="gd" ${p ? '' : 'disabled style="opacity:.5"'}>${p ? 'Guardar' : 'Elige quién pagó'}</button></div>`);
    $('#dl').querySelectorAll('[data-g]').forEach(b => b.onclick = () => { const i = b.dataset.g; a.has(i) ? a.delete(i) : a.add(i); pin(); });
    $('#dl').querySelectorAll('[data-pg]').forEach(b => b.onclick = () => { p = b.dataset.pg; pin(); });
    $('#gd').onclick = () => { cierra(); apunta(f, l.filter(x => a.has(x.id)).map(x => x.id), p, base); };
  }; pin();
}
function empieza() { const d = dia(hoy()); if (!d) return pinta(); fuera = new Set(E.g.filter(p => !d.a.includes(p.id)).map(p => p.id)); corr = true; pinta(); }
const versionHoy = () => dia(hoy())?.v ?? bajas.find(x => x.f === hoy())?.v ?? 0;

const marco = h => $('#app').innerHTML = `<div class="entrada osc">${LOGO}${taza('')}<h1>Café de oficina</h1>${h}</div>`;
function entrada(msg = '') {
  marco('<form id="en"><label for="ext">Tu extensión de teléfono</label><input id="ext" inputmode="numeric" maxlength="9" autocomplete="off"><div class="err" role="alert"></div><button class="pri">Entrar</button></form>');
  $('.err').textContent = msg;
  $('#en').onsubmit = async e => {
    e.preventDefault(); const x = $('#ext').value.trim(), er = $('#en .err'); if (!extOk(x)) return er.textContent = 'Escribe solo los números.';
    er.textContent = 'Entrando…';
    try { await signInWithEmailAndPassword(U.auth, correo(x), clave(x)); } catch (z) { er.textContent = /invalid-credential|user-not-found|wrong-password/.test(z.code) ? 'No encuentro esa extensión.' : error(z); }
  };
}
function instalar() {
  marco('<form id="ins"><label for="ia">Contraseña de administrador</label><input id="ia" type="password" autocomplete="off"><label for="il">Una persona por línea: nombre, extensión. El administrador, el primero.</label><textarea id="il" rows="12"></textarea><div class="err" role="alert"></div><button class="pri">Dar de alta al grupo</button></form>');
  $('#ins').onsubmit = async e => {
    e.preventDefault(); const er = $('#ins .err'), l = $('#il').value.split('\n').map(x => x.trim()).filter(Boolean).map(x => { const i = x.lastIndexOf(','); return [x.slice(0, i).trim(), x.slice(i + 1).trim()]; });
    const mal = l.find(([n, x]) => !n || n.length > 30 || !extOk(x)); if (!l.length || mal) return er.textContent = mal ? `Revisa la línea de «${mal[0] || mal[1]}».` : 'Escribe al menos una persona.';
    if (new Set(l.map(x => x[1])).size < l.length || new Set(l.map(x => x[0].toLowerCase())).size < l.length) return er.textContent = 'Hay un nombre o una extensión repetidos.';
    const b = $('#ins button'); b.disabled = true;
    try {
      await entraAdmin($('#ia').value); const ya = (await getDocs(collection(J.db, 'personas'))).docs.map(d => d.data().nombre.toLowerCase());
      for (const [i, [n, x]] of l.entries()) { if (ya.includes(n.toLowerCase())) continue; er.textContent = `Dando de alta a ${n}…`; try { await altaPersona(n, x, i, i === 0 && !ya.length); } catch (z) { z.quien = n; throw z; } }
      history.replaceState(null, '', location.pathname); arranca('Grupo creado. Ya puedes entrar con tu extensión.');
    } catch (z) { er.textContent = (z.quien ? z.quien + ': ' : '') + error(z); b.disabled = false; }
  };
}
function pinta() {
  if (!yo) return;
  if ($('#alta')?.contains(document.activeElement) && vista === 'grupo' && document.activeElement.value) return;
  const V = { hoy: ['Hoy', vHoy], turnos: ['Turnos', vTurnos], pedido: ['Pedido', vPedido], hist: ['Histórico', vHist], grupo: ['Grupo', vGrupo] }, y = scrollY;
  $('#app').innerHTML = `<header><div class="w">${LOGO}<b>${esc(yo.n)}</b><button id="sal">Salir</button></div></header><div class="na"><nav aria-label="Secciones">${Object.entries(V).map(([k, v]) => `<button data-v="${k}" ${k === vista ? 'aria-current="page"' : ''}>${v[0]}</button>`).join('')}</nav></div><main>${V[vista][1]()}</main>`;
  scrollTo(0, y);
  const on = (q, f) => { const b = $(q); if (b) b.onclick = f; }, todos = (q, f) => $('#app').querySelectorAll(q).forEach(b => b.onclick = () => f(b));
  on('#sal', () => signOut(U.auth)); todos('[data-v]', b => { vista = b.dataset.v; pinta(); scrollTo(0, 0); });
  todos('.quien [data-g]', b => { const i = b.dataset.g; fuera.has(i) ? fuera.delete(i) : fuera.add(i); pinta(); document.querySelector(`.quien [data-g="${CSS.escape(i)}"]`)?.focus({ preventScroll: true }); });
  on('#paga', e => apunta(hoy(), presentes(), e.currentTarget.dataset.p, versionHoy()));
  on('#otro', () => { const a = presentes(), v = versionHoy(); dlg(`<h2>¿Quién paga hoy?</h2><p>En orden de a quién le va tocando.</p><div class="elige">${orden(E.dias.filter(x => x.f !== hoy()), a).map(p => `<button data-o="${esc(p.id)}">${esc(p.n)}</button>`).join('')}</div><div class="fila"><button class="sec" data-x>Cancelar</button></div>`); $('#dl').querySelectorAll('[data-o]').forEach(b => b.onclick = () => { cierra(); apunta(hoy(), a, b.dataset.o, v); }); });
  on('#corr', empieza); on('#canc', () => { corr = false; pinta(); }); todos('[data-d]', b => ficha(b.dataset.d)); todos('[data-t]', b => editaToma(b.dataset.t));
  on('#copia', async () => { const t = ['Fecha\tPagó\tCafés\tVinieron', ...E.dias.map(d => [d.f, per(d.p).n, d.a.length, d.a.map(i => per(i).n).join(', ')].join('\t'))].join('\n'); try { await navigator.clipboard.writeText(t); avisa('Copiado. Pégalo en Excel.'); } catch { avisa('El navegador no ha dejado copiar.'); } });
  on('#olv', () => abre(() => {
    dlg('<form id="of"><h2>¿Qué día faltó apuntar?</h2><p>Si ese día ya existe, se abrirá para corregirlo.</p><input id="od" type="date" required aria-label="Fecha"><div class="err" role="alert"></div><div class="fila"><button type="button" class="sec" data-x>Cancelar</button><button class="pri">Continuar</button></div></form>');
    $('#od').max = hoy(); $('#of').onsubmit = e => { e.preventDefault(); const f = $('#od').value; if (f && f >= '2020-01-01' && f < hoy()) editor(f); else $('#of .err').textContent = 'Elige un día anterior a hoy.'; };
  }));
  todos('[data-on]', b => abre(async () => { const p = per(b.dataset.on); try { await updateDoc(doc(J.db, 'personas', p.id), { activo: !p.on }); } catch (e) { avisa(error(e)); } }));
  if ($('#alta')) $('#alta').onsubmit = e => {
    e.preventDefault(); const n = $('#nn').value.trim(), x = $('#ne').value.trim(); if (!n || !extOk(x)) return avisa('Escribe un nombre y una extensión numérica.');
    if (E.g.some(p => p.n.toLowerCase() === n.toLowerCase())) return avisa('Ya hay alguien con ese nombre.');
    abre(async () => { try { await altaPersona(n, x, E.g.length); $('#nn').value = $('#ne').value = ''; pinta(); avisa(`${n} ya puede entrar. Empieza con el turno a cero.`); } catch (z) { avisa(error(z)); } });
  };
}

// ---------- Arranque
let escuchas = [];
function para() { escuchas.forEach(f => f()); escuchas = []; E = { g: [], dias: [], toma: {} }; bajas = []; yo = yoId = null; J = null; corr = false; vista = 'hoy'; fuera = new Set(); carga = { p: false, d: false }; }
function llega() { if (!carga.p || !carga.d) return; yo = E.g.find(p => p.id === yoId); if (!yo) return; if (corr && !dia(hoy())) corr = false; pinta(); }
const cae = e => { const m = error(e); para(); signOut(U.auth).finally(() => entrada(m)); };
if (!listo) marco('<p>Falta conectar la aplicación con Firebase.</p>');
else if (location.hash === '#instalar') instalar();
else arranca();
function arranca(aviso = '') { onAuthStateChanged(U.auth, async u => {
  para(); if (!u) { entrada(aviso); aviso = ''; return; }
  marco('<p>Cargando…</p>');
  try { yoId = (await getDoc(doc(U.db, 'cuentas', u.uid))).data()?.persona; } catch (e) { marco(`<p>${error(e)}</p><button class="pri" style="max-width:320px">Reintentar</button>`); $('.entrada button').onclick = () => location.reload(); return; }
  if (!yoId) { await signOut(U.auth); return entrada('Esa extensión no está dada de alta.'); }
  escuchas.push(onSnapshot(collection(U.db, 'personas'), s => { E.g = s.docs.map(d => ({ id: d.id, n: d.data().nombre, on: d.data().activo, admin: d.data().admin, o: d.data().orden ?? 99 })).sort((a, b) => a.o - b.o); carga.p = true; llega(); }, cae));
  escuchas.push(onSnapshot(collection(U.db, 'dias'), s => { const l = s.docs.map(d => { const x = d.data(); return { f: d.id, p: x.pagador, a: x.asistentes, q: x.por, v: x.version, x: x.anulado }; }).sort((a, b) => a.f < b.f ? -1 : 1); E.dias = l.filter(d => !d.x); bajas = l.filter(d => d.x); carga.d = true; llega(); }, cae));
  // Si falla, solo se queda sin datos la pestaña Pedido; el resto sigue funcionando.
  escuchas.push(onSnapshot(collection(U.db, 'gustos'), s => { E.toma = Object.fromEntries(s.docs.map(d => [d.id, d.data({ serverTimestamps: 'estimate' }).cafe])); llega(); }, e => { console.error(e.code); if (!u.uid || U.auth.currentUser?.uid !== u.uid) return; E.toma = null; llega(); }));
}); }
let ultimo = hoy();
document.addEventListener('visibilitychange', () => { if (!document.hidden && hoy() !== ultimo) { ultimo = hoy(); fuera = new Set(); corr = false; $('#dl').close(); pinta(); } });
