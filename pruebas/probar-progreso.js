// =====================================================================
//  PRUEBA DE LA LÓGICA DE GUARDADO (no se usa en el juego)
//  Corre progreso.js contra una base SQLite en un archivo temporal, con las MISMAS
//  consultas que usa PostgreSQL. Sirve para comprobar transacciones, duplicados,
//  reinicios y fallos SIN tener Supabase. No prueba la conexión real a Supabase.
//  Uso:  node pruebas/probar-progreso.js
// =====================================================================
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { crearProgreso } = require('../progreso.js');
const catalogo = require('../public/armeria-catalogo.json');
const boutique = require('../public/boutique-catalogo.json');
const partida = require('../public/partida.json');
const MISIONES = { 'bosque-zarzor': { animales: 3, escena: 'bosque' } };

const ESQUEMA = `
create table if not exists jugadores (usuario_id text not null, entorno text not null, nombre text not null default '',
  conjunto integer not null default 0, mascota text not null default 'gato', nivel integer not null default 1,
  experiencia integer not null default 0 check (experiencia >= 0), monedas integer not null default 0 check (monedas >= 0),
  balas integer not null default 0 check (balas >= 0), arma text not null default 'espada', bono_prueba integer not null default 0,
  ultima_recompensa integer not null default 0, ropa text not null default '{}', version integer not null default 0, creado integer not null, actualizado integer not null,
  zonas text not null default '["plaza"]', punto_seguro text not null default 'plaza', objetivos text not null default '{}',
  primary key (usuario_id, entorno));
create table if not exists inventario (usuario_id text not null, entorno text not null, articulo text not null, tipo text not null,
  cantidad integer not null default 1, primary key (usuario_id, entorno, articulo));
create table if not exists operaciones (usuario_id text not null, entorno text not null, op_id text not null, tipo text not null,
  detalle text not null default '', resultado text not null default '', creado integer not null, primary key (usuario_id, entorno, op_id));
create table if not exists misiones (usuario_id text not null, entorno text not null, mision text not null, veces integer not null default 0,
  animales integer not null default 0, primary key (usuario_id, entorno, mision));
create table if not exists encuentros (usuario_id text not null, entorno text not null, id text not null, mision text not null,
  empezado integer not null, terminado integer, resultado text not null default 'abierto', primary key (usuario_id, entorno, id));`;

// Adaptador SQLite con la misma forma que basePostgres. falla: función que puede tirar un error a propósito.
function baseSqlite(archivo, opciones = {}) {
  const db = new DatabaseSync(archivo);
  db.exec(ESQUEMA);
  let fila = Promise.resolve();
  const convertir = (sql) => sql.replace(/\$(\d+)/g, '?$1').replace(/\sfor update/gi, '');
  return {
    db,
    transaccion(fn) {
      const paso = fila.then(async () => {
        db.exec('begin immediate');
        try {
          const tx = { query: async (sql, params = []) => {
            if (opciones.falla) opciones.falla(sql);
            const st = db.prepare(convertir(sql));
            if (/^\s*select|returning/i.test(sql)) return { rows: st.all(...params), cambios: 0 };
            const r = st.run(...params); return { rows: [], cambios: Number(r.changes) };
          } };
          const res = await fn(tx);
          db.exec('commit');
          return res;
        } catch (e) { db.exec('rollback'); throw e; }
      });
      fila = paso.catch(() => {});
      return paso;
    },
    cerrar() { db.close(); },
  };
}

const archivo = path.join(os.tmpdir(), `lunaria-prueba-${process.pid}.sqlite`);
let reloj = 1_000_000;
const ahora = () => reloj;
const abrir = (entorno = 'normal', opciones) => { const base = baseSqlite(archivo, opciones); return { base, p: crearProgreso({ base, catalogo, ropa: boutique, misiones: MISIONES, partida, entorno, ahora }) }; };
// Una victoria de verdad: el servidor abre la pelea, pasa el tiempo mínimo y recién ahí se cobra
async function victoria(prog, uid, opId, mision = 'bosque-zarzor') {
  const e = await prog.empezarEncuentro(uid, 'enc-' + opId, mision);
  reloj += partida.combate.minimoMs + 1000;
  return prog.recompensa(uid, opId, mision, e.encuentro);
}
const IARA = '11111111-1111-1111-1111-111111111111', SOFI = '22222222-2222-2222-2222-222222222222';
const resultados = [];
async function prueba(nombre, fn) {
  try { await fn(); resultados.push(['✔', nombre]); }
  catch (e) { resultados.push(['✘', nombre + ' → ' + e.message]); }
}

