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
const MISIONES = { 'bosque-zarzor': { animales: 3 } };

const ESQUEMA = `
create table if not exists jugadores (usuario_id text not null, entorno text not null, nombre text not null default '',
  conjunto integer not null default 0, mascota text not null default 'gato', nivel integer not null default 1,
  experiencia integer not null default 0 check (experiencia >= 0), monedas integer not null default 0 check (monedas >= 0),
  balas integer not null default 0 check (balas >= 0), arma text not null default 'espada', bono_prueba integer not null default 0,
  ultima_recompensa integer not null default 0, ropa text not null default '{}', version integer not null default 0, creado integer not null, actualizado integer not null,
  primary key (usuario_id, entorno));
create table if not exists inventario (usuario_id text not null, entorno text not null, articulo text not null, tipo text not null,
  cantidad integer not null default 1, primary key (usuario_id, entorno, articulo));
create table if not exists operaciones (usuario_id text not null, entorno text not null, op_id text not null, tipo text not null,
  detalle text not null default '', resultado text not null default '', creado integer not null, primary key (usuario_id, entorno, op_id));
create table if not exists misiones (usuario_id text not null, entorno text not null, mision text not null, veces integer not null default 0,
  animales integer not null default 0, primary key (usuario_id, entorno, mision));`;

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
const abrir = (entorno = 'normal', opciones) => { const base = baseSqlite(archivo, opciones); return { base, p: crearProgreso({ base, catalogo, ropa: boutique, misiones: MISIONES, entorno, ahora }) }; };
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
    const r = await p.recompensa(IARA, 'r-aaaaaaaa', 'bosque-zarzor');
    assert.strictEqual(r.ok, true); assert.strictEqual(r.progreso.monedas, 30); assert.strictEqual(r.progreso.experiencia, 50);
    assert.deepStrictEqual(r.progreso.misiones['bosque-zarzor'], { veces: 1, animales: 3 });
    const otra = await p.recompensa(IARA, 'r-aaaaaaaa', 'bosque-zarzor');
    assert.strictEqual(otra.repetida, true); assert.strictEqual(otra.progreso.monedas, 30);
    const apurada = await p.recompensa(IARA, 'r-bbbbbbbb', 'bosque-zarzor');
    assert.strictEqual(apurada.ok, false); assert.strictEqual(apurada.progreso.monedas, 30);
    reloj += 41_000;
    const segunda = await p.recompensa(IARA, 'r-cccccccc', 'bosque-zarzor');
    assert.strictEqual(segunda.progreso.monedas, 60); assert.strictEqual(segunda.progreso.misiones['bosque-zarzor'].veces, 2);
    assert.strictEqual((await p.recompensa(IARA, 'r-dddddddd', 'mision-inventada')).ok, false);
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
    reloj += 41_000; await p.recompensa(IARA, 'r-eeeeeeee', 'bosque-zarzor');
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
    const prueba = crearProgreso({ base, catalogo, misiones: MISIONES, entorno: 'prueba', ahora });
    const a = await prueba.cargar(IARA); assert.strictEqual(a.progreso.monedas, catalogo.bonoPrueba);
    await prueba.comprar(IARA, 'c-prueba-111', 'municion-5');
    const b = await prueba.cargar(IARA); assert.strictEqual(b.progreso.monedas, catalogo.bonoPrueba - 10);   // recargar no vuelve a dar el bono
    assert.strictEqual((await p.cargar(IARA)).progreso.monedas, 20);                                         // la cuenta normal no cambió
  });

  // ---------- BOUTIQUE DE ROPA ----------
  await prueba('Boutique (catálogo real): nada sin dibujo para equipar se puede comprar, y no cobra', async () => {
    reloj += 41_000; await p.recompensa(SOFI, 'r-sofi-0001', 'bosque-zarzor');   // Sofi: 30 monedas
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
  const pr = crearProgreso({ base, catalogo, ropa: listo, misiones: MISIONES, entorno: 'normal', ahora });
  const darMonedas = async (uid, veces) => { for (let i = 0; i < veces; i++) { reloj += 41_000; await pr.recompensa(uid, `r-dar-${uid.slice(0, 4)}-${reloj}`, 'bosque-zarzor'); } };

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
    const pr2 = crearProgreso({ base, catalogo, ropa: listo, misiones: MISIONES, entorno: 'normal', ahora });
    const r = await pr2.cargar(SOFI);
    assert.deepStrictEqual(r.progreso.prendas.sort(), ['botas-violetas-cordones', 'capa-luna-violeta', 'capa-verde-larga', 'vestido-luna']);
    assert.deepStrictEqual(r.progreso.ropa, { ropa: 'vestido-luna', capa: 'capa-verde-larga' });
    assert.strictEqual(r.progreso.monedas, 25);
    // los precios de la armería no cambiaron
    assert.strictEqual((await pr2.comprar(SOFI, 'c-arm-00001', 'municion-5')).precio, 10);
  });

  base.cerrar(); fs.rmSync(archivo, { force: true });
  for (const [m, n] of resultados) console.log(m, n);
  const fallas = resultados.filter(r => r[0] === '✘').length;
  console.log(fallas ? `\n${fallas} prueba(s) fallaron` : `\nTodas las pruebas pasaron (${resultados.length})`);
  process.exitCode = fallas ? 1 : 0;
})();
