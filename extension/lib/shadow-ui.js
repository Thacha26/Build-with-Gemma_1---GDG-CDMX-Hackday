/**
 * lib/shadow-ui.js
 * Crea la UI flotante (botón + panel de estado) dentro de un Shadow DOM
 * propio, anclado a <html> en vez de <body>.
 *
 * Por qué: en páginas reales (no en el mockup de demo) es común que algún
 * contenedor tenga `transform`/`filter`/`perspective` en CSS, lo cual cambia
 * el "containing block" de cualquier descendiente con `position: fixed` -
 * en vez de anclarse al viewport, se ancla a ese contenedor transformado, y
 * el botón "salta" de esquina o queda mal posicionado según el layout de
 * cada sitio. Un Shadow DOM además aísla nuestro CSS del CSS del sitio (y
 * viceversa), así que ninguna regla `button { ... }` ni `!important` de la
 * página puede alterar nuestro botón.
 */
(function (global) {
  const CSS_UI = `
    :host {
      all: initial;
    }
    #boton {
      all: unset;
      position: fixed;
      bottom: 24px;
      right: 24px;
      width: 64px;
      height: 64px;
      min-width: 64px;
      min-height: 64px;
      border-radius: 50%;
      background: #0b5fff;
      color: #ffffff;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 28px;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
      cursor: pointer;
      z-index: 2147483000;
      border: 3px solid #ffffff;
      transition: transform 0.15s ease, background-color 0.15s ease;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    #boton:hover {
      transform: scale(1.06);
    }
    #boton:focus-visible {
      outline: 4px solid #ffd400;
      outline-offset: 3px;
    }
    #boton[data-estado="escuchando"] {
      background: #d1002a;
      animation: pulso 1.1s ease-in-out infinite;
    }
    #boton[data-estado="procesando"] {
      background: #b8860b;
    }
    #boton[data-estado="confirmando"] {
      background: #8a2be2;
    }
    #boton[data-estado="listo"],
    #boton[data-estado="preguntando"] {
      background: #0b8f3a;
    }
    @keyframes pulso {
      0% { box-shadow: 0 0 0 0 rgba(209, 0, 42, 0.55); }
      70% { box-shadow: 0 0 0 18px rgba(209, 0, 42, 0); }
      100% { box-shadow: 0 0 0 0 rgba(209, 0, 42, 0); }
    }
    #panel {
      position: fixed;
      bottom: 100px;
      right: 24px;
      max-width: 320px;
      min-width: 220px;
      background: #ffffff;
      color: #111111;
      border-radius: 12px;
      padding: 14px 16px;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25);
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      font-size: 15px;
      line-height: 1.4;
      z-index: 2147483000;
      border: 1px solid #d8d8d8;
    }
    #estado {
      font-weight: 600;
    }
    #transcripcion {
      margin-top: 6px;
      font-style: italic;
      color: #4a4a4a;
      min-height: 1.2em;
    }
    @media (prefers-color-scheme: dark) {
      #panel {
        background: #1e1e1e;
        color: #f2f2f2;
        border-color: #3a3a3a;
      }
      #transcripcion {
        color: #c7c7c7;
      }
    }
    @media (max-width: 420px) {
      #panel {
        right: 12px;
        left: 12px;
        max-width: none;
      }
      #boton {
        right: 16px;
        bottom: 16px;
      }
    }
  `;

  function crearUI() {
    const existente = document.getElementById('compa-digital-host');
    if (existente && existente.shadowRoot) {
      return leerReferencias(existente.shadowRoot);
    }

    const host = document.createElement('div');
    host.id = 'compa-digital-host';
    // Anclado a <html>, no a <body>: casi ningún sitio le pone `transform`
    // al elemento raíz, así que `position: fixed` dentro del shadow root
    // se ancla de forma confiable al viewport real.
    document.documentElement.appendChild(host);

    const shadow = host.attachShadow({ mode: 'open' });

    const estilo = document.createElement('style');
    estilo.textContent = CSS_UI;
    shadow.appendChild(estilo);

    const panel = document.createElement('div');
    panel.id = 'panel';
    panel.setAttribute('role', 'status');

    const estado = document.createElement('div');
    estado.id = 'estado';
    estado.setAttribute('aria-live', 'polite');
    estado.textContent = 'Compa Digital listo. Toque el micrófono o use Alt+Shift+C.';

    const transcripcion = document.createElement('div');
    transcripcion.id = 'transcripcion';

    panel.appendChild(estado);
    panel.appendChild(transcripcion);

    const boton = document.createElement('button');
    boton.id = 'boton';
    boton.type = 'button';
    boton.setAttribute('aria-label', 'Activar Compa Digital, asistente de voz para trámites');
    boton.innerHTML = '<span aria-hidden="true">🎙️</span>';

    shadow.appendChild(panel);
    shadow.appendChild(boton);

    return { boton, panel, estado, transcripcion };
  }

  function leerReferencias(shadow) {
    return {
      boton: shadow.getElementById('boton'),
      panel: shadow.getElementById('panel'),
      estado: shadow.getElementById('estado'),
      transcripcion: shadow.getElementById('transcripcion'),
    };
  }

  global.CompaDigital = global.CompaDigital || {};
  global.CompaDigital.shadowUI = { crearUI };
})(typeof window !== 'undefined' ? window : globalThis);
