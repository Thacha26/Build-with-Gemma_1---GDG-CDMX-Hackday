# Trámite Hablado — mockups de demostración

Esta carpeta contiene páginas HTML estáticas que **simulan** portales gubernamentales
mexicanos (CFE e IMSS) para usarlas en la demo en vivo del hackathon "Build with Gemma"
(GDG CDMX). Existen porque los sitios reales suelen tener CAPTCHA, cambian su HTML sin
aviso, o son poco confiables con el wifi del evento. Ninguna de estas páginas es oficial
ni pertenece a la CFE, al IMSS ni a ningún organismo de gobierno: son solo maquetas
visuales, sin backend, para poder mostrar la extensión funcionando de forma confiable.

## Archivos

- `cfe-mockup.html` — mockup de un portal de pago de recibo de luz (tema verde, estilo CFE).
- `imss-mockup.html` — mockup de un portal de solicitud de citas médicas (tema azul, estilo IMSS).
- `shared-demo.css` — hoja de estilos compartida por ambos mockups (alto contraste, tipografía grande, modo oscuro).

Todo es HTML/CSS puro, sin frameworks, sin paso de compilación y sin dependencias
externas (nada de CDNs), para que funcione completamente offline durante la demo.

## Cómo abrir los mockups

Hay dos formas de verlos en Chrome; cualquiera funciona para la demo:

### Opción 1 — Abrir el archivo directamente (`file://`)

1. Abre Chrome.
2. Arrastra `cfe-mockup.html` o `imss-mockup.html` a una pestaña, o usa `Ctrl+O` y
   selecciona el archivo dentro de la carpeta `demo/`.

### Opción 2 — Servirlos con un servidor local

Desde la carpeta `demo/` de este repositorio:

```bash
python -m http.server 8000
```

Luego abre en Chrome:

- http://localhost:8000/cfe-mockup.html
- http://localhost:8000/imss-mockup.html

## Cómo probar la extensión con estos mockups

1. Ve a `chrome://extensions`, activa el "Modo de desarrollador" y usa
   "Cargar descomprimida" (Load unpacked) apuntando a la carpeta `extension/` del
   repositorio.
2. Abre `cfe-mockup.html` (o sírvelo con el servidor local) y usa el botón flotante
   de micrófono que agrega la extensión para dictar los datos del formulario
   ("Pago de tu recibo de luz") por voz.
3. Abre `imss-mockup.html` y repite el flujo con el formulario "Solicitar cita
   médica" para mostrar que la extensión **no está hardcodeada a un solo sitio**:
   detecta y llena campos en dos portales visualmente distintos.

## Por qué los campos tienen `<label for="...">` de verdad

A propósito, ambos mockups usan asociaciones reales `<label for="id">` (no solo
`placeholder`) en cada campo, además de `aria-describedby` con pistas adicionales.
Esto le da a la lógica de detección de campos de la extensión (que busca
`<label for>`, `aria-label`, `placeholder` y texto cercano) una señal real y limpia
con la que trabajar, tal como debería exponerla un sitio de gobierno bien construido
— o incluso uno mal construido pero que al menos etiquetó sus campos correctamente.

El campo `monto_pago` en el mockup de CFE lleva además `data-sensible="true"` y un
resaltado visual (icono de candado + texto "Dato sensible", no solo color) para que
la extensión pueda tratarlo con más cuidado por tratarse de un monto de dinero.

## Notas

- Los botones "Pagar" y "Solicitar cita" no envían nada a ningún servidor: solo
  muestran un mensaje de éxito no bloqueante en la misma página.
- Intencionalmente no se usan `alert()`, `confirm()` ni `prompt()` en estas páginas,
  ya que son diálogos bloqueantes que interrumpirían una demo controlada por voz.
