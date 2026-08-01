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
      left: 24px;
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
    /* Subtítulos: apoyo visual al audio, estilo subtítulo de video clásico
       (franja oscura, texto blanco grande, centrado abajo). Aparece solo
       mientras se está hablando (ver lib/voice.js) y desaparece al
       terminar - no compite en espacio con el botón/panel, que viven en
       la esquina inferior izquierda. */
    #subtitulos {
      position: fixed;
      left: 50%;
      bottom: 24px;
      transform: translateX(-50%);
      max-width: min(700px, 88vw);
      background: rgba(0, 0, 0, 0.82);
      color: #ffffff;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      font-size: 19px;
      font-weight: 600;
      line-height: 1.4;
      padding: 10px 20px;
      border-radius: 10px;
      text-align: center;
      z-index: 2147483000;
      pointer-events: none;
    }
    #subtitulos[hidden] {
      display: none;
    }
    #panel {
      position: fixed;
      bottom: 100px;
      left: 24px;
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
    #formTexto {
      display: flex;
      gap: 6px;
      margin-top: 10px;
      padding-top: 10px;
      border-top: 1px solid #e2e2e2;
    }
    #entradaTexto {
      flex: 1;
      min-width: 0;
      font: inherit;
      font-size: 13px;
      padding: 6px 8px;
      border-radius: 6px;
      border: 1px solid #bbbbbb;
      background: #ffffff;
      color: #111111;
    }
    #botonEnviarTexto {
      font: inherit;
      font-size: 13px;
      font-weight: 600;
      padding: 6px 10px;
      border-radius: 6px;
      border: none;
      background: #0b5fff;
      color: #ffffff;
      cursor: pointer;
    }
    #botonEnviarTexto:hover {
      background: #094ecf;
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
      #formTexto {
        border-top-color: #3a3a3a;
      }
      #entradaTexto {
        background: #2b2b2b;
        color: #f2f2f2;
        border-color: #4a4a4a;
      }
    }
    @media (max-width: 420px) {
      #panel {
        left: 12px;
        right: 12px;
        max-width: none;
      }
      #boton {
        left: 16px;
        bottom: 16px;
      }
    }
  `;

  function crearUI() {
    const existente = document.getElementById('tramite-hablado-host');
    if (existente && existente.shadowRoot) {
      return leerReferencias(existente.shadowRoot);
    }

    const host = document.createElement('div');
    host.id = 'tramite-hablado-host';
    // Se inserta como PRIMER hijo de <body> (no al final) a propósito: para
    // alguien que navega con Tab o con un lector de pantalla propio (NVDA,
    // JAWS, ChromeVox), el orden del DOM es el orden en que se puede llegar
    // a las cosas. Si el botón quedara al final, habría que tabular por
    // TODA la página real (que puede tener decenas de campos y enlaces)
    // antes de siquiera saber que Trámite Hablado existe. Al ir primero, es
    // literalmente lo primero que se puede alcanzar con un solo Tab al
    // entrar a cualquier página. `position: fixed` no depende del lugar en
    // el DOM, así que esto no cambia dónde se ve el botón en pantalla.
    if (document.body) {
      document.body.insertBefore(host, document.body.firstChild);
    } else {
      document.documentElement.appendChild(host);
    }

    const shadow = host.attachShadow({ mode: 'open' });

    const estilo = document.createElement('style');
    estilo.textContent = CSS_UI;
    shadow.appendChild(estilo);

    const panel = document.createElement('div');
    panel.id = 'panel';
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', 'Trámite Hablado, asistente de voz para trámites');

    // Región separada, aria-live="assertive": a diferencia de "estado"
    // (que es "polite" y va cambiando con cada paso de la conversación),
    // esta es SOLO para el anuncio inicial de que la extensión existe en
    // esta página - "assertive" hace que la mayoría de lectores de
    // pantalla lo interrumpan y lo lean de inmediato, sin que la persona
    // tenga que ir a buscarlo.
    const anuncio = document.createElement('div');
    anuncio.id = 'anuncio';
    anuncio.setAttribute('aria-live', 'assertive');
    anuncio.setAttribute('role', 'alert');

    const estado = document.createElement('div');
    estado.id = 'estado';
    estado.setAttribute('aria-live', 'polite');
    estado.textContent = 'Trámite Hablado listo. Toque el micrófono o use Alt+Shift+C.';

    const transcripcion = document.createElement('div');
    transcripcion.id = 'transcripcion';

    // Alternativa a hablar: por si el micrófono falla, no está disponible,
    // o la persona simplemente prefiere escribir. Usa exactamente el mismo
    // camino que una transcripción de voz una vez que hay texto.
    const formTexto = document.createElement('form');
    formTexto.id = 'formTexto';

    const entradaTexto = document.createElement('input');
    entradaTexto.id = 'entradaTexto';
    entradaTexto.type = 'text';
    entradaTexto.placeholder = 'O escriba aquí en vez de hablar…';
    entradaTexto.setAttribute('aria-label', 'Escribir en vez de hablar');
    entradaTexto.autocomplete = 'off';

    const botonEnviarTexto = document.createElement('button');
    botonEnviarTexto.id = 'botonEnviarTexto';
    botonEnviarTexto.type = 'submit';
    botonEnviarTexto.textContent = 'Enviar';

    formTexto.appendChild(entradaTexto);
    formTexto.appendChild(botonEnviarTexto);

    panel.appendChild(anuncio);
    panel.appendChild(estado);
    panel.appendChild(transcripcion);
    panel.appendChild(formTexto);

    const boton = document.createElement('button');
    boton.id = 'boton';
    boton.type = 'button';
    boton.setAttribute('aria-label', 'Activar Trámite Hablado, asistente de voz para trámites');
    boton.innerHTML = '<span aria-hidden="true">🎙️</span>';

    // Subtítulos de lo que el bot está diciendo en este momento. No lleva
    // aria-live: es un apoyo VISUAL para quien puede ver pero no escucha
    // bien o tiene el audio apagado; el texto hablado ya se anuncia por
    // voz, y "estado"/"anuncio" ya cubren lo que necesita un lector de
    // pantalla. Empieza oculto; lib/voice.js lo muestra/oculta solo.
    const subtitulos = document.createElement('div');
    subtitulos.id = 'subtitulos';
    subtitulos.hidden = true;

    // El botón va ANTES que el panel en el propio shadow root también, para
    // que sea lo primero que un Tab encuentre dentro de nuestra propia UI.
    shadow.appendChild(boton);
    shadow.appendChild(panel);
    shadow.appendChild(subtitulos);

    return { boton, panel, estado, transcripcion, formTexto, entradaTexto, anuncio, subtitulos };
  }

  function leerReferencias(shadow) {
    return {
      boton: shadow.getElementById('boton'),
      panel: shadow.getElementById('panel'),
      estado: shadow.getElementById('estado'),
      transcripcion: shadow.getElementById('transcripcion'),
      formTexto: shadow.getElementById('formTexto'),
      entradaTexto: shadow.getElementById('entradaTexto'),
      anuncio: shadow.getElementById('anuncio'),
      subtitulos: shadow.getElementById('subtitulos'),
    };
  }

  global.TramiteHablado = global.TramiteHablado || {};
  global.TramiteHablado.shadowUI = { crearUI };
})(typeof window !== 'undefined' ? window : globalThis);
