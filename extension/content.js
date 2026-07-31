/**
 * content.js
 * Orchestrator for Compa Digital: injects the floating UI, runs the
 * voice conversation state machine, talks to the Gemma backend, and
 * fills the page's form fields.
 *
 * State machine:
 *   idle -> escuchando -> procesando -> preguntando (missing required field)
 *                                     -> confirmando (sensitive fields, pre-submit)
 *                                     -> listo
 *                                     -> idle (on error, after friendly fallback)
 */
(function () {
  const { domScanner, voice, storage } = window.CompaDigital || {};
  if (!domScanner || !voice || !storage) {
    console.error('[CompaDigital] Módulos base no cargados; content.js no puede iniciar.');
    return;
  }

  // Rango Unicode de marcas diacríticas combinantes (U+0300-U+036F), construido
  // por código de carácter para evitar cualquier ambigüedad de codificación.
  const RANGO_DIACRITICOS = new RegExp(
    `[${String.fromCharCode(0x0300)}-${String.fromCharCode(0x036f)}]`,
    'g'
  );

  const FRASES_CONFIRMACION = [
    'si', 'si confirmo', 'confirmo', 'correcto', 'autorizo',
    'si autorizo', 'si, confirmo', 'si, autorizo', 'esta bien', 'de acuerdo',
    'adelante', 'si por favor',
  ];

  const MENSAJE_ERROR_RED =
    'Uy, se cayó el sistema, compa. Intentemos de nuevo.';

  let estado = 'idle';
  let modoConversacion = 'formulario';
  let ultimosCamposSensiblesTocados = [];
  let ultimoResumenLectura = null;
  let botonEnvioResaltado = null;

  let elementoBoton = null;
  let elementoPanel = null;
  let elementoEstadoTexto = null;
  let elementoTranscripcion = null;

  function normalizar(texto) {
    return String(texto || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(RANGO_DIACRITICOS, '')
      .trim()
      .replace(/[.,!¡¿?]/g, '');
  }

  function esConfirmacionAfirmativa(texto) {
    const normalizado = normalizar(texto);
    if (!normalizado) return false;
    return FRASES_CONFIRMACION.some(
      (frase) => normalizado === frase || normalizado.startsWith(`${frase} `)
    );
  }

  // --- UI ---------------------------------------------------------------

  function inyectarUI() {
    if (document.getElementById('compa-digital-boton')) return;

    elementoBoton = document.createElement('button');
    elementoBoton.id = 'compa-digital-boton';
    elementoBoton.type = 'button';
    elementoBoton.setAttribute('aria-label', 'Activar Compa Digital, asistente de voz para trámites');
    elementoBoton.innerHTML = '<span aria-hidden="true">🎙️</span>';
    elementoBoton.addEventListener('click', alternarEscucha);

    elementoPanel = document.createElement('div');
    elementoPanel.id = 'compa-digital-panel';
    elementoPanel.setAttribute('role', 'status');

    elementoEstadoTexto = document.createElement('div');
    elementoEstadoTexto.id = 'compa-digital-estado';
    elementoEstadoTexto.setAttribute('aria-live', 'polite');
    elementoEstadoTexto.textContent = 'Compa Digital listo. Toca el micrófono o usa Alt+Shift+C.';

    elementoTranscripcion = document.createElement('div');
    elementoTranscripcion.id = 'compa-digital-transcripcion';

    elementoPanel.appendChild(elementoEstadoTexto);
    elementoPanel.appendChild(elementoTranscripcion);

    document.body.appendChild(elementoPanel);
    document.body.appendChild(elementoBoton);
  }

  function actualizarEstadoVisual(nuevoEstado, mensaje) {
    estado = nuevoEstado;
    if (elementoBoton) {
      elementoBoton.setAttribute('data-estado', nuevoEstado);
    }
    if (elementoEstadoTexto && mensaje) {
      elementoEstadoTexto.textContent = mensaje;
    }
  }

  function mostrarTranscripcion(texto) {
    if (elementoTranscripcion) {
      elementoTranscripcion.textContent = texto ? `"${texto}"` : '';
    }
  }

  // --- Narrador (zero-UI, no backend) ------------------------------------

  function leerOrientacionInicial() {
    const campos = domScanner.escanearCampos();
    const descripcion = domScanner.construirDescripcionNarrador(campos);
    actualizarEstadoVisual('procesando', 'Leyendo la página…');
    voice.hablar(descripcion, {
      onend: () => iniciarTurnoEscucha(),
    });
  }

  // --- Conversación --------------------------------------------------------

  function alternarEscucha() {
    if (estado === 'idle') {
      modoConversacion = 'formulario';
      leerOrientacionInicial();
    } else {
      finalizarConversacion('Listo, en pausa. Toca el micrófono cuando quieras seguir.');
    }
  }

  function finalizarConversacion(mensaje) {
    voice.detenerEscucha();
    voice.detenerHabla();
    actualizarEstadoVisual('idle', mensaje || 'Compa Digital en espera.');
    mostrarTranscripcion('');
  }

  function iniciarTurnoEscucha() {
    if (!voice.reconocimientoDisponible()) {
      actualizarEstadoVisual(
        'idle',
        'Tu navegador no soporta reconocimiento de voz. Prueba con Google Chrome actualizado.'
      );
      voice.hablar('Tu navegador no soporta el reconocimiento de voz, compa. Intenta con Chrome actualizado.');
      return;
    }

    actualizarEstadoVisual('escuchando', 'Escuchando…');

    voice.iniciarEscucha({
      onResult: ({ transcripcion, esFinal }) => {
        mostrarTranscripcion(transcripcion);
        if (esFinal && transcripcion) {
          voice.detenerEscucha();
          procesarTurno(transcripcion);
        }
      },
      onError: (info) => {
        if (info.error === 'no-speech' || info.error === 'aborted') {
          finalizarConversacion('No escuché nada. Toca el micrófono para intentar de nuevo.');
          return;
        }
        console.error('[CompaDigital] Error de voz', info);
        actualizarEstadoVisual('idle', MENSAJE_ERROR_RED);
        voice.hablar(MENSAJE_ERROR_RED, { onend: () => actualizarEstadoVisual('idle', 'Toca el micrófono para reintentar.') });
      },
      onEnd: () => {
        // Si el reconocimiento terminó sin resultado final (silencio/timeout),
        // no se avanza el estado: se trata como "no confirmado" en modo confirmación.
      },
    });
  }

  async function procesarTurno(textoUsuario) {
    actualizarEstadoVisual('procesando', 'Procesando…');

    try {
      const config = await storage.obtenerConfig();
      const perfil = await storage.obtenerPerfil();
      const campos = domScanner.escanearCampos();

      const cuerpoPeticion = {
        texto_usuario: textoUsuario,
        pagina: {
          titulo: document.title,
          url: location.href,
          campos,
        },
        perfil_usuario: perfil,
        nivel_explicacion: config.nivelExplicacion,
        modo: modoConversacion,
      };

      const respuesta = await fetch(`${config.apiUrl}/procesar_tramite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cuerpoPeticion),
      });

      if (!respuesta.ok) {
        throw new Error(`Respuesta HTTP ${respuesta.status}`);
      }

      const datos = await respuesta.json();
      manejarRespuestaBackend(datos, textoUsuario);
    } catch (error) {
      console.error('[CompaDigital] Error al contactar backend', error);
      actualizarEstadoVisual('idle', MENSAJE_ERROR_RED);
      voice.hablar(MENSAJE_ERROR_RED, {
        onend: () => actualizarEstadoVisual('idle', 'Toca el micrófono para reintentar.'),
      });
    }
  }

  function llenarCampos(camposALlenar) {
    if (!camposALlenar) return;
    for (const [id, valor] of Object.entries(camposALlenar)) {
      const elemento = domScanner.buscarElementoPorId(id);
      if (!elemento) {
        console.warn(`[CompaDigital] No se encontró el campo "${id}" para llenar.`);
        continue;
      }
      elemento.value = valor;
      elemento.dispatchEvent(new Event('input', { bubbles: true }));
      elemento.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function resaltarBotonEnvio() {
    const candidatos = Array.from(
      document.querySelectorAll('button, input[type="submit"], input[type="button"], a[role="button"]')
    );
    const patrones = /(enviar|pagar|confirmar|continuar|submit|pay|siguiente|aceptar)/i;
    const boton = candidatos.find((el) => {
      const texto = `${el.textContent || ''} ${el.value || ''} ${el.getAttribute('aria-label') || ''}`;
      return patrones.test(texto);
    });

    if (boton) {
      if (botonEnvioResaltado && botonEnvioResaltado !== boton) {
        botonEnvioResaltado.classList.remove('compa-digital-boton-resaltado');
      }
      boton.classList.add('compa-digital-boton-resaltado');
      boton.scrollIntoView({ behavior: 'smooth', block: 'center' });
      botonEnvioResaltado = boton;
    }
    return boton || null;
  }

  // SAFETY GATE: this function is the only place allowed to react to a
  // confirmed submission, and it NEVER calls .click() or .submit() on
  // anything — it only highlights the button and asks a human to click it.
  function manejarConfirmacionExplicita() {
    const boton = resaltarBotonEnvio();
    const mensaje = boton
      ? 'Ya resalté el botón para enviar. Tú tienes que darle clic, yo no lo voy a hacer por ti, por seguridad.'
      : 'Confirmaste, pero no encontré el botón de enviar en la página. Búscalo y dale clic tú mismo cuando estés listo.';
    actualizarEstadoVisual('listo', mensaje);
    voice.hablar(mensaje, {
      onend: () => finalizarConversacion('Compa Digital en espera.'),
    });
  }

  function manejarRespuestaBackend(datos, textoUsuario) {
    const {
      campos_a_llenar: camposALlenar,
      respuesta_voz: respuestaVoz,
      requiere_confirmacion: requiereConfirmacion,
      campos_sensibles_tocados: camposSensiblesTocados,
      pregunta_pendiente: preguntaPendiente,
      resumen_lectura: resumenLectura,
      listo_para_enviar: listoParaEnviar,
    } = datos || {};

    ultimosCamposSensiblesTocados = camposSensiblesTocados || [];
    ultimoResumenLectura = resumenLectura || null;

    // Si el usuario estaba en modo confirmación y respondió afirmativamente,
    // procedemos con la puerta de seguridad SIN volver a llamar al backend
    // para decidir el click: la decisión de no hacer click nunca depende
    // del backend, es una regla dura del cliente.
    if (modoConversacion === 'confirmacion') {
      if (esConfirmacionAfirmativa(textoUsuario)) {
        llenarCampos(camposALlenar);
        manejarConfirmacionExplicita();
        return;
      }
      modoConversacion = 'formulario';
      const mensajeCancelado = 'No confirmaste, así que no voy a tocar el botón de enviar. Podemos seguir corrigiendo lo que necesites.';
      actualizarEstadoVisual('preguntando', mensajeCancelado);
      voice.hablar(mensajeCancelado, { onend: () => iniciarTurnoEscucha() });
      return;
    }

    llenarCampos(camposALlenar);

    const hablarYContinuar = (textoAHablar, siguienteAccion) => {
      voice.hablar(textoAHablar, { onend: siguienteAccion });
    };

    if (requiereConfirmacion) {
      modoConversacion = 'confirmacion';
      const listaSensibles = ultimosCamposSensiblesTocados.length
        ? ` Los campos sensibles que se van a enviar son: ${ultimosCamposSensiblesTocados.join(', ')}.`
        : '';
      const textoConfirmacion = `${resumenLectura || respuestaVoz || ''}${listaSensibles} Si estás de acuerdo, di "sí, confirmo". Si no, dime qué corregir.`.trim();
      actualizarEstadoVisual('confirmando', 'Esperando tu confirmación de voz…');
      hablarYContinuar(textoConfirmacion, () => iniciarTurnoEscucha());
      return;
    }

    if (preguntaPendiente) {
      modoConversacion = 'formulario';
      actualizarEstadoVisual('preguntando', preguntaPendiente);
      hablarYContinuar(`${respuestaVoz || ''} ${preguntaPendiente}`.trim(), () => iniciarTurnoEscucha());
      return;
    }

    if (listoParaEnviar) {
      modoConversacion = 'formulario';
      actualizarEstadoVisual('listo', respuestaVoz || 'Todo listo.');
      hablarYContinuar(respuestaVoz || 'Ya está todo listo.', () => finalizarConversacion('Compa Digital en espera.'));
      return;
    }

    modoConversacion = 'formulario';
    actualizarEstadoVisual('listo', respuestaVoz || 'Listo.');
    hablarYContinuar(respuestaVoz || 'Listo.', () => iniciarTurnoEscucha());
  }

  // --- Mensajería con background.js (atajo de teclado) --------------------

  chrome.runtime.onMessage.addListener((mensaje) => {
    if (mensaje && mensaje.tipo === 'compa-digital-alternar-microfono') {
      alternarEscucha();
    }
  });

  function inicializar() {
    inyectarUI();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', inicializar);
  } else {
    inicializar();
  }
})();
