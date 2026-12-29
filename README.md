# O.G.T. · Otro Gato Tramposo

## 1. Subir a GitHub

1. Descomprimí **OGT-Cloudflare-Workers.zip** en tu computadora.
2. Creá un repositorio en GitHub o abrí el que quieras usar. Podés usar un repositorio privado.
3. Elegí **Add file → Upload files**. Arrastrá el contenido de la carpeta descomprimida y guardá con **Commit changes**. Si el repositorio está vacío, elegí **uploading an existing file**.
4. Abrí la rama que subiste, normalmente **main**. En la primera pantalla del repositorio deben verse **wrangler.jsonc**, **package.json**, **package-lock.json**, **src/** y **public/**. La carpeta **src/** incluye el servidor de las partidas.

## 2. Conectar el juego a Cloudflare

1. Entrá en tu cuenta y abrí **Workers & Pages → Create application**. Elegí la opción de **Workers** con **GitHub**. [Panel de Cloudflare](https://dash.cloudflare.com/)
2. Conectá tu cuenta de GitHub y autorizá el repositorio del juego. Seleccionalo en la lista.
3. Completá la configuración con los valores de la tabla y elegí **Save and Deploy**.

| Campo | Valor para este juego |
| --- | --- |
| Nombre del Worker / Project name | `otro-gato-tramposo` |
| Rama de producción | `main`, o la rama a la que subiste el juego |
| Directorio raíz / Root directory | Raíz del repositorio, donde está `wrangler.jsonc` |
| Comando de compilación / Build command | Dejalo vacío |
| Comando de despliegue / Deploy command | `npx wrangler deploy` |
| Variables y secretos del juego | Dejá los campos vacíos |
| Plan | Workers Free |

El nombre del Worker debe coincidir con el campo `name` de **wrangler.jsonc**. La configuración incluida publica los archivos de **public/** y crea el Durable Object **GameRoom** con almacenamiento SQLite para las salas. La integración con GitHub vuelve a desplegar cuando subís cambios a la rama de producción. [Integración oficial con GitHub](https://developers.cloudflare.com/workers/ci-cd/builds/) · [Configuración de compilación y despliegue](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)

## 3. Obtener el link y probar con un amigo

1. Esperá a que Cloudflare indique que el despliegue terminó. Abrí el Worker y usá **Visit** o copiá su dirección de producción en **Settings → Domains & Routes**. Si tu cuenta te pide elegir un subdominio de **workers.dev**, completá ese paso. La dirección tendrá la forma `https://otro-gato-tramposo.TU-SUBDOMINIO.workers.dev`. [Dominios workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)
2. Abrí esa dirección, aceptá el aviso de edad y creá un **Duelo de gatos**. En la sala, tocá **Copiar enlace** y mandáselo a tu amigo.
3. Pedile que entre desde el celu con datos móviles. Al aparecer los dos apodos, tocá **Repartir cartas**. La Mac puede estar apagada después de la publicación.

## Si algo falla

- **Cloudflare pide una carpeta de salida para un sitio estático.** Volvé a **Workers & Pages → Create application**, seleccioná un **Worker** y conectá GitHub desde ahí. El juego necesita el servidor de salas además de los archivos de la web.
- **El despliegue dice “Missing entry-point” o no encuentra el archivo de configuración.** Revisá la rama y el directorio raíz. Si subiste una carpeta contenedora, elegí esa carpeta como raíz.
- **El juego abre pero no crea salas.** En **Settings → Bindings**, comprobá que exista **ROOMS** vinculado a **GameRoom**. El despliegue desde este repositorio aplica el binding y la migración `new_sqlite_classes` definidos en **wrangler.jsonc**. [Diagnóstico de compilaciones](https://developers.cloudflare.com/workers/ci-cd/builds/troubleshoot/)

**Costo.** Esta versión usa recursos disponibles en Workers Free. Aplican cuotas de solicitudes, ejecución y almacenamiento. Si se supera una cuota gratuita, las operaciones pueden fallar hasta que se restablezca. [Cuotas oficiales de Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/)

## Prueba local opcional

Con Node.js 22.19 o posterior, desde la raíz del proyecto:

```sh
npm ci
npm run check
npm run dev
```

Abrí la dirección local que imprima Wrangler. `npm run check` empaqueta el Worker y comprueba sus bindings en modo de simulación. El enlace público se obtiene al desplegar en tu cuenta.
