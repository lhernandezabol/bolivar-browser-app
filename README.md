# Bolivar Browser

Aplicación de escritorio basada en Electron para navegar por sitios web y guardar manualmente el HTML visible de una página para su procesamiento local.

## Requisitos

- Node.js 22.12 o posterior (requisito de Electron 45).
- npm.

## Instalación y ejecución

```bash
npm install
npm run build
npm start
```

`npm run build` compila main y preload para Electron, verifica los tipos del renderer sin emitir CommonJS, genera `dist/renderer/renderer.js` como bundle IIFE de navegador con esbuild y copia la interfaz, Bootstrap, Bootstrap Icons y sus fuentes desde dependencias locales.

`npm test` reconstruye el proyecto, ejecuta las pruebas estáticas, prueba la navegación Chromium a example.com y valida descarga secuencial, pausa/reanudación y bloqueos con un servidor HTTP local simulado.

## Funcionalidades

- Navegación HTTP/HTTPS con controles de atrás, adelante, recarga, detención e inicio.
- Los sitios se cargan en un `WebContentsView` aislado de la interfaz local.
- Guardado manual del DOM HTML actual mediante el diálogo nativo de guardar.
- Los archivos y el registro JSON Lines (`saved-pages.jsonl`) se guardan en la carpeta `Bolivar Browser/saved-pages` del directorio de datos del usuario. La ubicación concreta depende del sistema operativo.
- El guardado conserva el HTML disponible en el documento; no empaqueta imágenes, hojas de estilo ni otros recursos del sitio.
- **Descarga automática** pide la plantilla de listado con `{page}`, página inicial/final y carpeta de destino. Recorre cada listado y sus detalles secuencialmente antes de avanzar.
- Los archivos se guardan en `listados/pagina_NNNN.html`, `detalles/detalle_ID.html` y `control/progreso.json` dentro de la carpeta elegida. El progreso guarda URLs, estado, nombres, tamaños y SHA-256 para deduplicar, reanudar y validar integridad.
- localhost, `127.0.0.1` y `::1` siguen permitidos para pruebas. `https://sea.ambiente.gob.sv` está autorizado por defecto. Los demás orígenes externos pueden autorizarse mediante `BOLIVAR_BROWSER_AUTHORIZED_DOWNLOAD_ORIGINS`, una lista separada por comas de orígenes HTTP/HTTPS exactos, sin rutas ni comodines. Por ejemplo, en PowerShell:

  ```powershell
  $env:BOLIVAR_BROWSER_AUTHORIZED_DOWNLOAD_ORIGINS = "https://portal.example,https://datos.example"
  npm start
  ```

- Cada ejecución y sus referencias de detalle deben permanecer en el mismo origen autorizado; las redirecciones a otra URL siguen bloqueadas. El adaptador local conserva el contrato `data-bolivar-*` del servidor simulado. El origen exacto `https://sea.ambiente.gob.sv` tiene un adaptador registrado en `src/config/source-validation-adapters.ts`. La validación de detalle se basa en la estructura guardada disponible: `.card.card-header-actions`, título “Detalle del proyecto”, pestañas `#cardTab` y paneles `.tab-pane` de `#cardTabContent`; valida la relación entre pestañas y paneles y que todos los paneles estén en el HTML capturado. La validación del listado SEA queda explícitamente pendiente: falta el HTML guardado de ese tipo para confirmar sus selectores de tabla, referencias y paginación.
- La captura reutiliza la misma extracción del documento HTML que el guardado manual. Ante CAPTCHA, respuesta HTTP 403/429 u otro error HTTP, redirección, restricción o estructura inesperada, detiene el recorrido y conserva el progreso. La configuración de orígenes solo autoriza el destino; no evita ni automatiza verificaciones humanas o bloqueos.
- Los adaptadores se prueban sin peticiones externas con archivos HTML guardados en `tests/fixtures/validation/`; el smoke test los carga desde disco con `file://` y comprueba tanto el adaptador local como uno con selectores de otro formato.

## Seguridad

La ventana local usa `contextIsolation`, `sandbox` y `webSecurity`, con `nodeIntegration` deshabilitado. El contenido web remoto no tiene preload ni acceso al puente IPC. El puente expone únicamente navegación, controles, guardado, descarga secuencial, selección de carpeta y estado de la interfaz. La descarga automática permite loopback, el origen SEA predeterminado y los orígenes exactos configurados; ante bloqueos se detiene y no resuelve CAPTCHA ni elude restricciones de acceso.

Las ventanas emergentes conservan las preferencias de seguridad heredadas de Chromium/Electron. No se alteran identificadores del navegador ni se automatizan verificaciones humanas.
