// =====================================================================
//  LUNARIA · PROGRESO PERMANENTE
//  Todo lo que vale monedas pasa por acá: cargar, comprar, recompensas y munición.
//  Cada operación es UNA transacción de la base de datos: o pasa todo o no pasa nada.
//  Lo usa server.js. No sabe nada de salas ni de sockets: identifica por la cuenta.
// =====================================================================
'use strict';

const OP_ID = /^[A-Za-z0-9-]{6,48}$/;
const MASCOTAS = ['gato', 'perrito'];
const RECOMPENSA_MINIMO_MS = 40_000;      // como mucho una recompensa de misión cada 40 segundos
const VENTANA_PAQUETE_MS = 10 * 60_000;   // cada paquete de munición del mapa se cobra una vez cada 10 minutos
const LARGO_NOMBRE = 12;

const entero = (v) => (v == null ? 0 : Number(v));   // PostgreSQL devuelve los bigint como texto
const enteroValido = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
function limpiarNombre(valor) {
  if (typeof valor !== 'string') return null;
  return valor.normalize('NFC').replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, LARGO_NOMBRE);
}

// NIVEL: lo calcula SIEMPRE el servidor a partir de la experiencia (nunca se acepta un nivel del navegador).
// Para pasar del nivel n al n+1 hacen falta xpPorNivel × n puntos.
function calcularNivel(experiencia, reglas = {}) {
  const base = Number.isInteger(reglas.xpPorNivel) && reglas.xpPorNivel > 0 ? reglas.xpPorNivel : 100;
  const maximo = Number.isInteger(reglas.maximo) && reglas.maximo > 1 ? reglas.maximo : 30;
  const total = (n) => base * n * (n - 1) / 2;          // experiencia acumulada para llegar al nivel n
  const xp = Math.max(0, Math.floor(Number(experiencia) || 0));
  let nivel = 1;
  while (nivel < maximo && xp >= total(nivel + 1)) nivel++;
  const enNivel = xp - total(nivel);
  return { nivel, xpEnNivel: enNivel, xpParaSiguiente: nivel >= maximo ? 0 : base * nivel, maximo: nivel >= maximo };
}
const PARTIDA_POR_DEFECTO = {
  niveles: { xpPorNivel: 100, maximo: 30 },
  zonas: { plaza: { nombre: 'La plaza', segura: true, inicial: true } },
  misiones: {}, combate: { minimoMs: 5000, venceMs: 30 * 60_000 },
};
const leerJson = (texto, siNo) => { try { const v = JSON.parse(texto); return v == null ? siNo : v; } catch (e) { return siNo; } };

