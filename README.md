# Lunaria · Prueba multijugador

Juego 2D chibi para jugar **de a dos** desde dispositivos y conexiones diferentes:
salas con código, personajes que caminan juntos por la plaza y chat en tiempo real.
El combate del bosque sigue siendo individual.

## Qué hay en esta carpeta

| Archivo / carpeta | Para qué sirve |
|---|---|
| `server.js` | El servidor: sirve el juego y maneja las salas y el chat (Node.js + Socket.IO). |
| `package.json` | Le dice a Render qué instalar y cómo arrancar (`npm start`). |
| `package-lock.json` | Fija las versiones exactas de las librerías. |
| `public/` | El juego (`index.html`) y todas las imágenes (`assets/`). |
| `.gitignore` | Evita subir la carpeta `node_modules` si alguna vez la generás. |

No guarda nada en archivos: las salas viven en la memoria del servidor y se borran cuando se reinicia o se duerme.

---

## 1) GitHub: subir el proyecto

1. Entrá a **github.com** e iniciá sesión (o creá una cuenta gratis).
2. Arriba a la derecha tocá **+** → **New repository**.
3. En *Repository name* escribí `lunaria-multijugador`. Dejalo en **Public** o **Private** (los dos sirven con Render). **No** marques "Add a README". Tocá **Create repository**.
4. En la página nueva, tocá el enlace **"uploading an existing file"**.
5. Abrí en tu compu la carpeta `Documentos\Lunaria-multijugador`, seleccioná **todo lo que hay adentro** (`server.js`, `package.json`, `package-lock.json`, `README.md`, `.gitignore` y la carpeta `public`) y **arrastralo** a la página de GitHub.
   - Arrastrá el contenido, no la carpeta `Lunaria-multijugador` entera: `package.json` tiene que quedar en la raíz del repositorio.
6. Esperá a que termine de cargar, escribí un mensaje como "Primera versión" y tocá **Commit changes**.
7. Comprobá que en la lista se vean `server.js`, `package.json` y la carpeta `public`.

## 2) Render: publicarlo gratis

1. Entrá a **render.com** y tocá **Get Started** / **Sign up**. Lo más fácil es entrar **con tu cuenta de GitHub**.
2. En el panel, tocá **New +** → **Web Service**.
3. Conectá GitHub si te lo pide y elegí el repositorio `lunaria-multijugador`.
4. Completá así:
   - **Name:** `lunaria` (será parte del link).
   - **Language / Runtime:** `Node`.
   - **Branch:** `main`.
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** elegí **Free**. No elijas ningún otro plan.
5. Tocá **Create Web Service** (o **Deploy Web Service**).
6. Esperá unos minutos hasta que diga **Live**. Arriba aparece tu link, parecido a `https://lunaria-xxxx.onrender.com`.

Si en algún paso Render te pide una tarjeta o un plan pago, **no sigas**: volvé atrás y asegurate de haber elegido **Free**.

**Ojo con el plan Free:** si nadie lo usa durante 15 minutos, el servidor se duerme. La próxima vez que lo abras puede tardar cerca de un minuto en despertar (muestra una pantalla de carga). Al dormirse, las salas abiertas se borran.

## 3) Probarlo

**Con dos pestañas (vos sola):**
1. Abrí tu link de Render. Escribí un nombre y tocá **Crear sala**. Arriba ves `Sala ABCD · 1/2`.
2. En el panel del chat tocá **Copiar link**.
3. Abrí **otra pestaña**, pegá el link, escribí otro nombre y tocá **Unirme** (el código ya aparece puesto).
4. Caminá en una pestaña y mirá la otra: el personaje se mueve igual. Escribí en el chat (tecla **Enter**).

**Con tu amiga:**
1. Creá la sala y mandale el link copiado (por WhatsApp, por ejemplo) o decile el código de 4 letras.
2. Ella abre el link en su celular o compu, elige nombre, ropa y mascota, y toca **Unirme**.
3. ¡Listo! Se ven en la plaza y pueden chatear. Máximo 2 por sala.

## Para cambiar el juego más adelante

Editá los archivos en tu compu y volvé a subirlos a GitHub (**Add file → Upload files**, arrastrando los archivos cambiados). Render publica la versión nueva solo, en unos minutos.

## Probarlo en tu compu (opcional, para cuando instales Node.js)

```
npm install
npm start
```

Después abrí `http://localhost:3000` en dos pestañas.