(async () => {
  let { base, p } = abrir();

  await prueba('Cuenta nueva: saldo inicial una sola vez y armas iniciales', async () => {
    const a = await p.cargar(IARA); assert.strictEqual(a.nueva, true);
    assert.strictEqual(a.progreso.monedas, catalogo.monedasIniciales);
    assert.deepStrictEqual(a.progreso.armas.sort(), ['espada', 'pistola', 'shuriken']);
    const b = await p.cargar(IARA); assert.strictEqual(b.nueva, false);
    assert.strictEqual(b.progreso.monedas, catalogo.monedasIniciales);
  });

  await prueba('Recompensa de misión: monedas, experiencia, misión y animales; repetirla no paga dos veces', async () => {
    const r = await victoria(p, IARA, 'r-aaaaaaaa', 'bosque-zarzor');
    assert.strictEqual(r.ok, true); assert.strictEqual(r.progreso.monedas, 30); assert.strictEqual(r.progreso.experiencia, 50);
    assert.deepStrictEqual(r.progreso.misiones['bosque-zarzor'], { veces: 1, animales: 3 });
    const otra = await victoria(p, IARA, 'r-aaaaaaaa', 'bosque-zarzor');
    assert.strictEqual(otra.repetida, true); assert.strictEqual(otra.progreso.monedas, 30);
    const apurada = await victoria(p, IARA, 'r-bbbbbbbb', 'bosque-zarzor');
    assert.strictEqual(apurada.ok, false); assert.strictEqual(apurada.progreso.monedas, 30);
    reloj += 41_000;
    const segunda = await victoria(p, IARA, 'r-cccccccc', 'bosque-zarzor');
    assert.strictEqual(segunda.progreso.monedas, 60); assert.strictEqual(segunda.progreso.misiones['bosque-zarzor'].veces, 2);
    assert.strictEqual((await victoria(p, IARA, 'r-dddddddd', 'mision-inventada')).ok, false);
  });

  await prueba('Prueba 1 · Comprar y "recargar": se conserva saldo e inventario', async () => {
    const c = await p.comprar(IARA, 'c-11111111', 'municion-5');
    assert.strictEqual(c.ok, true); assert.strictEqual(c.progreso.monedas, 50); assert.strictEqual(c.progreso.balas, 5);
    const recarga = await p.cargar(IARA);
    assert.strictEqual(recarga.progreso.monedas, 50); assert.strictEqual(recarga.progreso.balas, 5);
  });

  await prueba('Prueba 5 · Repetir la misma compra (reenvío o reconexión): no cobra ni entrega dos veces', async () => {
    const otra = await p.comprar(IARA, 'c-11111111', 'municion-5');
    assert.strictEqual(otra.ok, true); assert.strictEqual(otra.repetida, true);
    assert.strictEqual(otra.progreso.monedas, 50); assert.strictEqual(otra.progreso.balas, 5);
  });

  await prueba('Varios pedidos a la vez de la misma cuenta (dos pestañas): nunca gasta más de lo que tiene', async () => {
    const pedidos = []; for (let i = 0; i < 8; i++) pedidos.push(p.comprar(IARA, `c-simul-${i}aaaa`, 'municion-5'));
    const r = await Promise.all(pedidos);
    assert.strictEqual(r.filter(x => x.ok).length, 5);            // 50 monedas / 10 = 5 compras, ni una más
    const fin = await p.cargar(IARA);
    assert.strictEqual(fin.progreso.monedas, 0); assert.strictEqual(fin.progreso.balas, 30);
  });

  await prueba('Sin monedas: no compra y no cambia nada', async () => {
    const r = await p.comprar(IARA, 'c-22222222', 'municion-5');
    assert.strictEqual(r.ok, false); assert.strictEqual(r.motivo, 'sin-monedas'); assert.strictEqual(r.progreso.monedas, 0);
  });

  await prueba('Arma que ya tiene: "Ya lo tenés", no cobra · artículo pendiente o inventado: no se vende', async () => {
    reloj += 41_000; await victoria(p, IARA, 'r-eeeeeeee', 'bosque-zarzor');
    const r = await p.comprar(IARA, 'c-33333333', 'espada-lunar');
    assert.strictEqual(r.motivo, 'ya-lo-tenes'); assert.strictEqual(r.progreso.monedas, 30);
    assert.strictEqual((await p.comprar(IARA, 'c-44444444', 'escudo-gratis')).ok, false);
  });

  await prueba('Prueba 6 · Fallo de la base en medio de una compra: no se pierde nada ni queda a medias', async () => {
    base.cerrar();
    let romper = false;
    ({ base, p } = abrir('normal', { falla: (sql) => { if (romper && /insert into operaciones/.test(sql)) throw new Error('la base se cayó'); } }));
    romper = true;
    await assert.rejects(p.comprar(IARA, 'c-55555555', 'municion-5'));
    romper = false;
    const despues = await p.cargar(IARA);
    assert.strictEqual(despues.progreso.monedas, 30); assert.strictEqual(despues.progreso.balas, 30);   // ni cobró ni entregó
    const reintento = await p.comprar(IARA, 'c-55555555', 'municion-5');                             // mismo pedido, reintentado
    assert.strictEqual(reintento.ok, true); assert.strictEqual(reintento.progreso.monedas, 20); assert.strictEqual(reintento.progreso.balas, 35);
  });

  await prueba('Balas gastadas: solo bajan, y repetir el aviso no descuenta dos veces', async () => {
    const r = await p.usarBalas(IARA, 'b-11111111', 3); assert.strictEqual(r.progreso.balas, 32);
    const otra = await p.usarBalas(IARA, 'b-11111111', 3); assert.strictEqual(otra.progreso.balas, 32);
    assert.strictEqual((await p.usarBalas(IARA, 'b-22222222', -5)).ok, false);
  });

  await prueba('Paquete de munición del mapa: una vez cada 10 minutos', async () => {
    const r = await p.recogerMunicion(IARA, 0); assert.strictEqual(r.ok, true); assert.strictEqual(r.progreso.balas, 37);
    assert.strictEqual((await p.recogerMunicion(IARA, 0)).ok, false);
    assert.strictEqual((await p.recogerMunicion(IARA, 99)).ok, false);
  });

  await prueba('Perfil: nombre, personaje, mascota y arma (solo una que tenga)', async () => {
    const r = await p.guardarPerfil(IARA, { nombre: 'Iara', conjunto: 4, mascota: 'perrito', arma: 'pistola' });
    assert.deepStrictEqual([r.progreso.nombre, r.progreso.conjunto, r.progreso.mascota, r.progreso.arma], ['Iara', 4, 'perrito', 'pistola']);
    const mal = await p.guardarPerfil(IARA, { arma: 'martillo-dorado', conjunto: 99 });
    assert.strictEqual(mal.progreso.arma, 'pistola'); assert.strictEqual(mal.progreso.conjunto, 4);
  });

  await prueba('Prueba 4 · Reiniciar el servidor (cerrar y abrir la base): los datos siguen', async () => {
    base.cerrar(); ({ base, p } = abrir());
    const r = await p.cargar(IARA);
    assert.deepStrictEqual([r.progreso.monedas, r.progreso.balas, r.progreso.nombre, r.progreso.arma, r.progreso.misiones['bosque-zarzor'].veces],
      [20, 37, 'Iara', 'pistola', 3]);
  });

  await prueba('Prueba 7 · Otra cuenta: progreso separado', async () => {
    const s = await p.cargar(SOFI);
    assert.strictEqual(s.nueva, true); assert.strictEqual(s.progreso.monedas, 0); assert.strictEqual(s.progreso.balas, 0);
    assert.strictEqual((await p.comprar(SOFI, 'c-11111111', 'municion-5')).ok, false);   // el mismo id de Iara no le sirve a Sofi
    assert.strictEqual((await p.cargar(IARA)).progreso.monedas, 20);
  });

  await prueba('Modo de prueba: bono de desarrollo UNA vez, separado de la cuenta normal', async () => {
    const prueba = crearProgreso({ base, catalogo, misiones: MISIONES, partida, entorno: 'prueba', ahora });
    const a = await prueba.cargar(IARA); assert.strictEqual(a.progreso.monedas, catalogo.bonoPrueba);
    await prueba.comprar(IARA, 'c-prueba-111', 'municion-5');
    const b = await prueba.cargar(IARA); assert.strictEqual(b.progreso.monedas, catalogo.bonoPrueba - 10);   // recargar no vuelve a dar el bono
    assert.strictEqual((await p.cargar(IARA)).progreso.monedas, 20);                                         // la cuenta normal no cambió
  });

  // ---------- BOUTIQUE DE ROPA ----------
  await prueba('Boutique (catálogo real): nada sin dibujo para equipar se puede comprar, y no cobra', async () => {
    reloj += 41_000; await victoria(p, SOFI, 'r-sofi-0001', 'bosque-zarzor');   // Sofi: 30 monedas
    for (const id of ['conjunto-maga-luna', 'capa-verde-larga', 'pf-lila-luna']) {
      const r = await p.comprarRopa(SOFI, `ropa-real-${id.slice(0, 8)}`, id);
      assert.strictEqual(r.ok, false); assert.strictEqual(r.motivo, 'no-disponible');
    }
    assert.strictEqual((await p.cargar(SOFI)).progreso.monedas, 30);
    assert.ok(boutique.articulos.every(a => a.precio >= 25 && a.precio <= 50));
  });

  // Copia SOLO PARA LA PRUEBA: como si 3 artículos ya tuvieran su dibujo para el personaje 0
  const listo = JSON.parse(JSON.stringify(boutique));
  for (const id of ['conjunto-maga-luna', 'vestido-luna', 'capa-luna-violeta', 'capa-verde-larga'])
    listo.articulos.find(a => a.id === id).adaptaciones = { 0: { imagen: 'prueba.png' } };
  const pr = crearProgreso({ base, catalogo, ropa: listo, misiones: MISIONES, partida, entorno: 'normal', ahora });
  const darMonedas = async (uid, veces) => { for (let i = 0; i < veces; i++) { reloj += 41_000; await victoria(pr, uid, `r-dar-${uid.slice(0, 4)}-${reloj}`, 'bosque-zarzor'); } };

  await prueba('Boutique: comprar una capa (30), repetir el pedido no cobra dos veces, otra vez → "Ya lo tenés"', async () => {
    const antes = (await pr.cargar(SOFI)).progreso.monedas;   // 30
    const r = await pr.comprarRopa(SOFI, 'ropa-capa-0001', 'capa-verde-larga');
    assert.strictEqual(r.ok, true); assert.strictEqual(r.precio, 30); assert.strictEqual(r.progreso.monedas, antes - 30);
    assert.ok(r.progreso.prendas.includes('capa-verde-larga'));
    const otra = await pr.comprarRopa(SOFI, 'ropa-capa-0001', 'capa-verde-larga');
    assert.strictEqual(otra.repetida, true); assert.strictEqual(otra.progreso.monedas, antes - 30);
    const nueva = await pr.comprarRopa(SOFI, 'ropa-capa-0002', 'capa-verde-larga');
    assert.strictEqual(nueva.motivo, 'ya-lo-tenes'); assert.strictEqual(nueva.progreso.monedas, antes - 30);
  });

  await prueba('Boutique: sin saldo informa cuántas monedas faltan y no entrega nada', async () => {
    const r = await pr.comprarRopa(SOFI, 'ropa-sin-0001', 'vestido-luna');
    assert.strictEqual(r.ok, false); assert.strictEqual(r.motivo, 'sin-monedas'); assert.strictEqual(r.faltan, 40);
    assert.ok(!r.progreso.prendas.includes('vestido-luna'));
  });

  await prueba('Boutique: el conjunto no cobra dos veces las piezas que ya tenés (50 → solo lo que falta)', async () => {
    await darMonedas(SOFI, 4);                                  // +120 → 120
    const v = await pr.comprarRopa(SOFI, 'ropa-vest-0001', 'vestido-luna');      // 40 → 80
    const c = await pr.comprarRopa(SOFI, 'ropa-capl-0001', 'capa-luna-violeta'); // 30 → 50
    assert.ok(v.ok && c.ok); assert.strictEqual(c.progreso.monedas, 50);
    const conj = await pr.comprarRopa(SOFI, 'ropa-conj-0001', 'conjunto-maga-luna');
    assert.strictEqual(conj.ok, true); assert.strictEqual(conj.precio, 25);     // solo faltaban las botas
    assert.deepStrictEqual(conj.entregado.prendas, ['botas-violetas-cordones']);
    assert.strictEqual(conj.progreso.monedas, 25);
    assert.strictEqual((await pr.comprarRopa(SOFI, 'ropa-conj-0002', 'conjunto-maga-luna')).motivo, 'ya-lo-tenes');
  });

  await prueba('Vestidor: se guarda lo que tiene en su espacio; lo ajeno o en otro espacio se descarta', async () => {
    const r = await pr.guardarPerfil(SOFI, { ropa: { ropa: 'vestido-luna', capa: 'capa-luna-violeta', botas: 'botas-violetas-cordones',
      cabello: 'pf-lila-luna' /* no la tiene */, accesorio: 'capa-verde-larga' /* otro espacio */ } });
    assert.deepStrictEqual(r.progreso.ropa, { ropa: 'vestido-luna', capa: 'capa-luna-violeta', botas: 'botas-violetas-cordones' });
    const quitar = await pr.guardarPerfil(SOFI, { ropa: { ropa: 'vestido-luna' } });   // quitar capa y botas
    assert.deepStrictEqual(quitar.progreso.ropa, { ropa: 'vestido-luna' });
    await pr.guardarPerfil(SOFI, { ropa: { capa: 'capa-verde-larga', ropa: 'vestido-luna' } });   // combinar
  });

  await prueba('Boutique: compras y ropa equipada siguen después de "reiniciar" (cerrar y abrir la base)', async () => {
    base.cerrar(); ({ base, p } = abrir());
    const pr2 = crearProgreso({ base, catalogo, ropa: listo, misiones: MISIONES, partida, entorno: 'normal', ahora });
    const r = await pr2.cargar(SOFI);
    assert.deepStrictEqual(r.progreso.prendas.sort(), ['botas-violetas-cordones', 'capa-luna-violeta', 'capa-verde-larga', 'vestido-luna']);
    assert.deepStrictEqual(r.progreso.ropa, { ropa: 'vestido-luna', capa: 'capa-verde-larga' });
    assert.strictEqual(r.progreso.monedas, 25);
    // los precios de la armería no cambiaron
    assert.strictEqual((await pr2.comprar(SOFI, 'c-arm-00001', 'municion-5')).precio, 10);
  });

  // ---------- PARTIDAS: NIVEL, ZONAS, PUNTO SEGURO, PELEAS ----------
  const NINA = '33333333-3333-3333-3333-333333333333', LU = '44444444-4444-4444-4444-444444444444';

  await prueba('Nivel: lo calcula el servidor; subir de nivel queda guardado al instante y sigue al "recargar"', async () => {
    const a = await p.cargar(NINA);
    assert.deepStrictEqual([a.progreso.nivel, a.progreso.xpEnNivel, a.progreso.xpParaSiguiente], [1, 0, 100]);
    reloj += 41_000; const v1 = await victoria(p, NINA, 'r-nina-0001');
    assert.deepStrictEqual([v1.nivel, v1.subioNivel, v1.progreso.xpEnNivel], [1, false, 50]);
    reloj += 41_000; const v2 = await victoria(p, NINA, 'r-nina-0002');
    assert.deepStrictEqual([v2.nivel, v2.subioNivel, v2.progreso.experiencia, v2.progreso.xpEnNivel, v2.progreso.xpParaSiguiente], [2, true, 100, 0, 200]);
    const otra = await p.cargar(NINA);                          // "recargar"
    assert.deepStrictEqual([otra.progreso.nivel, otra.progreso.experiencia, otra.progreso.xpEnNivel], [2, 100, 0]);
    const f = base.db.prepare('select nivel from jugadores where usuario_id = ?').get(NINA);
    assert.strictEqual(f.nivel, 2);                             // también quedó escrito en la base
  });

  await prueba('Peleas: sin pelea registrada, demasiado rápida, ya cobrada o ajena → no paga nada', async () => {
    reloj += 41_000;
    const monedas = (await p.cargar(NINA)).progreso.monedas;
    assert.strictEqual((await p.recompensa(NINA, 'r-nina-sin', 'bosque-zarzor')).motivo, 'sin-pelea');
    assert.strictEqual((await p.recompensa(NINA, 'r-nina-inv', 'bosque-zarzor', 'e-inventado1234')).motivo, 'sin-pelea');
    const e = await p.empezarEncuentro(NINA, 'enc-nina-rapida', 'bosque-zarzor');
    assert.strictEqual((await p.recompensa(NINA, 'r-nina-rap', 'bosque-zarzor', e.encuentro)).motivo, 'muy-rapido');
    assert.strictEqual((await p.recompensa(LU, 'r-lu-ajena', 'bosque-zarzor', e.encuentro)).motivo, 'sin-pelea');   // la pelea de otra cuenta
    reloj += partida.combate.minimoMs;
    const ok = await p.recompensa(NINA, 'r-nina-buena', 'bosque-zarzor', e.encuentro);
    assert.strictEqual(ok.ok, true);
    reloj += 41_000;
    const dos = await p.recompensa(NINA, 'r-nina-dos', 'bosque-zarzor', e.encuentro);   // otro pedido con la misma pelea
    assert.strictEqual(dos.motivo, 'pelea-cerrada'); assert.strictEqual(dos.progreso.monedas, monedas + 30);
    const repetido = await p.empezarEncuentro(NINA, 'enc-nina-rapida', 'bosque-zarzor');   // repetir el pedido: misma pelea
    assert.strictEqual(repetido.encuentro, e.encuentro);
  });

  await prueba('Desconexión en plena pelea: lo confirmado queda, las balas gastadas no vuelven, no hay recompensa', async () => {
    reloj += 41_000;
    await p.comprar(NINA, 'c-nina-balas', 'municion-5');
    const antes = (await p.cargar(NINA)).progreso;
    const e = await p.empezarEncuentro(NINA, 'enc-nina-corte', 'bosque-zarzor');
    await p.usarBalas(NINA, 'b-nina-corte', 3);                 // disparó 3 veces y se cortó la conexión
    reloj += 10_000;
    const ab = await p.abandonarEncuentro(NINA, e.encuentro);  // al volver: esa pelea ya no existe
    assert.strictEqual(ab.abandonado, true);
    const cobro = await p.recompensa(NINA, 'r-nina-corte', 'bosque-zarzor', e.encuentro);
    assert.strictEqual(cobro.ok, false); assert.strictEqual(cobro.motivo, 'pelea-cerrada');
    const luego = (await p.cargar(NINA)).progreso;
    assert.deepStrictEqual([luego.balas, luego.monedas, luego.experiencia, luego.misiones['bosque-zarzor'].veces],
      [antes.balas - 3, antes.monedas, antes.experiencia, antes.misiones['bosque-zarzor'].veces]);
    // reconectarse y repetir el aviso de balas no descuenta dos veces
    await p.usarBalas(NINA, 'b-nina-corte', 3);
    assert.strictEqual((await p.cargar(NINA)).progreso.balas, antes.balas - 3);
  });

  await prueba('Zonas y punto seguro: se desbloquean al llegar; el bosque no es seguro; objetivo parcial "llegar"', async () => {
    const r0 = await p.cargar(LU);
    assert.deepStrictEqual([r0.progreso.zonas, r0.progreso.puntoSeguro], [['plaza'], 'plaza']);
    const posada = await p.llegarA(LU, 'posada');
    assert.deepStrictEqual([posada.progreso.zonas, posada.progreso.puntoSeguro], [['plaza', 'posada'], 'posada']);
    const bosque = await p.llegarA(LU, 'bosque');
    assert.strictEqual(bosque.progreso.puntoSeguro, 'posada');                  // en el bosque no se guarda como punto seguro
    assert.deepStrictEqual(bosque.progreso.objetivos['bosque-zarzor'], ['llegar']);
    assert.strictEqual((await p.llegarA(LU, 'bosque')).cambio, false);         // repetir no escribe de nuevo
    assert.strictEqual((await p.llegarA(LU, 'castillo-inventado')).ok, false);
    reloj += 41_000;
    const gano = await victoria(p, LU, 'r-lu-00001');                          // misión completa
    assert.deepStrictEqual([gano.progreso.misiones['bosque-zarzor'].veces, gano.progreso.objetivos['bosque-zarzor']], [1, []]);
  });

  await prueba('Misma cuenta en dos dispositivos a la vez: no se pierde ningún cambio', async () => {
    reloj += 41_000;
    const antes = (await p.cargar(NINA)).progreso;
    const e = await p.empezarEncuentro(NINA, 'enc-nina-dos-disp', 'bosque-zarzor');
    reloj += partida.combate.minimoMs + 1000;
    await Promise.all([                                                         // dispositivo A y B al mismo tiempo
      p.recompensa(NINA, 'r-nina-dispA', 'bosque-zarzor', e.encuentro),
      p.comprar(NINA, 'c-nina-dispB', 'municion-5'),
      p.usarBalas(NINA, 'b-nina-dispA', 2),
      p.llegarA(NINA, 'armeria'),
      p.guardarPerfil(NINA, { nombre: 'Nina', mascota: 'perrito' }),
    ]);
    const d = (await p.cargar(NINA)).progreso;
    assert.strictEqual(d.monedas, antes.monedas + 30 - 10);
    assert.strictEqual(d.balas, antes.balas + 5 - 2);
    assert.strictEqual(d.experiencia, antes.experiencia + 50);
    assert.deepStrictEqual([d.puntoSeguro, d.nombre, d.mascota], ['armeria', 'Nina', 'perrito']);
  });

  await prueba('Fallo al cargar: no se borra ni se pisa nada (ni nivel ni monedas)', async () => {
    const antes = (await p.cargar(NINA)).progreso;
    base.cerrar();
    const rota = abrir('normal', { falla: (sql) => { if (/^\s*select/i.test(sql)) throw new Error('la base no responde'); } });
    await assert.rejects(rota.p.cargar(NINA));
    await assert.rejects(rota.p.guardarPerfil(NINA, { nombre: 'Pisado' }));
    rota.base.cerrar(); ({ base, p } = abrir());
    const despues = (await p.cargar(NINA)).progreso;
    assert.deepStrictEqual([despues.nivel, despues.experiencia, despues.monedas, despues.nombre], [antes.nivel, antes.experiencia, antes.monedas, antes.nombre]);
  });

  await prueba('Reiniciar el servidor: nivel, zonas, punto seguro, objetivos y misiones siguen; cuentas separadas', async () => {
    base.cerrar(); ({ base, p } = abrir());
    const n = (await p.cargar(NINA)).progreso, l = (await p.cargar(LU)).progreso;
    assert.strictEqual(n.nivel, 2); assert.strictEqual(n.puntoSeguro, 'armeria');
    assert.deepStrictEqual(l.zonas, ['plaza', 'posada', 'bosque']); assert.strictEqual(l.puntoSeguro, 'posada');
    assert.strictEqual(l.misiones['bosque-zarzor'].veces, 1); assert.strictEqual(l.monedas, 30);
    assert.notStrictEqual(n.monedas, l.monedas);
  });

  base.cerrar(); fs.rmSync(archivo, { force: true });
  for (const [m, n] of resultados) console.log(m, n);
  const fallas = resultados.filter(r => r[0] === '✘').length;
  console.log(fallas ? `\n${fallas} prueba(s) fallaron` : `\nTodas las pruebas pasaron (${resultados.length})`);
  process.exitCode = fallas ? 1 : 0;
})();
