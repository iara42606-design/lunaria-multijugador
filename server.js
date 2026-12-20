// =====================================================================
//  LUNARIA · SERVIDOR MULTIJUGADOR
//  Sirve el juego (carpeta public) y la conexión en tiempo real (Socket.IO)
//  desde el mismo servicio. Las salas viven en memoria (al reiniciar se
//  borran), pero el PROGRESO de cada cuenta (monedas, compras, equipo…)
//  se guarda en la base de datos de Supabase: ver GUARDADO.md.
// =====================================================================
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const app = express();
const servidor = http.createServer(app);
const io = new Server(servidor, {
  maxHttpBufferSize: 10_000,      // ningún mensaje puede pesar más de 10 KB
  pingInterval: 10_000,
  pingTimeout: 8_000,
});

app.use(express.static(path.join(__dirname, 'public')));
app.use('/api', express.json({ limit: '4kb' }));
app.get('/salud', (_req, res) => res.send('ok'));     // para comprobar que el servidor está vivo

// Render indica el puerto en process.env.PORT. En tu compu se usa el 3000.
const PUERTO = process.env.PORT || 3000;
servidor.listen(PUERTO, () => console.log(`Lunaria escuchando en el puerto ${PUERTO}`));

// ---------------------------------------------------------------------
//  REGLAS
// ---------------------------------------------------------------------
const MAX_JUGADORES = 2;            // jugadoras por sala
const ESPERA_RECONEXION = 30_000;   // milisegundos que se guarda el lugar si alguien se desconecta
const MAX_SALAS = 300;
const LARGO_NOMBRE = 12;
const LARGO_MENSAJE = 160;
const CHAT_RAFAGA = 5;              // mensajes seguidos permitidos…
const CHAT_RECARGA_MS = 2_000;      // …y se recupera uno cada 2 segundos
const CHAT_MINIMO_MS = 600;         // tiempo mínimo entre dos mensajes
const ESTADO_MINIMO_MS = 40;        // máximo ~25 actualizaciones de posición por segundo

const MUNDO = { ancho: 1600, alto: 1240 };   // mismo tamaño que la plaza del juego
const DIRECCIONES = ['abajo', 'arriba', 'izquierda', 'derecha'];
const ESCENAS = ['plaza', 'bosque', 'posada', 'armeria', 'mundo3d', 'posada3d'];   // mundo3d / posada3d: página 3D (/mundo3d.html)
const ESCENAS_POSADA = ['posada', 'posada3d'];
// POSADA LUNAR: sillas que se pueden ocupar (mismos nombres que en el juego) y bebidas (todas gratis)
// Asientos de la posada 2D (los mismos ids que SILLAS en public/index.html) y de la posada 3D (SILLAS_3D en public/mundo3d.html)
const SILLAS_2D = ['medio-izq', 'suelta', 'medio-der', 'der-izq', 'der-der', 'borde-izq', 'banqueta-1', 'banqueta-2', 'banqueta-3'];
const SILLAS_3D = ['p3-m1-a', 'p3-m1-b', 'p3-m2-a', 'p3-m2-b', 'p3-m3-a', 'p3-m3-b', 'p3-m4-a', 'p3-m4-b', 'p3-b1', 'p3-b2', 'p3-b3'];
const SILLAS = [...SILLAS_2D, ...SILLAS_3D];
const BEBIDAS = ['cerveza', 'jugo', 'chocolatada', 'limonada', 'te', 'cafe', 'luzdeluna'];
const ACCIONES = ['tomar'];
const ACCION_MINIMO_MS = 1_500;     // como mucho un sorbo cada 1,5 segundos
const MASCOTAS = ['gato', 'perrito'];
// ARMERÍA LUNAR: precios, estadísticas y recompensas salen del catálogo central (nunca del navegador)
const CATALOGO = require('./public/armeria-catalogo.json');
const ARTICULOS = new Map(CATALOGO.articulos.map(a => [a.id, a]));
const ARMAS = [...new Set(CATALOGO.articulos.filter(a => a.tipo === 'arma').map(a => a.arma))];
const ARMAS_INICIALES = CATALOGO.articulos.filter(a => a.tipo === 'arma' && a.inicial).map(a => a.arma);
// BOUTIQUE DE ROPA: catálogo central de prendas (los precios nunca vienen del navegador)
const BOUTIQUE = require('./public/boutique-catalogo.json');
const PRENDAS = new Map(BOUTIQUE.articulos.filter(a => a.tipo !== 'conjunto').map(a => [a.id, a]));
const ESPACIOS_ROPA = ['cabello', 'ropa', 'capa', 'botas', 'accesorio'];
const LETRAS_CODIGO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // sin O, 0, I, 1 para no confundir

// INVITACIONES, CHAT PRIVADO Y GRUPOS DE MISIÓN (todo lo decide el servidor)
const INVITACION_MS = 30_000;            // una invitación sin respuesta vence a los 30 segundos
const INVITAR_MINIMO_MS = 3_000;         // tiempo mínimo entre dos invitaciones de la misma jugadora
const ESPERA_TRAS_RECHAZO_MS = 20_000;   // después de un "no", no se puede volver a invitar enseguida
const MAX_INVITACIONES_PENDIENTES = 3;
const TIPOS_INVITACION = ['charla', 'mision'];
const MAX_GRUPO = MAX_JUGADORES;
// Misiones que existen de verdad en el juego (el cliente no puede inventar otras)
const MISIONES = {
  'bosque-zarzor': { nombre: 'Liberar el bosque de Zarzor', objetivo: 'Vencer a Zarzor y liberar a los animales que encerró', dificultad: 'Media', escena: 'bosque', animales: 3 },
};
// PARTIDAS: niveles, zonas seguras, objetivos de cada misión y reglas de las peleas (archivo central)
const PARTIDA = require('./public/partida.json');
const listaMisiones = () => Object.entries(MISIONES).map(([id, m]) => ({ id, nombre: m.nombre, objetivo: m.objetivo, dificultad: m.dificultad }));

