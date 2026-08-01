/**
 * content.js
 * Orchestrator for Trámite Hablado: injects the floating UI, runs the
 * voice conversation state machine, talks to the Gemma backend, and
 * fills the page's form fields.
 *
 * Interaction model: press-to-talk. Tap the mic to start recording, tap it
 * again when done speaking to stop and send the audio for transcription.
 * (No auto-detect-silence: explicit start/stop is more reliable in noisy
 * environments and easier to predict for elderly/low-vision users than a
 * "guess when you stopped talking" timeout.)
 *
 * State machine:
 *   idle -> escuchando (recording) -> procesando (transcribing + Gemma)
 *        -> preguntando (missing required field, tap to answer)
 *        -> confirmando (sensitive fields, pre-submit, tap to answer)
 *        -> listo
 *        -> idle (on error, after friendly fallback)
 */
(function () {
  const { domScanner, voice, storage, shadowUI } = window.TramiteHablado || {};
  if (!domScanner || !voice || !storage || !shadowUI) {
    console.error('[TramiteHablado] Módulos base no cargados; content.js no puede iniciar.');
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
    'Hubo un problema con el sistema. Por favor, intentemos de nuevo.';
  const MENSAJE_ERROR_TRANSCRIPCION =
    'No pude transcribir el audio en este momento. Verifique que el backend esté corriendo e intente de nuevo.';
  const MENSAJE_TIEMPO_AGOTADO =
    'El sistema está tardando más de lo normal en responder. Puede seguir esperando, o tocar el micrófono para intentar de nuevo.';

  // Gemma corriendo en local (Ollama) puede tardar 15-30 segundos en un
  // turno normal; el límite es generoso a propósito para no cortar una
  // respuesta que solo va lenta, no colgada.
  const TIEMPO_LIMITE_MS = 60000;
  // Después de este tiempo sin respuesta, se avisa que sigue viva la
  // espera (en vez de dejar "Procesando…" fijo, que se siente como que
  // la extensión truena cuando en realidad solo está pensando).
  const TIEMPO_AVISO_TARDANZA_MS = 6000;

  async function fetchConTiempoLimite(url, opciones, msTimeout = TIEMPO_LIMITE_MS) {
    const controlador = new AbortController();
    const temporizador = setTimeout(() => controlador.abort(), msTimeout);
    try {
      return await fetch(url, { ...opciones, signal: controlador.signal });
    } finally {
      clearTimeout(temporizador);
    }
  }

  let estado = 'idle';
  let modoConversacion = 'formulario';
  let ultimosCamposSensiblesTocados = [];
  let ultimoResumenLectura = null;
  let botonEnvioResaltado = null;

  let elementoBoton = null;
  let elementoPanel = null;
  let elementoEstadoTexto = null;
  let elementoTranscripcion = null;
  let elementoFormTexto = null;
  let elementoEntradaTexto = null;
  let elementoAnuncio = null;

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
    elementoFormTexto = referencias.formTexto;
    elementoEntradaTexto = referencias.entradaTexto;
    elementoAnuncio = referencias.anuncio;

    // A partir de aquí, cualquier voice.hablar(...) en todo content.js
    // muestra subtítulos automáticamente mientras habla y los oculta al
    // terminar - no hace falta tocar cada llamada por separado.
    voice.configurarSubtitulos(referencias.subtitulos);

    elementoBoton.addEventListener('click', alternarEscucha);

    // Alternativa a hablar: si el micrófono falla, no hay uno disponible, o
    // la persona simplemente prefiere escribir, esto entra por el mismo
    // camino que una transcripción de voz (procesarTurno) una vez que hay
    // texto - no depende de que el micrófono funcione para nada.
    elementoFormTexto.addEventListener('submit', (evento) => {
      evento.preventDefault();
      const texto = (elementoEntradaTexto.value || '').trim();
      if (!texto) return;

      voice.cancelarGrabacion();
      voice.detenerHabla();
      elementoEntradaTexto.value = '';
      mostrarTranscripcion(texto);
      procesarTurno(texto);
    });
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
      onend: () => comenzarGrabacion(),
    });
  }

  // --- Conversación (modelo de "presione para hablar") --------------------

  function alternarEscucha() {
    if (estado === 'idle') {
      modoConversacion = 'formulario';
      leerOrientacionInicial();
    } else if (estado === 'escuchando') {
      detenerYProcesarGrabacion();
    } else {
      voice.cancelarGrabacion();
      finalizarConversacion('Listo, en pausa. Toque el micrófono cuando desee continuar.');
    }
  }

  function finalizarConversacion(mensaje) {
    voice.cancelarGrabacion();
    voice.detenerHabla();
    actualizarEstadoVisual('idle', mensaje || 'Trámite Hablado en espera.');
    mostrarTranscripcion('');
  }

  async function comenzarGrabacion() {
    actualizarEstadoVisual(
      'escuchando',
      'Escuchando… toque el micrófono otra vez cuando termine de hablar.'
    );

    const iniciada = await voice.iniciarGrabacion({
      onError: (info) => {
        if (info.error === 'not-allowed' || info.error === 'audio-capture') {
          const mensajeMic = 'No tengo acceso a su micrófono. Revise los permisos del navegador para este sitio.';
          finalizarConversacion(mensajeMic);
          voice.hablar(mensajeMic);
          return;
        }
        console.error('[TramiteHablado] Error al iniciar grabación', info);
        actualizarEstadoVisual('idle', MENSAJE_ERROR_RED);
        voice.hablar(MENSAJE_ERROR_RED, { onend: () => actualizarEstadoVisual('idle', 'Toque el micrófono para reintentar.') });
      },
    });

    if (!iniciada) {
      actualizarEstadoVisual('idle');
    }
  }

  async function detenerYProcesarGrabacion() {
    actualizarEstadoVisual('procesando', 'Transcribiendo…');

    const audioBlob = await voice.detenerGrabacion();
    if (!audioBlob) {
      finalizarConversacion('No escuché nada. Toque el micrófono para intentar de nuevo.');
      return;
    }

    const avisoTardanza = setTimeout(() => {
      actualizarEstadoVisual('procesando', 'Sigo transcribiendo, un momento más…');
    }, TIEMPO_AVISO_TARDANZA_MS);

    try {
      const config = await storage.obtenerConfig();
      const formData = new FormData();
      const extension = voice.extensionParaMime(audioBlob.type);
      formData.append('audio', audioBlob, `grabacion.${extension}`);

      const respuestaTranscripcion = await fetchConTiempoLimite(`${config.apiUrl}/transcribir`, {
        method: 'POST',
        body: formData,
      });

      if (!respuestaTranscripcion.ok) {
        throw new Error(`Respuesta HTTP ${respuestaTranscripcion.status}`);
      }

      const { texto } = await respuestaTranscripcion.json();
      const transcripcion = (texto || '').trim();

      if (!transcripcion) {
        finalizarConversacion('No logré entender lo que dijo. Toque el micrófono para intentar de nuevo.');
        return;
      }

      mostrarTranscripcion(transcripcion);
      await procesarTurno(transcripcion);
    } catch (error) {
      console.error('[TramiteHablado] Error al transcribir audio', error);
      const mensaje = error && error.name === 'AbortError' ? MENSAJE_TIEMPO_AGOTADO : MENSAJE_ERROR_TRANSCRIPCION;
      actualizarEstadoVisual('idle', mensaje);
      voice.hablar(mensaje, {
        onend: () => actualizarEstadoVisual('idle', 'Toque el micrófono para reintentar.'),
      });
    } finally {
      clearTimeout(avisoTardanza);
    }
  }

  async function procesarTurno(textoUsuario) {
    actualizarEstadoVisual('procesando', 'Procesando…');

    // Gemma local puede tardar 15-30+ segundos en un turno normal; sin
    // esto, la persona ve "Procesando…" fijo por mucho tiempo y piensa que
    // la extensión se congeló, cuando en realidad sigue trabajando.
    const avisoTardanza = setTimeout(() => {
      actualizarEstadoVisual('procesando', 'Gemma sigue pensando, esto puede tardar unos segundos más…');
    }, TIEMPO_AVISO_TARDANZA_MS);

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
        // storage.obtenerPerfil() devuelve null cuando aun no hay perfil
        // guardado (el caso normal la primera vez) - el backend espera un
        // objeto, nunca null.
        perfil_usuario: perfil || {},
        nivel_explicacion: config.nivelExplicacion,
        modo: modoConversacion,
      };

      const respuesta = await fetchConTiempoLimite(`${config.apiUrl}/procesar_tramite`, {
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
      console.error('[TramiteHablado] Error al contactar backend', error);
      const mensaje = error && error.name === 'AbortError' ? MENSAJE_TIEMPO_AGOTADO : MENSAJE_ERROR_RED;
      actualizarEstadoVisual('idle', mensaje);
      voice.hablar(mensaje, {
        onend: () => actualizarEstadoVisual('idle', 'Toque el micrófono para reintentar.'),
      });
    } finally {
      clearTimeout(avisoTardanza);
    }
  }

  // Escribe el value usando el SETTER NATIVO del prototipo (input/textarea/
  // select), no la propiedad `.value` tal cual. Sitios armados con React (y
  // a veces otros frameworks) reemplazan el setter de `.value` en la
  // instancia para interceptar cambios y sincronizarlos con su estado
  // interno; si solo se hace `elemento.value = x`, React nunca se entera
  // y el campo se ve lleno un instante y luego "se limpia solo" o se
  // ignora. Llamar al setter original del prototipo evita ese problema
  // sin necesidad de saber de antemano si la página usa un framework o no.
  function establecerValorNativo(elemento, valor) {
    const prototipo =
      elemento.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : elemento.tagName === 'SELECT'
        ? window.HTMLSelectElement.prototype
        : window.HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototipo, 'value');
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(elemento, valor);
    } else {
      elemento.value = valor;
    }
  }

  function llenarCampos(camposALlenar) {
    if (!camposALlenar) return;
    for (const [id, valor] of Object.entries(camposALlenar)) {
      const elemento = domScanner.buscarElementoPorId(id);
      if (!elemento) {
        console.warn(`[TramiteHablado] No se encontró el campo "${id}" para llenar.`);
        continue;
      }

      // Foco en ESTE campo antes de escribirle: cada campo se llena de
      // forma explícita y secuencial (nunca "lo que sea que tenga el foco
      // en ese momento"), lo que evita que un valor se mezcle con el
      // campo que haya quedado enfocado por una interacción previa, y
      // además refleja mejor en pantalla/lectores de pantalla cuál es el
      // campo relevante en cada paso.
      elemento.focus();

      // Las casillas (términos y condiciones, autorizaciones) no tienen
      // .value útil: se marcan o desmarcan con .checked.
      if (elemento.type === 'checkbox') {
        elemento.checked = esValorAfirmativo(valor);
      } else {
        establecerValorNativo(elemento, valor);
      }
      elemento.dispatchEvent(new Event('input', { bubbles: true }));
      elemento.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  const PATRON_PELIGROSO_CLIC = /(enviar|pagar|confirmar|continuar|submit|pay|siguiente|aceptar)/i;

  // Ejecuta una "accion_sugerida" de tipo ayuda (ej. abrir la opción de la
  // página para cuando la persona no conoce un dato). A diferencia del
  // botón de enviar/pagar, SÍ hacemos clic aquí — es una acción reversible
  // (cambiar de pestaña/vista dentro de la misma página), no un envío. Aun
  // así se vuelve a verificar que el texto del elemento no parezca una
  // acción de envío/pago, por si el DOM cambió desde que se escaneó.
  function activarAyuda(ayudaId) {
    const elemento = domScanner.buscarElementoAyudaPorId(ayudaId);
    if (!elemento) return false;

    const texto = `${elemento.textContent || ''} ${elemento.value || ''} ${elemento.getAttribute('aria-label') || ''}`;
    if (PATRON_PELIGROSO_CLIC.test(texto)) {
      console.warn('[TramiteHablado] Se bloqueó un clic de ayuda por parecer una acción de envío/pago.', elemento);
      return false;
    }

    elemento.click();
    return true;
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
        botonEnvioResaltado.classList.remove('tramite-hablado-boton-resaltado');
      }
      boton.classList.add('tramite-hablado-boton-resaltado');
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
      onend: () => finalizarConversacion('Trámite Hablado en espera.'),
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
      accion_sugerida: accionSugerida,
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
      voice.hablar(mensajeCancelado, { onend: () => comenzarGrabacion() });
      return;
    }

    llenarCampos(camposALlenar);

    const hablarYContinuar = (textoAHablar, siguienteAccion) => {
      voice.hablar(textoAHablar, { onend: siguienteAccion });
    };

    // "No sé este dato": Gemma propuso abrir una vía alterna de la propia
    // página (ej. "¿No conoces tu CURP?"). Es una acción reversible, así
    // que se ejecuta directamente, se avisa por voz, y se vuelve a orientar
    // a la persona con los campos que haya ahora (pudieron cambiar).
    if (accionSugerida && accionSugerida.tipo === 'abrir_ayuda' && accionSugerida.ayuda_id) {
      modoConversacion = 'formulario';
      const activada = activarAyuda(accionSugerida.ayuda_id);

      if (!activada) {
        actualizarEstadoVisual('preguntando', respuestaVoz || 'Listo.');
        hablarYContinuar(
          `${respuestaVoz || ''} Quería abrirle otra opción, pero no la encontré en la página.`.trim(),
          () => comenzarGrabacion()
        );
        return;
      }

      actualizarEstadoVisual('procesando', 'Abriendo otra opción…');
      hablarYContinuar(respuestaVoz || 'Le abrí otra opción.', () => {
        const camposNuevos = domScanner.escanearCampos();
        const descripcionNueva = domScanner.construirDescripcionNarrador(camposNuevos);
        actualizarEstadoVisual('procesando', 'Leyendo la nueva opción…');
        voice.hablar(descripcionNueva, { onend: () => comenzarGrabacion() });
      });
      return;
    }

    if (requiereConfirmacion) {
      modoConversacion = 'confirmacion';
      const listaSensibles = ultimosCamposSensiblesTocados.length
        ? ` Los campos sensibles que se van a enviar son: ${ultimosCamposSensiblesTocados.join(', ')}.`
        : '';
      const textoConfirmacion = `${resumenLectura || respuestaVoz || ''}${listaSensibles} Si está de acuerdo, diga "sí, confirmo". Si no, dígame qué corregir.`.trim();
      actualizarEstadoVisual('confirmando', 'Esperando su confirmación de voz…');
      hablarYContinuar(textoConfirmacion, () => comenzarGrabacion());
      return;
    }

    if (preguntaPendiente) {
      modoConversacion = 'formulario';
      actualizarEstadoVisual('preguntando', preguntaPendiente);
      hablarYContinuar(`${respuestaVoz || ''} ${preguntaPendiente}`.trim(), () => comenzarGrabacion());
      return;
    }

    if (listoParaEnviar) {
      modoConversacion = 'formulario';
      actualizarEstadoVisual('listo', respuestaVoz || 'Todo listo.');
      hablarYContinuar(respuestaVoz || 'Ya está todo listo.', () => finalizarConversacion('Trámite Hablado en espera.'));
      return;
    }

    modoConversacion = 'formulario';
    actualizarEstadoVisual('listo', respuestaVoz || 'Listo.');
    hablarYContinuar(respuestaVoz || 'Listo.', () => comenzarGrabacion());
  }

  // --- Anuncio automático al cargar la página ------------------------------
  //
  // Sin esto, una persona ciega o analfabeta que entra a una página no
  // tiene NINGUNA forma de enterarse de que Trámite Hablado existe: no puede
  // ver el botón, y nada le dice que está ahí ni cómo usarlo. Este anuncio
  // es proactivo (no espera que la persona haga nada primero) y usa DOS
  // canales a la vez, porque no sabemos cuál tiene disponible cada quien:
  //   1. `aria-live="assertive"` para quien use su PROPIO lector de
  //      pantalla (NVDA, JAWS, ChromeVox) - no depende de nuestro TTS.
  //   2. Voz hablada (nuestro propio TTS) para quien no tenga lector de
  //      pantalla pero tampoco pueda leer.
  async function anunciarDisponibilidad() {
    const mensaje =
      'Trámite Hablado disponible. Toque el micrófono, escriba, o presione ' +
      'Alt, Mayúscula, C.';

    // Pequeña espera antes de llenar la región assertive: varios lectores
    // de pantalla solo anuncian un aria-live cuando su contenido CAMBIA
    // después de insertado, no si ya tenía texto desde el primer instante.
    if (elementoAnuncio) {
      setTimeout(() => {
        elementoAnuncio.textContent = mensaje;
      }, 400);
    }

    const config = await storage.obtenerConfig();
    if (config.anuncioAutomatico) {
      voice.hablar(mensaje);
    }
  }

  // --- Mensajería con background.js (atajo de teclado) --------------------

  chrome.runtime.onMessage.addListener((mensaje) => {
    if (mensaje && mensaje.tipo === 'tramite-hablado-alternar-microfono') {
      alternarEscucha();
    }
  });

  function inicializar() {
    inyectarUI();
    anunciarDisponibilidad();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', inicializar);
  } else {
    inicializar();
  }
})();
