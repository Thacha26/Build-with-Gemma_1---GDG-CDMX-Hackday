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
  const { domScanner, voice, storage, shadowUI } = window.CompaDigital || {};
  if (!domScanner || !voice || !storage || !shadowUI) {
    console.error('[CompaDigital] Módulos base no cargados; content.js no puede iniciar.');
    return;
  }

  const MAX_REINTENTOS_ESCUCHA = 2;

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
    'Hubo un problema con el sistema. Por favor, intentemos de nuevo.';
  const MENSAJE_ERROR_RECONOCIMIENTO =
    'Hay un problema de conexión con el servicio de reconocimiento de voz de su navegador. Verifique su conexión a internet e intente de nuevo.';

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

  const FRASES_AFIRMATIVAS_CHECKBOX = [
    'true', 'si', 'sí', '1', 'on', 'checked', 'acepto', 'autorizo', 'de acuerdo',
  ];

  function esValorAfirmativo(valor) {
    const normalizado = normalizar(String(valor));
    return FRASES_AFIRMATIVAS_CHECKBOX.includes(normalizado);
  }

  // --- UI (Shadow DOM, aislada del CSS de la página real) ----------------

  function inyectarUI() {
    if (elementoBoton) return;

    const referencias = shadowUI.crearUI();
    elementoBoton = referencias.boton;
    elementoPanel = referencias.panel;
    elementoEstadoTexto = referencias.estado;
    elementoTranscripcion = referencias.transcripcion;

    elementoBoton.addEventListener('click', alternarEscucha);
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
      finalizarConversacion('Listo, en pausa. Toque el micrófono cuando desee continuar.');
    }
  }

  function finalizarConversacion(mensaje) {
    voice.detenerEscucha();
    voice.detenerHabla();
    actualizarEstadoVisual('idle', mensaje || 'Compa Digital en espera.');
    mostrarTranscripcion('');
  }

  function iniciarTurnoEscucha(reintentosRestantes = MAX_REINTENTOS_ESCUCHA) {
    if (!voice.reconocimientoDisponible()) {
      actualizarEstadoVisual(
        'idle',
        'Su navegador no admite el reconocimiento de voz. Pruebe con una versión actualizada de Google Chrome.'
      );
      voice.hablar('Su navegador no admite el reconocimiento de voz. Intente con una versión actualizada de Chrome.');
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
        // Ambiente ruidoso o silencio prolongado: el navegador dispara
        // 'no-speech' seguido. En vez de tirar toda la conversación al
        // primer error, reintentamos en silencio unas veces antes de
        // rendirnos - así una persona mayor o en un lugar ruidoso no
        // pierde el hilo por una pausa o un ruido de fondo.
        if (info.error === 'no-speech') {
          if (reintentosRestantes > 0) {
            iniciarTurnoEscucha(reintentosRestantes - 1);
            return;
          }
          finalizarConversacion('No logré escucharlo bien, parece que hay ruido. Toque el micrófono para intentar de nuevo.');
          return;
        }

        // 'aborted' ocurre cuando NOSOTROS llamamos a detenerEscucha()
        // (por ejemplo al cancelar la conversación) - no es un error real,
        // no hace falta mostrar nada ni reintentar.
        if (info.error === 'aborted') {
          return;
        }

        if (info.error === 'audio-capture' || info.error === 'not-allowed') {
          const mensajeMic = 'No tengo acceso a su micrófono. Revise los permisos del navegador para este sitio.';
          finalizarConversacion(mensajeMic);
          voice.hablar(mensajeMic);
          return;
        }

        // 'network' / 'service-not-allowed': el servicio de reconocimiento
        // de voz del navegador (no nuestro backend) no pudo conectarse.
        // Un primer intento se reintenta en silencio por si fue algo
        // pasajero; si vuelve a fallar, se avisa con un mensaje específico
        // en vez de confundirlo con una falla de nuestro sistema.
        if (info.error === 'network' || info.error === 'service-not-allowed') {
          if (reintentosRestantes > 0) {
            iniciarTurnoEscucha(0);
            return;
          }
          finalizarConversacion(MENSAJE_ERROR_RECONOCIMIENTO);
          voice.hablar(MENSAJE_ERROR_RECONOCIMIENTO);
          return;
        }

        console.error('[CompaDigital] Error de voz', info);
        actualizarEstadoVisual('idle', MENSAJE_ERROR_RED);
        voice.hablar(MENSAJE_ERROR_RED, { onend: () => actualizarEstadoVisual('idle', 'Toque el micrófono para reintentar.') });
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
        onend: () => actualizarEstadoVisual('idle', 'Toque el micrófono para reintentar.'),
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
      // Las casillas (términos y condiciones, autorizaciones) no tienen
      // .value útil: se marcan o desmarcan con .checked.
      if (elemento.type === 'checkbox') {
        elemento.checked = esValorAfirmativo(valor);
      } else {
        elemento.value = valor;
      }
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
      ? 'Ya resalté el botón para enviar. Usted debe darle clic; por seguridad, yo no lo haré en su lugar.'
      : 'Usted confirmó, pero no encontré el botón para enviar en la página. Búsquelo y dele clic usted mismo cuando esté listo.';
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
      const mensajeCancelado = 'Usted no confirmó, así que no voy a tocar el botón de enviar. Podemos seguir corrigiendo lo que necesite.';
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
      const textoConfirmacion = `${resumenLectura || respuestaVoz || ''}${listaSensibles} Si está de acuerdo, diga "sí, confirmo". Si no, dígame qué corregir.`.trim();
      actualizarEstadoVisual('confirmando', 'Esperando su confirmación de voz…');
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