// ---------------------------------------------------------------------
//  CUENTAS Y GUARDADO PERMANENTE (Supabase: inicio de sesión + base de datos)
//  Las claves viven en las variables de entorno de Render, nunca en el código.
//  Sin estas variables el juego funciona igual, pero sin guardar (modo invitada).
// ---------------------------------------------------------------------
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_ANON_KEY = (process.env.SUPABASE_ANON_KEY || '').trim();   // clave PÚBLICA (la usa el navegador para iniciar sesión)
const DATABASE_URL = (process.env.DATABASE_URL || '').trim();              // SECRETA: contraseña de la base, solo en el servidor
const MODO_PRUEBA = process.env.MODO_PRUEBA === 'si';                      // monedas de desarrollo, separadas de las cuentas normales
const GUARDADO_ACTIVO = !!(SUPABASE_URL && SUPABASE_ANON_KEY && DATABASE_URL);
let progreso = null;
if (GUARDADO_ACTIVO) {
  const { crearProgreso, basePostgres } = require('./progreso');
  const base = basePostgres(DATABASE_URL);
  progreso = crearProgreso({ base, catalogo: CATALOGO, ropa: BOUTIQUE, misiones: MISIONES, partida: PARTIDA, entorno: MODO_PRUEBA ? 'prueba' : 'normal' });
  // crea las tablas si todavía no existen (no borra ni pisa nada)
  const leerSql = (archivo) => require('fs').readFileSync(path.join(__dirname, 'db', archivo), 'utf8');
  base.ejecutar(leerSql('001_progreso.sql')).then(() => base.ejecutar(leerSql('002_ropa.sql'))).then(() => base.ejecutar(leerSql('003_partida.sql')))
    .then(() => console.log(`Guardado permanente listo (${progreso.entorno})`))
    .catch((e) => console.error('No se pudieron preparar las tablas:', e.message));
} else {
  console.log('Guardado permanente APAGADO: faltan SUPABASE_URL, SUPABASE_ANON_KEY o DATABASE_URL (ver GUARDADO.md)');
}

// ¿De quién es esta sesión? Se lo pregunta a Supabase (nunca se confía en un id que mande el navegador).
const sesionesVistas = new Map();   // token → { id, hasta } (recuerda 60 s para no preguntar en cada pedido)
async function usuarioDeSesion(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 4096) return null;
  const vista = sesionesVistas.get(token);
  if (vista && vista.hasta > Date.now()) return vista.id;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(6000),
  });
  if (r.status === 401 || r.status === 403) return null;
  if (!r.ok) throw new Error(`Supabase respondió ${r.status}`);
  const u = await r.json();
  if (!u || typeof u.id !== 'string') return null;
  if (sesionesVistas.size > 2000) sesionesVistas.clear();
  sesionesVistas.set(token, { id: u.id, hasta: Date.now() + 60_000 });
  return u.id;
}
const pedidosPorCuenta = new Map();   // límite: 30 pedidos cada 10 segundos por cuenta
function dentroDelLimite(uid) {
  const ahora = Date.now(), p = pedidosPorCuenta.get(uid) || { desde: ahora, n: 0 };
  if (ahora - p.desde > 10_000) { p.desde = ahora; p.n = 0; }
  p.n++; pedidosPorCuenta.set(uid, p);
  if (pedidosPorCuenta.size > 5000) pedidosPorCuenta.clear();
  return p.n <= 30;
}
// Si una cuenta compró un arma, sus lugares en las salas se enteran (para poder mostrarla equipada)
function actualizarArmasEnSalas(uid, armas) {
  if (!Array.isArray(armas)) return;
  for (const sala of salas.values()) for (const j of sala.jugadores.values()) if (j.usuarioId === uid) j.armas = new Set(armas);
}
function actualizarPrendasEnSalas(uid, prendas) {
  if (!Array.isArray(prendas)) return;
  for (const sala of salas.values()) for (const j of sala.jugadores.values()) if (j.usuarioId === uid) j.prendas = new Set(prendas);
}
function conCuenta(hacer) {
  return async (req, res) => {
    if (!progreso) return res.status(503).json({ ok: false, error: 'El guardado permanente no está configurado en el servidor.' });
    const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    let uid;
    try { uid = await usuarioDeSesion(token); }
    catch (e) { return res.status(503).json({ ok: false, error: 'No se pudo comprobar tu sesión. Probá de nuevo.' }); }
    if (!uid) return res.status(401).json({ ok: false, error: 'Tu sesión venció. Volvé a iniciar sesión.' });
    if (!dentroDelLimite(uid)) return res.status(429).json({ ok: false, error: 'Demasiados pedidos seguidos. Esperá un momento.' });
    try {
      const r = await hacer(uid, req.body && typeof req.body === 'object' ? req.body : {});
      if (r && r.progreso) { actualizarArmasEnSalas(uid, r.progreso.armas); actualizarPrendasEnSalas(uid, r.progreso.prendas); }
      res.json(r);
    } catch (e) {
      console.error('Base de datos:', e.message);       // la transacción se deshizo: no quedó nada a medias
      res.status(503).json({ ok: false, error: req.method === 'GET' ? 'No se pudo leer la base de datos. No se borró ni se cambió nada.' : 'No se pudo guardar. No se cambió nada: probá de nuevo.' });
    }
  };
}
// Lo que el navegador necesita para mostrar el inicio de sesión (la clave anon es pública por diseño)
app.get('/api/config', (_req, res) => res.json({
  guardado: GUARDADO_ACTIVO, supabaseUrl: GUARDADO_ACTIVO ? SUPABASE_URL : null,
  supabaseAnonKey: GUARDADO_ACTIVO ? SUPABASE_ANON_KEY : null, modoPrueba: MODO_PRUEBA,
}));
app.get('/api/progreso', conCuenta((uid) => progreso.cargar(uid)));
app.post('/api/perfil', conCuenta((uid, b) => progreso.guardarPerfil(uid, b)));
app.post('/api/comprar', conCuenta((uid, b) =>   // armería o boutique, según el artículo
  (typeof b.articulo === 'string' && BOUTIQUE.articulos.some(a => a.id === b.articulo) ? progreso.comprarRopa(uid, b.opId, b.articulo) : progreso.comprar(uid, b.opId, b.articulo))));