// catalogo: public/armeria-catalogo.json · misiones: { id: { animales, escena } } · entorno: 'normal' o 'prueba'
// ropa: public/boutique-catalogo.json (opcional) · partida: public/partida.json (niveles, zonas, objetivos, combate)
function crearProgreso({ base, catalogo, ropa = { articulos: [] }, misiones, partida = PARTIDA_POR_DEFECTO, entorno = 'normal', ahora = () => Date.now(),
  nuevoId = () => require('crypto').randomBytes(12).toString('hex') }) {
  if (!['normal', 'prueba'].includes(entorno)) throw new Error('entorno inválido');
  // PARTIDA: zonas (las seguras sirven de punto de regreso), objetivos de cada misión y reglas de las peleas
  const ZONAS = partida.zonas || PARTIDA_POR_DEFECTO.zonas;
  const ZONA_INICIAL = Object.keys(ZONAS).find(z => ZONAS[z].inicial) || 'plaza';
  const OBJETIVOS = Object.fromEntries(Object.entries(partida.misiones || {}).map(([id, m]) => [id, (m.objetivos || []).map(o => o.id)]));
  const COMBATE = Object.assign({}, PARTIDA_POR_DEFECTO.combate, partida.combate || {});
  const nivelDe = (xp) => calcularNivel(xp, partida.niveles);
  const ARTICULOS = new Map(catalogo.articulos.map(a => [a.id, a]));
  // BOUTIQUE: prendas sueltas y conjuntos. Una prenda solo se vende si ya se puede usar
  // (tiene al menos una adaptación de personaje lista, propia o como parte de un conjunto).
  const ROPA = new Map(ropa.articulos.map(a => [a.id, a]));
  const ESPACIOS = ['cabello', 'ropa', 'capa', 'botas', 'accesorio'];
  const tieneAdaptacion = (a) => !!a && !!a.adaptaciones && Object.keys(a.adaptaciones).length > 0;
  const precioValido = (a) => Number.isInteger(a.precio) && a.precio >= 25 && a.precio <= 50;
  const ropaALaVenta = (a) => !!a && precioValido(a) && tieneAdaptacion(a) &&
    (a.tipo !== 'conjunto' || (Array.isArray(a.piezas) && a.piezas.length > 0 && a.piezas.every(p => ROPA.has(p) && ROPA.get(p).tipo !== 'conjunto')));
  const ARMAS = new Set(catalogo.articulos.filter(a => a.tipo === 'arma').map(a => a.arma));
  const INICIALES = catalogo.articulos.filter(a => a.tipo === 'arma' && a.inicial);
  const numero = (v, siNo = 0) => (Number.isInteger(v) && v >= 0 ? v : siNo);
  const MONEDAS_INICIALES = numero(catalogo.monedasIniciales);
  const BONO_PRUEBA = entorno === 'prueba' ? numero(catalogo.bonoPrueba) : 0;   // las cuentas normales nunca lo reciben
  const RECOMPENSA = numero(catalogo.recompensaMision);
  const EXPERIENCIA = numero(catalogo.experienciaMision);
  const BALAS_PAQUETE = numero(catalogo.balasPorPaquete, 5);
  const PAQUETES = numero(catalogo.paquetesMunicion, 0);
  const seVende = (a) => !!a && !a.pendiente && !!a.imagen && Number.isInteger(a.precio) && a.precio >= 0 &&
    ((a.tipo === 'arma' && ARMAS.has(a.arma)) || (a.tipo === 'municion' && Number.isInteger(a.balas) && a.balas > 0));

  // Crea la fila de la cuenta UNA sola vez (con el saldo inicial y, en prueba, el bono de desarrollo)
  // y la bloquea hasta que termine la transacción: dos pedidos a la vez de la misma cuenta se hacen en fila.
  async function asegurar(tx, uid) {
    const t = ahora();
    const nueva = await tx.query(
      `insert into jugadores (usuario_id, entorno, monedas, bono_prueba, creado, actualizado)
       values ($1, $2, $3, $4, $5, $5) on conflict do nothing returning usuario_id`,
      [uid, entorno, MONEDAS_INICIALES + BONO_PRUEBA, BONO_PRUEBA, t]);
    if (nueva.rows.length) {
      for (const a of INICIALES)
        await tx.query(`insert into inventario (usuario_id, entorno, articulo, tipo, cantidad) values ($1, $2, $3, 'arma', 1) on conflict do nothing`,
          [uid, entorno, a.id]);
    }
    const r = await tx.query(`select * from jugadores where usuario_id = $1 and entorno = $2 for update`, [uid, entorno]);
    return { fila: r.rows[0], nueva: nueva.rows.length > 0 };
  }
  async function leer(tx, uid) {
    const f = (await tx.query(`select * from jugadores where usuario_id = $1 and entorno = $2`, [uid, entorno])).rows[0];
    const inv = (await tx.query(`select articulo, tipo, cantidad from inventario where usuario_id = $1 and entorno = $2 order by articulo`, [uid, entorno])).rows;
    const mis = (await tx.query(`select mision, veces, animales from misiones where usuario_id = $1 and entorno = $2`, [uid, entorno])).rows;
    let equipada = {};
    try { equipada = JSON.parse(f.ropa || '{}') || {}; } catch (e) { equipada = {}; }
    const niv = nivelDe(entero(f.experiencia));
    const zonas = leerJson(f.zonas, [ZONA_INICIAL]).filter(z => ZONAS[z]);
    const punto = ZONAS[f.punto_seguro] && ZONAS[f.punto_seguro].segura ? f.punto_seguro : ZONA_INICIAL;
    return {
      entorno, nombre: f.nombre, conjunto: entero(f.conjunto), mascota: f.mascota,
      nivel: niv.nivel, xpEnNivel: niv.xpEnNivel, xpParaSiguiente: niv.xpParaSiguiente, nivelMaximo: niv.maximo,
      zonas: zonas.length ? zonas : [ZONA_INICIAL], puntoSeguro: punto, objetivos: leerJson(f.objetivos, {}),
      experiencia: entero(f.experiencia), monedas: entero(f.monedas), balas: entero(f.balas), arma: f.arma,
      version: entero(f.version), bonoPrueba: entero(f.bono_prueba),
      armas: inv.filter(i => i.tipo === 'arma').map(i => ARTICULOS.get(i.articulo)?.arma).filter(Boolean),
      prendas: inv.filter(i => i.tipo === 'ropa').map(i => i.articulo),
      ropa: equipada,
      inventario: inv.map(i => ({ articulo: i.articulo, tipo: i.tipo, cantidad: entero(i.cantidad) })),
      misiones: Object.fromEntries(mis.map(m => [m.mision, { veces: entero(m.veces), animales: entero(m.animales) }])),
    };
  }
  async function operacionPrevia(tx, uid, opId) {
    const r = await tx.query(`select resultado from operaciones where usuario_id = $1 and entorno = $2 and op_id = $3`, [uid, entorno, opId]);
    return r.rows.length ? JSON.parse(r.rows[0].resultado) : null;
  }
  const anotar = (tx, uid, opId, tipo, detalle, resultado) => tx.query(
    `insert into operaciones (usuario_id, entorno, op_id, tipo, detalle, resultado, creado) values ($1, $2, $3, $4, $5, $6, $7)`,
    [uid, entorno, opId, tipo, detalle, JSON.stringify(resultado), ahora()]);
  const tocar = (tx, uid, cambios) => tx.query(
    `update jugadores set ${cambios}, version = version + 1, actualizado = $3 where usuario_id = $1 and entorno = $2`, [uid, entorno, ahora()]);

  return {
    entorno,

    // Al iniciar sesión: devuelve el progreso guardado (la cuenta nueva se crea acá, una sola vez)
    cargar: (uid) => base.transaccion(async (tx) => {
      const { nueva } = await asegurar(tx, uid);
      return { ok: true, nueva, progreso: await leer(tx, uid) };
    }),

    // Lo que se elige sin gastar: nombre, personaje, mascota y arma equipada (solo una que ya tenga)
    guardarPerfil: (uid, datos = {}) => base.transaccion(async (tx) => {
      await asegurar(tx, uid);
      const nombre = limpiarNombre(datos.nombre);
      const conjunto = enteroValido(datos.conjunto, 0, 9) ? datos.conjunto : null;
      const mascota = MASCOTAS.includes(datos.mascota) ? datos.mascota : null;
      let arma = typeof datos.arma === 'string' && ARMAS.has(datos.arma) ? datos.arma : null;
      if (arma) {
        const tiene = await tx.query(`select articulo from inventario where usuario_id = $1 and entorno = $2 and tipo = 'arma'`, [uid, entorno]);
        if (!tiene.rows.some(i => ARTICULOS.get(i.articulo)?.arma === arma)) arma = null;   // no la tiene: no se equipa
      }
      // Ropa equipada: solo prendas que tiene, cada una en su espacio. (Que se VEA depende de que
      // exista el dibujo para su personaje; si no existe, el juego muestra su aspecto original.)
      let ropaEquipada = null;
      if (datos.ropa && typeof datos.ropa === 'object' && !Array.isArray(datos.ropa)) {
        const tiene = new Set((await tx.query(`select articulo from inventario where usuario_id = $1 and entorno = $2 and tipo = 'ropa'`, [uid, entorno])).rows.map(i => i.articulo));
        const limpia = {};
        for (const espacio of ESPACIOS) {
          const id = datos.ropa[espacio];
          const p = typeof id === 'string' ? ROPA.get(id) : null;
          if (p && p.espacio === espacio && tiene.has(id)) limpia[espacio] = id;
        }
        ropaEquipada = JSON.stringify(limpia);
      }
      await tx.query(
        `update jugadores set nombre = coalesce($3, nombre), conjunto = coalesce($4, conjunto), mascota = coalesce($5, mascota),
         arma = coalesce($6, arma), ropa = coalesce($8, ropa), version = version + 1, actualizado = $7 where usuario_id = $1 and entorno = $2`,
        [uid, entorno, nombre || null, conjunto, mascota, arma, ahora(), ropaEquipada]);
      return { ok: true, progreso: await leer(tx, uid) };
    }),

    // BOUTIQUE: comprar una prenda o un conjunto. Permanente: cada prenda se cobra UNA vez.
    // En un conjunto se cobra solo lo que falta: el precio es el del conjunto o la suma de las piezas
    // que todavía no tiene, lo que sea menor. Descuento y entrega en la misma transacción.
    comprarRopa: (uid, opId, articuloId) => base.transaccion(async (tx) => {
      if (typeof opId !== 'string' || !OP_ID.test(opId)) return { ok: false, error: 'Compra inválida.' };
      const { fila } = await asegurar(tx, uid);
      const previa = await operacionPrevia(tx, uid, opId);
      if (previa) return { ...previa, repetida: true, progreso: await leer(tx, uid) };
      const a = typeof articuloId === 'string' ? ROPA.get(articuloId) : null;
      if (!a) return { ok: false, error: 'Ese artículo no existe.' };
      if (!ropaALaVenta(a)) return { ok: false, motivo: 'no-disponible', error: 'Todavía no se puede usar: no está a la venta.' };
      const tiene = new Set((await tx.query(`select articulo from inventario where usuario_id = $1 and entorno = $2 and tipo = 'ropa'`, [uid, entorno])).rows.map(i => i.articulo));
      const piezas = a.tipo === 'conjunto' ? a.piezas : [a.id];
      const faltan = piezas.filter(p => !tiene.has(p));
      if (!faltan.length) return { ok: false, motivo: 'ya-lo-tenes', error: 'Ya lo tenés.', progreso: await leer(tx, uid) };
      const precio = a.tipo === 'conjunto' ? Math.min(a.precio, faltan.reduce((s, p) => s + ROPA.get(p).precio, 0)) : a.precio;
      const monedas = entero(fila.monedas);
      if (monedas < precio) return { ok: false, motivo: 'sin-monedas', faltan: precio - monedas, precio, progreso: await leer(tx, uid) };
      const cambio = await tx.query(
        `update jugadores set monedas = monedas - $3, version = version + 1, actualizado = $4
         where usuario_id = $1 and entorno = $2 and monedas >= $3`, [uid, entorno, precio, ahora()]);
      if (cambio.cambios !== 1) throw new Error('No se pudo descontar el saldo');
      for (const p of faltan)
        await tx.query(`insert into inventario (usuario_id, entorno, articulo, tipo, cantidad) values ($1, $2, $3, 'ropa', 1)`, [uid, entorno, p]);
      const resultado = { ok: true, entregado: { articulo: a.id, prendas: faltan }, precio };
      await anotar(tx, uid, opId, 'ropa', a.id, resultado);
      return { ...resultado, progreso: await leer(tx, uid) };
    }),

    // Comprar: se descuenta y se entrega en la MISMA transacción. Repetir el pedido no cobra dos veces.
    comprar: (uid, opId, articuloId) => base.transaccion(async (tx) => {
      if (typeof opId !== 'string' || !OP_ID.test(opId)) return { ok: false, error: 'Compra inválida.' };
      const { fila } = await asegurar(tx, uid);
      const previa = await operacionPrevia(tx, uid, opId);
      if (previa) return { ...previa, repetida: true, progreso: await leer(tx, uid) };
      const a = typeof articuloId === 'string' ? ARTICULOS.get(articuloId) : null;
      if (!seVende(a)) return { ok: false, error: 'Ese artículo no está a la venta.' };
      if (a.tipo === 'arma') {
        const ya = await tx.query(`select 1 from inventario where usuario_id = $1 and entorno = $2 and articulo = $3`, [uid, entorno, a.id]);
        if (ya.rows.length) return { ok: false, motivo: 'ya-lo-tenes', error: 'Ya lo tenés.', progreso: await leer(tx, uid) };
      }
      const monedas = entero(fila.monedas);
      if (monedas < a.precio) return { ok: false, motivo: 'sin-monedas', faltan: a.precio - monedas, progreso: await leer(tx, uid) };
      const balas = a.tipo === 'municion' ? a.balas : 0;
      const cambio = await tx.query(
        `update jugadores set monedas = monedas - $3, balas = balas + $4, version = version + 1, actualizado = $5
         where usuario_id = $1 and entorno = $2 and monedas >= $3`, [uid, entorno, a.precio, balas, ahora()]);
      if (cambio.cambios !== 1) throw new Error('No se pudo descontar el saldo');          // se deshace todo
      if (a.tipo === 'arma')
        await tx.query(`insert into inventario (usuario_id, entorno, articulo, tipo, cantidad) values ($1, $2, $3, 'arma', 1)`, [uid, entorno, a.id]);
      const resultado = { ok: true, entregado: { articulo: a.id, arma: a.tipo === 'arma' ? a.arma : null, balas }, precio: a.precio };
      await anotar(tx, uid, opId, 'compra', a.id, resultado);
      return { ...resultado, progreso: await leer(tx, uid) };
    }),

    // Recompensa de misión: monto del catálogo (nunca del navegador), una sola vez por pedido y por pelea.
    // La pelea ("encuentro") la abrió el servidor: tiene que estar abierta, ser de esta cuenta y de esta misión,
    // y haber durado lo mínimo para poder ganarla. Si la pelea se cortó, ese encuentro ya no paga.
    // La experiencia y el NIVEL los calcula el servidor; la subida de nivel queda guardada en la misma transacción.
    recompensa: (uid, opId, misionId, encuentroId) => base.transaccion(async (tx) => {
      if (typeof opId !== 'string' || !OP_ID.test(opId)) return { ok: false, error: 'Pedido inválido.' };
      const m = typeof misionId === 'string' && Object.prototype.hasOwnProperty.call(misiones, misionId) ? misiones[misionId] : null;
      if (!m) return { ok: false, error: 'Esa misión no existe.' };
      const { fila } = await asegurar(tx, uid);
      const previa = await operacionPrevia(tx, uid, opId);
      if (previa) return { ...previa, repetida: true, progreso: await leer(tx, uid) };
      const t = ahora();
      const enc = typeof encuentroId === 'string' && OP_ID.test(encuentroId)
        ? (await tx.query(`select * from encuentros where usuario_id = $1 and entorno = $2 and id = $3`, [uid, entorno, encuentroId])).rows[0] : null;
      if (!enc || enc.mision !== misionId)
        return { ok: false, motivo: 'sin-pelea', error: 'Esta pelea no quedó registrada en el servidor: no se puede cobrar.', progreso: await leer(tx, uid) };
      if (enc.resultado !== 'abierto')
        return { ok: false, motivo: 'pelea-cerrada', error: enc.resultado === 'ganado' ? 'Esta pelea ya se cobró.' : 'Esta pelea se interrumpió: no da recompensa.', progreso: await leer(tx, uid) };
      if (t - entero(enc.empezado) < COMBATE.minimoMs)
        return { ok: false, motivo: 'muy-rapido', error: 'Esa victoria fue demasiado rápida para ser válida.', progreso: await leer(tx, uid) };
      if (t - entero(enc.empezado) > COMBATE.venceMs)
        return { ok: false, motivo: 'pelea-vencida', error: 'Esa pelea quedó abierta demasiado tiempo.', progreso: await leer(tx, uid) };
      if (t - entero(fila.ultima_recompensa) < RECOMPENSA_MINIMO_MS)
        return { ok: false, motivo: 'espera', error: 'Hay que esperar un poco entre victorias para cobrar.', progreso: await leer(tx, uid) };
      const antes = nivelDe(entero(fila.experiencia)), despues = nivelDe(entero(fila.experiencia) + EXPERIENCIA);
      await tx.query(
        `update jugadores set monedas = monedas + $3, experiencia = experiencia + $4, nivel = $6, ultima_recompensa = $5, version = version + 1, actualizado = $5
         where usuario_id = $1 and entorno = $2`, [uid, entorno, RECOMPENSA, EXPERIENCIA, t, despues.nivel]);
      await tx.query(`update encuentros set resultado = 'ganado', terminado = $4 where usuario_id = $1 and entorno = $2 and id = $3`, [uid, entorno, enc.id, t]);
      const animales = numero(m.animales);
      const sube = await tx.query(`update misiones set veces = veces + 1, animales = animales + $4 where usuario_id = $1 and entorno = $2 and mision = $3`,
        [uid, entorno, misionId, animales]);
      if (sube.cambios === 0)
        await tx.query(`insert into misiones (usuario_id, entorno, mision, veces, animales) values ($1, $2, $3, 1, $4)`, [uid, entorno, misionId, animales]);
      // misión completa: los objetivos parciales vuelven a empezar para la próxima vez
      const objetivos = leerJson(fila.objetivos, {}); objetivos[misionId] = [];
      await tx.query(`update jugadores set objetivos = $3 where usuario_id = $1 and entorno = $2`, [uid, entorno, JSON.stringify(objetivos)]);
      const resultado = { ok: true, monedas: RECOMPENSA, experiencia: EXPERIENCIA, animales, nivel: despues.nivel, subioNivel: despues.nivel > antes.nivel };
      await anotar(tx, uid, opId, 'recompensa', misionId, resultado);
      return { ...resultado, progreso: await leer(tx, uid) };
    }),

    // Empieza una pelea: el servidor abre un "encuentro" nuevo (repetir el pedido devuelve el mismo).
    // Puede haber varios abiertos a la vez (la misma cuenta en dos dispositivos); se cierran los muy viejos.
    empezarEncuentro: (uid, opId, misionId) => base.transaccion(async (tx) => {
      if (typeof opId !== 'string' || !OP_ID.test(opId)) return { ok: false, error: 'Pedido inválido.' };
      if (typeof misionId !== 'string' || !Object.prototype.hasOwnProperty.call(misiones, misionId)) return { ok: false, error: 'Esa misión no existe.' };
      await asegurar(tx, uid);
      const previa = await operacionPrevia(tx, uid, opId);
      if (previa) return { ...previa, repetida: true };
      const t = ahora();
      await tx.query(`update encuentros set resultado = 'abandonado', terminado = $3 where usuario_id = $1 and entorno = $2 and resultado = 'abierto' and empezado < $4`,
        [uid, entorno, t, t - COMBATE.venceMs]);
      const abiertos = (await tx.query(`select id from encuentros where usuario_id = $1 and entorno = $2 and resultado = 'abierto' order by empezado desc`, [uid, entorno])).rows;
      for (const e of abiertos.slice(3))                       // como mucho 4 peleas abiertas por cuenta
        await tx.query(`update encuentros set resultado = 'abandonado', terminado = $4 where usuario_id = $1 and entorno = $2 and id = $3`, [uid, entorno, e.id, t]);
      const id = 'e-' + nuevoId();
      await tx.query(`insert into encuentros (usuario_id, entorno, id, mision, empezado, resultado) values ($1, $2, $3, $4, $5, 'abierto')`, [uid, entorno, id, misionId, t]);
      const resultado = { ok: true, encuentro: id, mision: misionId };
      await anotar(tx, uid, opId, 'encuentro', misionId, resultado);
      return resultado;
    }),

    // La pelea se cortó (recargó, cerró la pestaña o se fue la conexión): ese encuentro ya no paga nada.
    abandonarEncuentro: (uid, encuentroId) => base.transaccion(async (tx) => {
      if (typeof encuentroId !== 'string' || !OP_ID.test(encuentroId)) return { ok: false, error: 'Pedido inválido.' };
      await asegurar(tx, uid);
      const r = await tx.query(`update encuentros set resultado = 'abandonado', terminado = $4 where usuario_id = $1 and entorno = $2 and id = $3 and resultado = 'abierto'`,
        [uid, entorno, encuentroId, ahora()]);
      return { ok: true, abandonado: r.cambios === 1 };
    }),

    // Llegó a una zona: queda desbloqueada; si es segura, pasa a ser su punto de regreso;
    // si es donde ocurre una misión, se marca el objetivo "llegar". Se guarda enseguida (solo si cambió algo).
    llegarA: (uid, zona) => base.transaccion(async (tx) => {
      if (typeof zona !== 'string' || !Object.prototype.hasOwnProperty.call(ZONAS, zona)) return { ok: false, error: 'Esa zona no existe.' };
      const { fila } = await asegurar(tx, uid);
      const zonas = leerJson(fila.zonas, [ZONA_INICIAL]).filter(z => ZONAS[z]);
      const objetivos = leerJson(fila.objetivos, {});
      let cambio = false;
      if (!zonas.includes(zona)) { zonas.push(zona); cambio = true; }
      const punto = ZONAS[zona].segura ? zona : fila.punto_seguro;
      if (punto !== fila.punto_seguro) cambio = true;
      for (const [id, m] of Object.entries(misiones)) {
        if (m.escena !== zona || !(OBJETIVOS[id] || []).includes('llegar')) continue;
        const hechos = Array.isArray(objetivos[id]) ? objetivos[id] : [];
        if (!hechos.includes('llegar')) { objetivos[id] = [...hechos, 'llegar']; cambio = true; }
      }
      if (cambio)
        await tx.query(`update jugadores set zonas = $3, punto_seguro = $4, objetivos = $5, version = version + 1, actualizado = $6 where usuario_id = $1 and entorno = $2`,
          [uid, entorno, JSON.stringify(zonas), punto, JSON.stringify(objetivos), ahora()]);
      return { ok: true, cambio, progreso: await leer(tx, uid) };
    }),

    // Paquete de munición del mapa: cada uno se cobra una vez cada 10 minutos (el servidor decide cuántas balas)
    recogerMunicion: (uid, paquete) => base.transaccion(async (tx) => {
      if (!enteroValido(paquete, 0, PAQUETES - 1)) return { ok: false, error: 'Ese paquete no existe.' };
      await asegurar(tx, uid);
      const opId = `paquete-${paquete}-${Math.floor(ahora() / VENTANA_PAQUETE_MS)}`;
      if (await operacionPrevia(tx, uid, opId)) return { ok: false, motivo: 'ya-recogido', progreso: await leer(tx, uid) };
      await tocar(tx, uid, `balas = balas + ${BALAS_PAQUETE}`);
      const resultado = { ok: true, balas: BALAS_PAQUETE };
      await anotar(tx, uid, opId, 'paquete', String(paquete), resultado);
      return { ...resultado, progreso: await leer(tx, uid) };
    }),

    // Balas gastadas al disparar: solo pueden BAJAR (si se repite el pedido, no descuenta dos veces)
    usarBalas: (uid, opId, gastadas) => base.transaccion(async (tx) => {
      if (typeof opId !== 'string' || !OP_ID.test(opId) || !enteroValido(gastadas, 1, 10_000)) return { ok: false, error: 'Pedido inválido.' };
      await asegurar(tx, uid);
      const previa = await operacionPrevia(tx, uid, opId);
      if (previa) return { ...previa, repetida: true, progreso: await leer(tx, uid) };
      await tx.query(`update jugadores set balas = case when balas > $3 then balas - $3 else 0 end, version = version + 1, actualizado = $4
        where usuario_id = $1 and entorno = $2`, [uid, entorno, gastadas, ahora()]);
      const resultado = { ok: true, gastadas };
      await anotar(tx, uid, opId, 'balas', String(gastadas), resultado);
      return { ...resultado, progreso: await leer(tx, uid) };
    }),

    // Armas que tiene una cuenta (para validar qué arma puede mostrar en una sala)
    armasDe: (uid) => base.transaccion(async (tx) => {
      const r = await tx.query(`select articulo from inventario where usuario_id = $1 and entorno = $2 and tipo = 'arma'`, [uid, entorno]);
      return r.rows.map(i => ARTICULOS.get(i.articulo)?.arma).filter(Boolean);
    }),
    // Prendas que tiene una cuenta (para validar qué ropa puede mostrar en una sala)
    prendasDe: (uid) => base.transaccion(async (tx) => {
      const r = await tx.query(`select articulo from inventario where usuario_id = $1 and entorno = $2 and tipo = 'ropa'`, [uid, entorno]);
      return r.rows.map(i => i.articulo);
    }),
  };
}

// Conexión real: PostgreSQL (Supabase) con la biblioteca "pg". La dirección viene de DATABASE_URL.
function basePostgres(url) {
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: url, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 8_000,
    ssl: { rejectUnauthorized: false },     // conexión cifrada con Supabase
  });
  pool.on('error', (e) => console.error('Base de datos:', e.message));
  return {
    async transaccion(fn) {
      const c = await pool.connect();
      try {
        await c.query('begin');
        const tx = { query: async (sql, params) => { const r = await c.query(sql, params); return { rows: r.rows, cambios: r.rowCount }; } };
        const resultado = await fn(tx);
        await c.query('commit');           // recién acá queda guardado
        return resultado;
      } catch (e) {
        try { await c.query('rollback'); } catch (e2) { /* la conexión se cortó: la base descarta la transacción sola */ }
        throw e;
      } finally { c.release(); }
    },
    ejecutar: (sql) => pool.query(sql),
  };
}

module.exports = { crearProgreso, basePostgres, calcularNivel, OP_ID };
