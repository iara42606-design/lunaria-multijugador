# Lunaria · Guardado permanente (cuentas + base de datos)

## Qué cambió y por qué se perdían las monedas

Antes, las monedas y las compras vivían en dos lugares que se borran solos:
- **Jugando sola:** en la memoria de la pestaña. Al recargar volvían a 0.
- **En una sala:** en la memoria del servidor, dentro de esa sala. Cada sala nueva empezaba en 0, y al reiniciarse Render se borraba todo.

Ahora el progreso es de tu **cuenta**, no de la conexión ni de la sala:
- **Inicio de sesión:** lo hace **Supabase Auth**, un servicio establecido. Este juego no guarda contraseñas.
- **Dónde se guarda:** en una base de datos **PostgreSQL de Supabase**.
- **Quién la cambia:** solo el servidor (`server.js` + `progreso.js`), y cada compra, recompensa o paquete es **una transacción**: o pasa todo o no pasa nada.
- **Pedidos repetidos:** cada pedido lleva un identificador. Si llega dos veces (doble clic, reconexión, reintento), no se cobra dos veces.
- **Salas:** ya no tocan las monedas. Solo saben qué armas tenés, para mostrar bien la que llevás equipada.
- **Sin cuenta:** se puede jugar igual, pero el juego avisa "Sin cuenta · no se guarda".

### Qué se guarda

| Dato | Dónde |
|---|---|
| Nombre, personaje (ropa), mascota, arma equipada | `jugadores` |
| Experiencia, monedas, balas (munición) | `jugadores` |
| Nivel y progreso hacia el siguiente | Lo **calcula el servidor** a partir de la experiencia (reglas en `public/partida.json`) y queda en `jugadores.nivel` en la misma transacción de la recompensa. |
| Zonas desbloqueadas y último punto seguro | `jugadores.zonas` y `jugadores.punto_seguro`. Se guardan al llegar a una zona. Puntos seguros: la plaza, la Posada y la Armería (el bosque no). |
| Objetivos parciales de cada misión | `jugadores.objetivos` (por ejemplo "Llegar al bosque"). Al completar la misión vuelven a empezar. |
| Ropa comprada y ropa puesta | `inventario` (tipo `ropa`) y `jugadores.ropa` |
| Peleas ("encuentros") | `encuentros`. Cada pelea la abre el servidor y paga **una sola vez**. Si se corta, queda abandonada y no paga. |
| Armas compradas (y, cuando existan, escudos, ropa y objetos) | `inventario` |
| Misiones completadas y animales rescatados | `misiones` |
| Cada compra o recompensa ya cobrada (contra duplicados) | `operaciones` |

## Archivos

| Archivo | Para qué |
|---|---|
| `server.js` | Verifica la sesión con Supabase y expone `/api/progreso`, `/api/comprar`, `/api/recompensa`, `/api/encuentro`, `/api/encuentro/abandonar`, `/api/lugar`, `/api/municion`, `/api/balas` y `/api/perfil`. |
| `progreso.js` | Todas las operaciones de la base de datos (transacciones, duplicados, saldo inicial). |
| `db/001_progreso.sql`, `002_ropa.sql`, `003_partida.sql` | El esquema de la base de datos. El servidor los corre solos al arrancar, en orden; **nunca borran datos**. |
| `public/partida.json` | Reglas de la partida: experiencia por nivel, zonas, puntos seguros, objetivos y duración mínima de una pelea. |
| `package.json` | Se agregó la biblioteca `pg` (para conectarse a PostgreSQL). |
| `public/index.html` | Inicio de sesión, "Cargando progreso…", "Guardando…", "Progreso guardado", "No se pudo guardar. Reintentar". |
| `public/armeria-catalogo.json` | Precios, recompensas, saldo inicial y bono de prueba. |
| `pruebas/probar-progreso.js` | Prueba de la lógica con una base local. No hace falta subirlo. |

---

## Configuración (una sola vez)

### Plan gratuito de Supabase: límites

**No hace falta tarjeta.** Los límites pueden cambiar, así que revisalos en supabase.com/pricing.
- **Base de datos:** 500 MB (alcanza para muchísimas cuentas de este juego).
- **Pausa por inactividad:** si el proyecto pasa **una semana sin uso**, se pausa. Se reactiva desde el panel ("Restore"), sin perder datos.
- **Correos de confirmación:** el servicio de correo incluido manda **muy pocos por hora**, solo para pruebas. Si muchas personas crean cuenta a la vez, algunas tienen que esperar. (Más abajo está cómo desactivar la confirmación mientras probás.)
- **Proyectos:** hasta 2 proyectos gratis.

**No actives nada pago.**

### 1. Crear el proyecto en Supabase
1. Entrá a **https://supabase.com** → *Start your project* → registrate (con GitHub es lo más fácil).
2. **New project**:
   - **Name:** `lunaria`.
   - **Database Password:** apretá *Generate a password* y **guardala** en un lugar seguro. Si elegís una vos, usá solo letras y números.
   - **Region:** la más cercana (por ejemplo *South America (São Paulo)*).
   - **Plan:** *Free*.
3. Esperá un par de minutos a que diga que está listo.

### 2. Copiar los 3 datos que necesita el servidor
1. **SUPABASE_URL:** en el panel del proyecto, *Project Settings* (engranaje) → *Data API* → **Project URL** (algo como `https://abcd1234.supabase.co`).
2. **SUPABASE_ANON_KEY:** *Project Settings* → *API Keys* → la clave **anon / public** (o *publishable*).
   - Esta clave es **pública por diseño**: el navegador la usa para iniciar sesión.
   - **No uses** la *service_role* / *secret*.