app.post('/api/recompensa', conCuenta((uid, b) => progreso.recompensa(uid, b.opId, b.mision, b.encuentro)));
app.post('/api/encuentro', conCuenta((uid, b) => progreso.empezarEncuentro(uid, b.opId, b.mision)));            // empieza una pelea
app.post('/api/encuentro/abandonar', conCuenta((uid, b) => progreso.abandonarEncuentro(uid, b.encuentro)));   // la pelea se cortó
app.post('/api/lugar', conCuenta((uid, b) => progreso.llegarA(uid, b.zona)));                                // zona desbloqueada y punto seguro
app.post('/api/municion', conCuenta((uid, b) => progreso.recogerMunicion(uid, b.paquete)));
app.post('/api/balas', conCuenta((uid, b) => progreso.usarBalas(uid, b.opId, b.gastadas)));

// En una sala: si viene una sesión, el lugar queda unido a la cuenta (para validar sus armas)
async function vincularCuenta(jugador, sesion) {
  if (!progreso || !sesion) return;
  try {
    const uid = await usuarioDeSesion(sesion);
    if (!uid) return;
    jugador.usuarioId = uid;
    jugador.armas = new Set(await progreso.armasDe(uid));
    jugador.prendas = new Set(await progreso.prendasDe(uid));
  } catch (e) { console.error('No se pudo vincular la cuenta a la sala:', e.message); }
}

const salas = new Map();   // código → { codigo, jugadores: Map(id → jugador) }

// ---------------------------------------------------------------------
//  LIMPIEZA Y VALIDACIÓN (nunca se confía en lo que manda el navegador)
// ---------------------------------------------------------------------
function limpiarTexto(valor, maximo) {
  if (typeof valor !== 'string') return '';
  return valor
    .normalize('NFC')
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g, '')   // caracteres invisibles o de control
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maximo);
}
const numeroEntre = (v, min, max, siNo) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : siNo);
const unoDe = (v, lista, siNo) => (lista.includes(v) ? v : siNo);

// Ropa equipada: un id del catálogo por espacio (que la tenga se revisa en 'estado')
function validarRopa(r) {
  const limpia = {};
  if (!r || typeof r !== 'object' || Array.isArray(r)) return limpia;
  for (const espacio of ESPACIOS_ROPA) {
    const p = typeof r[espacio] === 'string' ? PRENDAS.get(r[espacio]) : null;
    if (p && p.espacio === espacio) limpia[espacio] = p.id;
  }
  return limpia;
}
function validarApariencia(a = {}) {
  return {
    conjunto: Number.isInteger(a.conjunto) && a.conjunto >= 0 && a.conjunto < 10 ? a.conjunto : 0,
    mascota: unoDe(a.mascota, MASCOTAS, 'gato'),
    arma: unoDe(a.arma, ARMAS, 'espada'),
    ropa: validarRopa(a.ropa),
  };
}
function validarEstado(e = {}, sala = null, jugadorId = null) {
  const escena = unoDe(e.escena, ESCENAS, 'plaza');
  // la silla solo vale si el servidor se la reservó a esta jugadora
  const enPosada = ESCENAS_POSADA.includes(escena);
  const silla = sala && enPosada && typeof e.silla === 'string' && sala.asientos.get(e.silla) === jugadorId ? e.silla : null;
  return {
    x: Math.round(numeroEntre(e.x, 0, MUNDO.ancho, 800)),
    y: Math.round(numeroEntre(e.y, 0, MUNDO.alto, 900)),
    dir: unoDe(e.dir, DIRECCIONES, 'abajo'),
    caminando: e.caminando === true,
    escena,
    silla,
    bebida: enPosada ? unoDe(e.bebida, BEBIDAS, null) : null,
    conversando: enPosada && silla !== null && e.conversando === true,
  };
}
const mapaAsientos = (sala) => Object.fromEntries(sala.asientos);

// Libera la silla de una jugadora (si tenía) y avisa a la sala
function liberarAsiento(sala, jugadorId) {
  let cambio = false;
  for (const [silla, id] of sala.asientos) if (id === jugadorId) { sala.asientos.delete(silla); cambio = true; }
  if (cambio) io.to(sala.codigo).emit('asientos', mapaAsientos(sala));
}
function limpiarCodigo(c) {
  return typeof c === 'string' ? c.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) : '';
}
function limpiarToken(t) {
  return typeof t === 'string' && /^[A-Za-z0-9]{16,64}$/.test(t) ? t : null;
}
function idAlAzar(largo, letras = 'abcdefghijklmnopqrstuvwxyz0123456789') {
  let s = '';
  for (let i = 0; i < largo; i++) s += letras[Math.floor(Math.random() * letras.length)];
  return s;
}
function codigoNuevo() {
  for (let i = 0; i < 50; i++) {
    const c = idAlAzar(4, LETRAS_CODIGO);
    if (!salas.has(c)) return c;
  }
  return null;
}
const responder = (ack, datos) => { if (typeof ack === 'function') ack(datos); };

// Lo que las demás pueden ver de una jugadora (sin su token secreto ni datos personales)
function publico(j, sala) {
  return { id: j.id, nombre: j.nombre, apariencia: j.apariencia, estado: j.estado, conectado: j.conectado, social: estadoSocial(sala, j) };
}
function listaDeLaSala(sala, menosId) {
  return [...sala.jugadores.values()].filter(j => j.id !== menosId).map(j => publico(j, sala));
}

