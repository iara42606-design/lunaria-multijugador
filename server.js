// =====================================================================
//  LUNARIA · SERVIDOR MULTIJUGADOR
//  Sirve el juego (carpeta public) y la conexión en tiempo real (Socket.IO)
//  desde el mismo servicio. Todo se guarda en memoria: no hay archivos
//  ni base de datos, así que al reiniciar el servidor las salas se borran.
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
const ESCENAS = ['plaza', 'bosque', 'posada'];
// POSADA LUNAR: sillas que se pueden ocupar (mismos nombres que en el juego) y bebidas (todas gratis)
// Asientos de la posada (los mismos ids que SILLAS en public/index.html)
const SILLAS = ['medio-izq', 'suelta', 'medio-der', 'der-izq', 'der-der', 'borde-izq', 'banqueta-1', 'banqueta-2', 'banqueta-3'];
const BEBIDAS = ['cerveza', 'jugo', 'chocolatada', 'limonada', 'te'];
const ACCIONES = ['tomar'];
const ACCION_MINIMO_MS = 1_500;     // como mucho un sorbo cada 1,5 segundos
const MASCOTAS = ['gato', 'perrito'];
const ARMAS = ['espada', 'pistola', 'shuriken'];
const LETRAS_CODIGO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // sin O, 0, I, 1 para no confundir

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

function validarApariencia(a = {}) {
  return {
    conjunto: Number.isInteger(a.conjunto) && a.conjunto >= 0 && a.conjunto < 10 ? a.conjunto : 0,
    mascota: unoDe(a.mascota, MASCOTAS, 'gato'),
    arma: unoDe(a.arma, ARMAS, 'espada'),
  };
}
function validarEstado(e = {}, sala = null, jugadorId = null) {
  const escena = unoDe(e.escena, ESCENAS, 'plaza');
  // la silla solo vale si el servidor se la reservó a esta jugadora
  const silla = sala && escena === 'posada' && typeof e.silla === 'string' && sala.asientos.get(e.silla) === jugadorId ? e.silla : null;
  return {
    x: Math.round(numeroEntre(e.x, 0, MUNDO.ancho, 800)),
    y: Math.round(numeroEntre(e.y, 0, MUNDO.alto, 900)),
    dir: unoDe(e.dir, DIRECCIONES, 'abajo'),
    caminando: e.caminando === true,
    escena,
    silla,
    bebida: escena === 'posada' ? unoDe(e.bebida, BEBIDAS, null) : null,
    conversando: escena === 'posada' && silla !== null && e.conversando === true,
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

// Lo que las demás pueden ver de una jugadora (sin su token secreto)
function publico(j) {
  return { id: j.id, nombre: j.nombre, apariencia: j.apariencia, estado: j.estado, conectado: j.conectado };
}
function listaDeLaSala(sala, menosId) {
  return [...sala.jugadores.values()].filter(j => j.id !== menosId).map(publico);
}

function quitarJugador(sala, jugador, motivo) {
  clearTimeout(jugador.temporizador);
  liberarAsiento(sala, jugador.id);
  sala.jugadores.delete(jugador.id);
  io.to(sala.codigo).emit('jugador-salio', { id: jugador.id, nombre: jugador.nombre, motivo });
  if (sala.jugadores.size === 0) salas.delete(sala.codigo);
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
      apariencia: validarApariencia(datos.apariencia),
      estado: validarEstado(datos.estado),
      conectado: true,
      chat: { fichas: CHAT_RAFAGA, recarga: Date.now(), ultimo: 0, ultimoTexto: '' },
      ultimoEstado: 0,
      ultimaAccion: 0,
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
    const sala = { codigo, jugadores: new Map(), asientos: new Map() };   // asientos: silla → id de quien la ocupa
    salas.set(codigo, sala);
    const jugador = nuevoJugador(datos);
    sala.jugadores.set(jugador.id, jugador);
    entrarALaSala(socket, sala, jugador);
    responder(ack, { ok: true, codigo, yo: jugador.id, token: jugador.token, jugadores: [], asientos: {} });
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
    socket.to(codigo).emit('jugador-entro', publico(jugador));
    responder(ack, { ok: true, codigo, yo: jugador.id, token: jugador.token, jugadores: listaDeLaSala(sala, jugador.id), asientos: mapaAsientos(sala) });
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
    socket.to(sala.codigo).emit('jugador-volvio', { id: jugador.id, nombre: jugador.nombre });
    responder(ack, { ok: true, codigo: sala.codigo, yo: jugador.id, token: jugador.token, jugadores: listaDeLaSala(sala, jugador.id), asientos: mapaAsientos(sala) });
  });

  // Posición, dirección y apariencia
  socket.on('estado', (datos = {}) => {
    const sala = salaActual(), jugador = yo();
    if (!sala || !jugador) return;
    const ahora = Date.now();
    if (ahora - jugador.ultimoEstado < ESTADO_MINIMO_MS) return;   // demasiado seguido: se ignora
    jugador.ultimoEstado = ahora;
    jugador.estado = validarEstado(datos, sala, jugador.id);
    if (jugador.estado.escena !== 'posada') liberarAsiento(sala, jugador.id);   // salió de la posada
    jugador.apariencia = validarApariencia(datos.apariencia);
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
    io.to(sala.codigo).emit('chat', { id: jugador.id, nombre: jugador.nombre, texto, hora: ahora });
    responder(ack, { ok: true });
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
    liberarAsiento(sala, jugador.id);          // la silla queda libre enseguida
    socket.to(sala.codigo).emit('jugador-desconectado', { id: jugador.id, nombre: jugador.nombre, segundos: ESPERA_RECONEXION / 1000 });
    jugador.temporizador = setTimeout(() => {
      if (!jugador.conectado && salas.get(sala.codigo)?.jugadores.has(jugador.id)) quitarJugador(sala, jugador, 'tiempo');
    }, ESPERA_RECONEXION);
  });
});