3. **DATABASE_URL:** botón **Connect** (arriba) → pestaña *Connection String* → **Session pooler**. Copiá la dirección, que empieza con `postgresql://postgres.` y termina en `:5432/postgres`.
   - Reemplazá `[YOUR-PASSWORD]` por la contraseña del paso 1.
   - Usá *Session pooler* y no *Direct connection*: Render gratis no se conecta por IPv6.
   - **Esta dirección es SECRETA:** tiene la contraseña de la base. Nunca la pegues en el código ni en GitHub.

### 3. Configurar el inicio de sesión
En Supabase → *Authentication*:
1. *URL Configuration* → **Site URL** = `https://lunaria-multijugador.onrender.com` → *Save*.
2. *Sign In / Providers* → **Email** tiene que estar activado.
   - **Confirm email** activado (recomendado): al crear la cuenta llega un correo, y recién después se puede iniciar sesión.
   - Desactivado: se entra enseguida. Es más cómodo para probar, pero cualquiera puede registrar un correo ajeno.

### 4. Cargar las variables en Render
Render → tu servicio **lunaria-multijugador** → **Environment** → *Add Environment Variable*:

| Key | Value |
|---|---|
| `SUPABASE_URL` | la Project URL |
| `SUPABASE_ANON_KEY` | la clave anon/public |
| `DATABASE_URL` | la dirección del Session pooler, con tu contraseña |

*Save Changes*.

**Optativo: `MODO_PRUEBA` = `si`.** Usa las monedas de desarrollo: cada cuenta recibe **una sola vez** el bono de prueba (200 monedas, se cambia en el catálogo). Esas cuentas de prueba están **separadas** de las normales: no se mezclan y no pasan de una a otra. Recargar, reconectar o cambiar de sala **no** vuelve a dar el bono. Para volver al juego normal, borrá la variable.

### 5. Revisar el comando de instalación en Render
Render → *Settings* → **Build Command** tiene que ser:
```
npm install
```
(`npm ci` no sirve esta vez, porque `package-lock.json` todavía no incluye `pg`.)

### 6. Subir los archivos a GitHub
Desde la carpeta **"Subir a GitHub - Posada"**, arrastrá a GitHub:
- la carpeta `public`
- la carpeta `db`
- `server.js`
- `progreso.js`
- `package.json`
- (optativo) la carpeta `pruebas` y este `GUARDADO.md`

Después tocá *Commit changes*. Render se actualiza solo en unos minutos.

### 7. Comprobar que quedó funcionando
1. En Render → *Logs* tiene que aparecer **`Guardado permanente listo (normal)`**.
   - Si dice `Guardado permanente APAGADO`, falta alguna variable.
   - Si dice `No se pudieron preparar las tablas`, revisá `DATABASE_URL` (la contraseña, y que sea el *Session pooler*).
2. En Supabase → *Table Editor* tienen que aparecer las tablas `jugadores`, `inventario`, `operaciones`, `misiones` y `encuentros`.
   - Si no aparecen: *SQL Editor* → pegá el contenido de `db/001_progreso.sql` → *Run*; después lo mismo con `002_ropa.sql` y `003_partida.sql`.
3. Abrí el juego y creá una cuenta.
4. Hacé las pruebas de la lista de abajo **en el sitio real**. Recién ahí podés dar el guardado por funcionando.

## Cuándo se guarda
- **Al instante:** compras, recompensas, subidas de nivel, llegada a una zona (zona desbloqueada, punto seguro, objetivo "llegar").
- **Cada 1,5 segundos, solo si cambió algo:** nombre, personaje, ropa, mascota, arma equipada y balas usadas. Nunca se escribe en cada fotograma.
- **Al cerrar o recargar la página:** se mandan las balas usadas y se avisa que la pelea se cortó. No hace falta cerrar la pestaña para guardar.
- **"Guardar ahora":** botón de respaldo arriba a la izquierda. No es obligatorio.
- "✓ Progreso guardado" aparece **solo** cuando el servidor confirmó que la base guardó.

## Continuar partida
Al iniciar sesión, el juego carga el progreso **antes** de dejar jugar y muestra "Continuar partida" con el nivel, la experiencia, las monedas, las balas, la última zona segura, las misiones y las zonas. Al continuar, aparecés en tu último punto seguro.

Si la página se cerró en plena pelea: lo ya confirmado queda, las balas gastadas no vuelven, esa pelea no da recompensa y volvés al punto seguro con la pelea de cero. La vida de Zarzor no se guarda nunca.

## Pruebas para hacer en el sitio publicado
1. Ganarle a Zarzor → comprar munición → **recargar**: las monedas y las balas siguen.
2. **Cerrar sesión** y volver a entrar: todo sigue.
3. Crear una sala, salir y unirse a otra: el saldo no cambia.
4. En Render, *Manual Deploy → Restart*. Volver a entrar: todo sigue.
5. Doble o triple clic en "Comprar": cobra una sola vez.
6. Si un día la base no responde: aparece "No se pudo guardar. Reintentar" y no se cobra nada.
7. Otra cuenta (otro correo): empieza en 0, separada.
8. Ganar dos veces (con 40 s entre victorias): sube al **nivel 2**. Recargar: sigue en nivel 2.
9. Entrar a la Posada, recargar y tocar *Continuar partida*: aparecés en la Posada.
10. Entrar con la misma cuenta desde el celular y la compu a la vez: lo que comprás en uno aparece en el otro en menos de 30 segundos.

## Si algo falla
- **"No se pudo cargar tu progreso" al entrar:** no se borra nada. Tocá *Reintentar*. Si sigue, mirá Render → *Logs*.
- **El proyecto de Supabase se pausó:** entrá al panel de Supabase y tocá *Restore project*.
- **La prueba local:** con Node instalado, `npm run probar-guardado`.