// ---------------------------------------------------------------------
//  INVITACIONES, CHAT PRIVADO Y GRUPOS
// ---------------------------------------------------------------------
const socketDe = (j) => (j && j.conectado && j.socketId ? io.sockets.sockets.get(j.socketId) : null);
function enviarA(j, evento, datos) { const s = socketDe(j); if (s) s.emit(evento, datos); }
const grupoDe = (sala, id) => [...sala.grupos.values()].find(g => g.miembros.has(id)) || null;
const charlaDe = (sala, id) => [...sala.charlas.values()].find(c => c.a === id || c.b === id) || null;
const charlaEntre = (sala, a, b) => [...sala.charlas.values()].find(c => (c.a === a && c.b === b) || (c.a === b && c.b === a)) || null;
const seBloquean = (a, b) => a.bloqueados.has(b.id) || b.bloqueados.has(a.id);

// disponible · ocupado (en un chat privado o armando grupo) · en-mision · desconectado
function estadoSocial(sala, j) {
  if (!sala) return 'disponible';
  if (!j.conectado) return 'desconectado';
  const g = grupoDe(sala, j.id);
  if (g && g.iniciada) return 'en-mision';
  if (g || charlaDe(sala, j.id)) return 'ocupado';
  return 'disponible';
}
function avisarEstados(sala) {
  const estados = Object.fromEntries([...sala.jugadores.values()].map(j => [j.id, estadoSocial(sala, j)]));
  io.to(sala.codigo).emit('estados-sociales', estados);
}

// Lo que recibe la destinataria (nombres y misión salen del servidor, nunca del cliente)
function datosDeInvitacion(sala, inv) {
  const de = sala.jugadores.get(inv.de);
  const datos = { id: inv.id, tipo: inv.tipo, de: { id: de.id, nombre: de.nombre }, restante: Math.max(0, inv.vence - Date.now()) };
  if (inv.tipo === 'mision') {
    const m = MISIONES[inv.mision], g = grupoDe(sala, de.id);
    const participantes = (g ? [...g.miembros.keys()] : [de.id]).map(id => sala.jugadores.get(id)?.nombre).filter(Boolean);
    datos.mision = { id: inv.mision, nombre: m.nombre, objetivo: m.objetivo, dificultad: m.dificultad, participantes };
  }
  return datos;
}
// resultado: aceptada · rechazada · cancelada · expirada
function terminarInvitacion(sala, inv, resultado, motivo = null) {
  clearTimeout(inv.temporizador);
  if (!sala.invitaciones.delete(inv.id)) return;
  const de = sala.jugadores.get(inv.de), para = sala.jugadores.get(inv.para);
  enviarA(de, 'invitacion-resultado', { id: inv.id, tipo: inv.tipo, resultado, motivo, para: para ? { id: para.id, nombre: para.nombre } : null });
  enviarA(para, 'invitacion-cerrada', { id: inv.id, resultado, motivo });
}
function cancelarInvitacionesDe(sala, id, motivo, soloCon = null) {
  for (const inv of [...sala.invitaciones.values()])
    if ((inv.de === id || inv.para === id) && (!soloCon || inv.de === soloCon || inv.para === soloCon)) terminarInvitacion(sala, inv, 'cancelada', motivo);
}

function abrirCharla(sala, a, b) {
  const ch = { id: idAlAzar(12), a: a.id, b: b.id };
  sala.charlas.set(ch.id, ch);
  enviarA(a, 'charla-abierta', { id: ch.id, con: { id: b.id, nombre: b.nombre } });
  enviarA(b, 'charla-abierta', { id: ch.id, con: { id: a.id, nombre: a.nombre } });
}
function cerrarCharla(sala, ch, motivo, porId = null) {
  if (!sala.charlas.delete(ch.id)) return;
  const por = sala.jugadores.get(porId);
  for (const id of [ch.a, ch.b]) enviarA(sala.jugadores.get(id), 'charla-cerrada', { id: ch.id, motivo, por: por ? por.nombre : null, fuiYo: id === porId });
}

function datosDeGrupo(sala, g) {
  const m = MISIONES[g.mision];
  return { id: g.id, iniciada: g.iniciada, mision: { id: g.mision, nombre: m.nombre, objetivo: m.objetivo, dificultad: m.dificultad },
    miembros: [...g.miembros].map(([id, d]) => { const j = sala.jugadores.get(id); return { id, nombre: j ? j.nombre : '?', listo: d.listo, conectado: !!(j && j.conectado) }; }) };
}
function avisarGrupo(sala, g) { const datos = datosDeGrupo(sala, g); for (const id of g.miembros.keys()) enviarA(sala.jugadores.get(id), 'grupo', datos); }
function quitarDeGrupo(sala, id, motivo) {
  const g = grupoDe(sala, id);
  if (!g) return;
  g.miembros.delete(id);
  const quien = sala.jugadores.get(id);
  enviarA(quien, 'grupo-fin', { id: g.id, motivo: 'saliste' });
  if (g.miembros.size < 2) {                  // un grupo de una sola no sirve: se deshace
    sala.grupos.delete(g.id);
    for (const otro of g.miembros.keys()) enviarA(sala.jugadores.get(otro), 'grupo-fin', { id: g.id, motivo, nombre: quien ? quien.nombre : null });
  } else {
    if (!g.iniciada) for (const d of g.miembros.values()) d.listo = false;   // cambió el grupo: todas confirman de nuevo
    avisarGrupo(sala, g);
  }
}
function unirAGrupo(sala, invitadora, invitada, mision) {
  let g = grupoDe(sala, invitadora.id);
  if (!g) { g = { id: idAlAzar(12), mision, miembros: new Map([[invitadora.id, { listo: false }]]), iniciada: false }; sala.grupos.set(g.id, g); }
  g.miembros.set(invitada.id, { listo: false });
  for (const d of g.miembros.values()) d.listo = false;
  avisarGrupo(sala, g);
}

// Al desconectarse o salir: nada queda colgado
function limpiarSocial(sala, jugador, motivo) {
  cancelarInvitacionesDe(sala, jugador.id, motivo);
  const ch = charlaDe(sala, jugador.id);
  if (ch) cerrarCharla(sala, ch, motivo, jugador.id);
  quitarDeGrupo(sala, jugador.id, motivo);
}

function quitarJugador(sala, jugador, motivo) {
  clearTimeout(jugador.temporizador);
  limpiarSocial(sala, jugador, 'desconexion');
  liberarAsiento(sala, jugador.id);
  sala.jugadores.delete(jugador.id);
  io.to(sala.codigo).emit('jugador-salio', { id: jugador.id, nombre: jugador.nombre, motivo });
  if (sala.jugadores.size === 0) salas.delete(sala.codigo);
  else avisarEstados(sala);
}

function entrarALaSala(socket, sala, jugador) {
  socket.join(sala.codigo);
  socket.data.sala = sala.codigo;
  socket.data.jugadorId = jugador.id;
  jugador.socketId = socket.id;
  jugador.conectado = true;
}

// ---------------------------------------------------------------------
//  CONEXIONES
// ---------------------------------------------------------------------
io.on('connection', (socket) => {
  const salaActual = () => salas.get(socket.data.sala);
  const yo = () => salaActual()?.jugadores.get(socket.data.jugadorId);

  function nuevoJugador(datos) {
    return {
      id: idAlAzar(10),
      token: limpiarToken(datos.token) || idAlAzar(24),
      nombre: limpiarTexto(datos.nombre, LARGO_NOMBRE),
      apariencia: { ...validarApariencia(datos.apariencia), ropa: {} },   // la ropa se muestra recién cuando se comprueba su cuenta
      estado: validarEstado(datos.estado),
      conectado: true,
      chat: { fichas: CHAT_RAFAGA, recarga: Date.now(), ultimo: 0, ultimoTexto: '' },
      chatPrivado: { fichas: CHAT_RAFAGA, recarga: Date.now(), ultimo: 0, ultimoTexto: '' },
      bloqueados: new Set(),      // ids de jugadoras que esta jugadora bloqueó
      ultimaInvitacion: 0,
      rechazos: new Map(),        // 'id:tipo' → hasta cuándo no puede volver a invitar a esa jugadora
      ultimoEstado: 0,
      ultimaAccion: 0,
      // Las monedas y compras NO viven en la sala: son de la cuenta (base de datos). Acá solo se
      // recuerda qué armas tiene, para validar cuál puede mostrar equipada.
      usuarioId: null,
      armas: new Set(ARMAS_INICIALES),
      prendas: new Set(),         // ropa comprada (sin cuenta: ninguna)
    };
  }

  // Crear una sala nueva
  socket.on('crear-sala', (datos = {}, ack) => {
    if (socket.data.sala) return responder(ack, { ok: false, error: 'Ya estás en una sala.' });
    const nombre = limpiarTexto(datos.nombre, LARGO_NOMBRE);
    if (!nombre) return responder(ack, { ok: false, error: 'Escribí un nombre.' });
    if (salas.size >= MAX_SALAS) return responder(ack, { ok: false, error: 'Hay demasiadas salas abiertas. Probá en un rato.' });
    const codigo = codigoNuevo();
    if (!codigo) return responder(ack, { ok: false, error: 'No se pudo crear la sala. Probá de nuevo.' });
    const sala = { codigo, jugadores: new Map(), asientos: new Map(), invitaciones: new Map(), charlas: new Map(), grupos: new Map() };   // asientos: silla → id de quien la ocupa
    salas.set(codigo, sala);
    const jugador = nuevoJugador(datos);
    sala.jugadores.set(jugador.id, jugador);
    entrarALaSala(socket, sala, jugador);
    vincularCuenta(jugador, datos.sesion);   // la sala NO toca monedas: solo conoce sus armas para validarlas
    responder(ack, { ok: true, codigo, yo: jugador.id, token: jugador.token, jugadores: [], asientos: {}, misiones: listaMisiones() });
  });

  // Unirse con un código
  socket.on('unirse-sala', (datos = {}, ack) => {
    if (socket.data.sala) return responder(ack, { ok: false, error: 'Ya estás en una sala.' });
    const codigo = limpiarCodigo(datos.codigo);
    const sala = salas.get(codigo);
    if (!sala) return responder(ack, { ok: false, error: 'No existe una sala con ese código.' });
    const nombre = limpiarTexto(datos.nombre, LARGO_NOMBRE);
    if (!nombre) return responder(ack, { ok: false, error: 'Escribí un nombre.' });
    if (sala.jugadores.size >= MAX_JUGADORES) return responder(ack, { ok: false, error: 'La sala está llena (máximo 2 jugadoras).' });
    const jugador = nuevoJugador(datos);
    sala.jugadores.set(jugador.id, jugador);
    entrarALaSala(socket, sala, jugador);
    vincularCuenta(jugador, datos.sesion);
    socket.to(codigo).emit('jugador-entro', publico(jugador, sala));
    responder(ack, { ok: true, codigo, yo: jugador.id, token: jugador.token, jugadores: listaDeLaSala(sala, jugador.id), asientos: mapaAsientos(sala), misiones: listaMisiones() });
  });

  // Volver a la misma sala después de un corte de conexión
  socket.on('volver-sala', (datos = {}, ack) => {
    const sala = salas.get(limpiarCodigo(datos.codigo));
    const token = limpiarToken(datos.token);
    const jugador = sala && token ? [...sala.jugadores.values()].find(j => j.token === token) : null;
    if (!jugador) return responder(ack, { ok: false, error: 'Tu lugar en la sala ya no está disponible.' });
    clearTimeout(jugador.temporizador);
    if (jugador.socketId && jugador.socketId !== socket.id) io.sockets.sockets.get(jugador.socketId)?.disconnect(true);
    entrarALaSala(socket, sala, jugador);
    if (!jugador.usuarioId) vincularCuenta(jugador, datos.sesion);
    socket.to(sala.codigo).emit('jugador-volvio', { id: jugador.id, nombre: jugador.nombre });
    responder(ack, { ok: true, codigo: sala.codigo, yo: jugador.id, token: jugador.token, jugadores: listaDeLaSala(sala, jugador.id), asientos: mapaAsientos(sala), misiones: listaMisiones(), bloqueados: [...jugador.bloqueados] });
    avisarEstados(sala);
  });

  // Posición, dirección y apariencia
  socket.on('estado', (datos = {}) => {
    const sala = salaActual(), jugador = yo();
    if (!sala || !jugador) return;
    const ahora = Date.now();
    if (ahora - jugador.ultimoEstado < ESTADO_MINIMO_MS) return;   // demasiado seguido: se ignora
    jugador.ultimoEstado = ahora;
    jugador.estado = validarEstado(datos, sala, jugador.id);
    if (!ESCENAS_POSADA.includes(jugador.estado.escena)) liberarAsiento(sala, jugador.id);   // salió de la posada (2D o 3D)
    const apariencia = validarApariencia(datos.apariencia);
    // solo se puede mostrar equipada un arma que el servidor sabe que tiene
    if (!jugador.armas.has(apariencia.arma)) apariencia.arma = jugador.armas.has(jugador.apariencia.arma) ? jugador.apariencia.arma : ARMAS_INICIALES[0];
    // solo se muestra la ropa que el servidor sabe que tiene (compras guardadas en su cuenta)
    for (const espacio of Object.keys(apariencia.ropa)) if (!jugador.prendas.has(apariencia.ropa[espacio])) delete apariencia.ropa[espacio];
    jugador.apariencia = apariencia;
    socket.to(sala.codigo).emit('estado', { id: jugador.id, estado: jugador.estado, apariencia: jugador.apariencia });
  });

  // POSADA: reservar una silla (el servidor decide: nunca dos jugadoras en la misma)
  socket.on('sentarse', (datos = {}, ack) => {
    const sala = salaActual(), jugador = yo();
    if (!sala || !jugador) return responder(ack, { ok: false, error: 'No estás en una sala.' });
    const silla = unoDe(datos.silla, SILLAS, null);
    if (!silla) return responder(ack, { ok: false, error: 'Esa silla no existe.' });
    const ocupante = sala.asientos.get(silla);
    if (ocupante && ocupante !== jugador.id) return responder(ack, { ok: false, error: 'Esa silla ya está ocupada.' });
    for (const [s, id] of sala.asientos) if (id === jugador.id) sala.asientos.delete(s);   // una silla por jugadora
    sala.asientos.set(silla, jugador.id);
    io.to(sala.codigo).emit('asientos', mapaAsientos(sala));
    responder(ack, { ok: true });
  });
  socket.on('levantarse', () => {
    const sala = salaActual(), jugador = yo();
    if (sala && jugador) liberarAsiento(sala, jugador.id);
  });
  // POSADA: "tomar un sorbo" (las demás lo ven con su propio tiempo de animación)
  socket.on('accion', (datos = {}) => {
    const sala = salaActual(), jugador = yo();
    if (!sala || !jugador) return;
    const tipo = unoDe(datos.tipo, ACCIONES, null);
    const ahora = Date.now();
    if (!tipo || ahora - jugador.ultimaAccion < ACCION_MINIMO_MS) return;
    if (![...sala.asientos.values()].includes(jugador.id)) return;      // solo sentada
    jugador.ultimaAccion = ahora;
    socket.to(sala.codigo).emit('accion', { id: jugador.id, tipo });
  });

  // Chat escrito: se valida, se limpia y se limita
  socket.on('chat', (datos = {}, ack) => {
    const sala = salaActual(), jugador = yo();
    if (!sala || !jugador) return responder(ack, { ok: false, error: 'No estás en una sala.' });
    const texto = limpiarTexto(datos.texto, LARGO_MENSAJE);
    if (!texto) return responder(ack, { ok: false, error: 'El mensaje está vacío.' });
    const c = jugador.chat, ahora = Date.now();
    c.fichas = Math.min(CHAT_RAFAGA, c.fichas + (ahora - c.recarga) / CHAT_RECARGA_MS);
    c.recarga = ahora;
    if (ahora - c.ultimo < CHAT_MINIMO_MS || c.fichas < 1) return responder(ack, { ok: false, error: 'Estás escribiendo muy rápido. Esperá un momento.' });
    if (texto === c.ultimoTexto && ahora - c.ultimo < 5_000) return responder(ack, { ok: false, error: 'Ese mensaje ya lo enviaste.' });
    c.fichas -= 1; c.ultimo = ahora; c.ultimoTexto = texto;
    // a quien bloqueó a esta jugadora no le llegan sus mensajes (y ella no se entera)
    for (const otra of sala.jugadores.values()) if (!otra.bloqueados.has(jugador.id)) enviarA(otra, 'chat', { id: jugador.id, nombre: jugador.nombre, texto, hora: ahora });
    responder(ack, { ok: true });
  });

  // ---------- INVITACIONES ----------
  // Se identifica a cada jugadora por la conexión (socket), nunca por un nombre que mande el navegador.
  socket.on('invitar', (datos = {}, ack) => {
    const sala = salaActual(), jugador = yo();
    if (!sala || !jugador) return responder(ack, { ok: false, error: 'No estás en una sala.' });
    const tipo = unoDe(datos.tipo, TIPOS_INVITACION, null);
    const otra = typeof datos.para === 'string' ? sala.jugadores.get(datos.para) : null;
    if (!tipo || !otra || otra.id === jugador.id) return responder(ack, { ok: false, error: 'No se encontró a esa jugadora en la sala.' });
    if (!otra.conectado) return responder(ack, { ok: false, error: `${otra.nombre} está desconectada.` });
    if (['mundo3d', 'posada3d'].includes(otra.estado.escena) || ['mundo3d', 'posada3d'].includes(jugador.estado.escena)) return responder(ack, { ok: false, error: `En el mundo 3D todavía no hay invitaciones. Escribile por el chat de la sala.` });
    const ahora = Date.now();
    if (ahora - jugador.ultimaInvitacion < INVITAR_MINIMO_MS) return responder(ack, { ok: false, error: 'Esperá un momento antes de invitar de nuevo.' });
    const pendientes = [...sala.invitaciones.values()];
    if (pendientes.some(i => i.de === jugador.id && i.para === otra.id && i.tipo === tipo)) return responder(ack, { ok: false, error: 'Ya le mandaste esa invitación. Esperá su respuesta o cancelala.' });
    if (pendientes.some(i => i.de === otra.id && i.para === jugador.id && i.tipo === tipo)) return responder(ack, { ok: false, error: `${otra.nombre} ya te invitó: respondé su invitación.` });
    if (pendientes.filter(i => i.de === jugador.id).length >= MAX_INVITACIONES_PENDIENTES) return responder(ack, { ok: false, error: 'Tenés demasiadas invitaciones esperando respuesta.' });
    // bloqueos y rechazos recientes: no se explica el motivo para no revelar nada
    if (seBloquean(jugador, otra) || (jugador.rechazos.get(`${otra.id}:${tipo}`) || 0) > ahora)
      return responder(ack, { ok: false, error: `No se puede invitar a ${otra.nombre} en este momento.` });
    let mision = null;
    if (tipo === 'charla') {
      if (charlaEntre(sala, jugador.id, otra.id)) return responder(ack, { ok: false, error: `Ya estás conversando con ${otra.nombre}.` });
      if (charlaDe(sala, otra.id)) return responder(ack, { ok: false, error: `${otra.nombre} está en otra conversación.` });
    } else {
      mision = typeof datos.mision === 'string' && Object.hasOwn(MISIONES, datos.mision) ? datos.mision : null;
      if (!mision) return responder(ack, { ok: false, error: 'Elegí una misión disponible.' });
      const miGrupo = grupoDe(sala, jugador.id), suGrupo = grupoDe(sala, otra.id);
      if (miGrupo && miGrupo.iniciada) return responder(ack, { ok: false, error: 'Terminá tu misión actual antes de invitar.' });
      if (miGrupo && miGrupo.mision !== mision) return responder(ack, { ok: false, error: 'Tu grupo ya está armado para otra misión.' });
      if (miGrupo && miGrupo.miembros.size >= MAX_GRUPO) return responder(ack, { ok: false, error: 'Tu grupo está completo.' });
      if (suGrupo && suGrupo === miGrupo) return responder(ack, { ok: false, error: `${otra.nombre} ya está en tu grupo.` });
      if (suGrupo) return responder(ack, { ok: false, error: suGrupo.iniciada ? `${otra.nombre} está en una misión.` : `${otra.nombre} ya está en otro grupo.` });
    }
    jugador.ultimaInvitacion = ahora;
    const inv = { id: idAlAzar(12), tipo, de: jugador.id, para: otra.id, mision, vence: ahora + INVITACION_MS };
    inv.temporizador = setTimeout(() => { if (sala.invitaciones.get(inv.id) === inv) terminarInvitacion(sala, inv, 'expirada'); }, INVITACION_MS);
    sala.invitaciones.set(inv.id, inv);
    enviarA(otra, 'invitacion', datosDeInvitacion(sala, inv));   // solo a la destinataria
    responder(ack, { ok: true, id: inv.id, restante: INVITACION_MS });
  });

  // Solo quien la mandó puede cancelarla
  socket.on('cancelar-invitacion', (datos = {}, ack) => {
    const sala = salaActual(), jugador = yo();
    const inv = sala && jugador && typeof datos.id === 'string' ? sala.invitaciones.get(datos.id) : null;
    if (!inv || inv.de !== jugador.id) return responder(ack, { ok: false, error: 'Esa invitación ya no está pendiente.' });
    terminarInvitacion(sala, inv, 'cancelada', 'emisora');
    responder(ack, { ok: true });
  });

  // Solo la destinataria puede aceptar o rechazar
  socket.on('responder-invitacion', (datos = {}, ack) => {
    const sala = salaActual(), jugador = yo();
    const inv = sala && jugador && typeof datos.id === 'string' ? sala.invitaciones.get(datos.id) : null;
    if (!inv || inv.para !== jugador.id) return responder(ack, { ok: false, error: 'Esa invitación ya no está disponible.' });
    const de = sala.jugadores.get(inv.de);
    if (datos.acepta !== true) {
      if (de) de.rechazos.set(`${jugador.id}:${inv.tipo}`, Date.now() + ESPERA_TRAS_RECHAZO_MS);
      terminarInvitacion(sala, inv, 'rechazada');
      return responder(ack, { ok: true });
    }
    // se vuelve a comprobar todo al aceptar: algo pudo cambiar en estos segundos
    let problema = null;
    if (!de || !de.conectado) problema = 'Quien te invitó ya no está conectada.';
    else if (seBloquean(de, jugador)) problema = 'Esa invitación ya no está disponible.';
    else if (inv.tipo === 'charla' && (charlaDe(sala, de.id) || charlaDe(sala, jugador.id))) problema = 'Alguna de las dos ya está en otra conversación.';
    else if (inv.tipo === 'mision') {
      const g = grupoDe(sala, de.id), mio = grupoDe(sala, jugador.id);
      if (mio) problema = 'Ya estás en un grupo: abandonalo primero.';
      else if (g && (g.iniciada || g.mision !== inv.mision || g.miembros.size >= MAX_GRUPO)) problema = 'Ese grupo ya no está disponible.';
    }
    if (problema) { terminarInvitacion(sala, inv, 'cancelada', 'no-disponible'); return responder(ack, { ok: false, error: problema }); }
    terminarInvitacion(sala, inv, 'aceptada');
    if (inv.tipo === 'charla') abrirCharla(sala, de, jugador);   // el chat privado existe SOLO después de aceptar
    else unirAGrupo(sala, de, jugador, inv.mision);              // forma el grupo, pero la misión no empieza todavía
    avisarEstados(sala);
    responder(ack, { ok: true });
  });

  // ---------- CHAT PRIVADO (solo llega a las dos que lo aceptaron) ----------
  socket.on('privado', (datos = {}, ack) => {
    const sala = salaActual(), jugador = yo();
    const ch = sala && jugador && typeof datos.charla === 'string' ? sala.charlas.get(datos.charla) : null;
    if (!ch || (ch.a !== jugador.id && ch.b !== jugador.id)) return responder(ack, { ok: false, error: 'Esa conversación ya está cerrada.' });
    const texto = limpiarTexto(datos.texto, LARGO_MENSAJE);
    if (!texto) return responder(ack, { ok: false, error: 'El mensaje está vacío.' });
    const c = jugador.chatPrivado, ahora = Date.now();
    c.fichas = Math.min(CHAT_RAFAGA, c.fichas + (ahora - c.recarga) / CHAT_RECARGA_MS);
    c.recarga = ahora;
    if (ahora - c.ultimo < CHAT_MINIMO_MS || c.fichas < 1) return responder(ack, { ok: false, error: 'Estás escribiendo muy rápido. Esperá un momento.' });
    if (texto === c.ultimoTexto && ahora - c.ultimo < 5_000) return responder(ack, { ok: false, error: 'Ese mensaje ya lo enviaste.' });
    c.fichas -= 1; c.ultimo = ahora; c.ultimoTexto = texto;
    const mensaje = { charla: ch.id, id: jugador.id, nombre: jugador.nombre, texto, hora: ahora };
    for (const id of [ch.a, ch.b]) enviarA(sala.jugadores.get(id), 'privado', mensaje);
    responder(ack, { ok: true });
  });
  socket.on('cerrar-charla', (datos = {}) => {
    const sala = salaActual(), jugador = yo();
    const ch = sala && jugador && typeof datos.charla === 'string' ? sala.charlas.get(datos.charla) : null;
    if (!ch || (ch.a !== jugador.id && ch.b !== jugador.id)) return;
    cerrarCharla(sala, ch, 'cerrada', jugador.id);
    avisarEstados(sala);
  });

  // ---------- GRUPO DE MISIÓN ----------
  socket.on('listo', (datos = {}) => {
    const sala = salaActual(), jugador = yo();
    const g = sala && jugador ? grupoDe(sala, jugador.id) : null;
    if (!g || g.iniciada) return;
    g.miembros.get(jugador.id).listo = datos.listo === true;
    const todas = [...g.miembros.values()].every(d => d.listo);
    if (todas && g.miembros.size >= 2) {
      g.iniciada = true;                       // empieza SOLO cuando todas confirmaron
      for (const id of g.miembros.keys()) enviarA(sala.jugadores.get(id), 'mision-empieza', { grupo: g.id, mision: g.mision });
      avisarEstados(sala);
    }
    avisarGrupo(sala, g);
  });
  socket.on('abandonar-grupo', () => {
    const sala = salaActual(), jugador = yo();
    if (!sala || !jugador) return;
    quitarDeGrupo(sala, jugador.id, 'abandono');
    avisarEstados(sala);
  });

  // ---------- BLOQUEAR ----------
  socket.on('bloquear', (datos = {}, ack) => {
    const sala = salaActual(), jugador = yo();
    const otra = sala && jugador && typeof datos.id === 'string' ? sala.jugadores.get(datos.id) : null;
    if (!otra || otra.id === jugador.id) return responder(ack, { ok: false, error: 'No se encontró a esa jugadora.' });
    if (datos.bloquear === false) { jugador.bloqueados.delete(otra.id); return responder(ack, { ok: true, bloqueada: false }); }
    jugador.bloqueados.add(otra.id);
    cancelarInvitacionesDe(sala, jugador.id, 'no-disponible', otra.id);
    const ch = charlaEntre(sala, jugador.id, otra.id);
    if (ch) cerrarCharla(sala, ch, 'cerrada', jugador.id);
    const g = grupoDe(sala, jugador.id);
    if (g && g.miembros.has(otra.id)) quitarDeGrupo(sala, jugador.id, 'abandono');
    avisarEstados(sala);
    responder(ack, { ok: true, bloqueada: true });
  });

  // Salir de la sala a propósito
  socket.on('salir', () => {
    const sala = salaActual(), jugador = yo();
    if (sala && jugador) quitarJugador(sala, jugador, 'salio');
    if (sala) socket.leave(sala.codigo);
    socket.data.sala = null; socket.data.jugadorId = null;
  });

  // Se cortó la conexión: se guarda el lugar un rato por si vuelve
  socket.on('disconnect', () => {
    const sala = salaActual(), jugador = yo();
    if (!sala || !jugador || jugador.socketId !== socket.id) return;
    jugador.conectado = false;
    limpiarSocial(sala, jugador, 'desconexion');   // invitaciones, chat privado y grupo no quedan colgados
    liberarAsiento(sala, jugador.id);          // la silla queda libre enseguida
    avisarEstados(sala);
    socket.to(sala.codigo).emit('jugador-desconectado', { id: jugador.id, nombre: jugador.nombre, segundos: ESPERA_RECONEXION / 1000 });
    jugador.temporizador = setTimeout(() => {
      if (!jugador.conectado && salas.get(sala.codigo)?.jugadores.has(jugador.id)) quitarJugador(sala, jugador, 'tiempo');
    }, ESPERA_RECONEXION);
  });
});
