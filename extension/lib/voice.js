/**
 * lib/voice.js
 * Captura de audio (para transcribir con Whisper en nuestro propio backend)
 * y sintesis de voz (TTS nativo del navegador) para Trámite Hablado.
 *
 * Por que no usar el SpeechRecognition nativo del navegador para STT: esa
 * API depende de un servicio de reconocimiento de voz de Google que no es
 * publico ni documentado, sin garantia de disponibilidad ni de precision,
 * y falla con errores de "network" con frecuencia. En vez de eso, grabamos
 * el audio con MediaRecorder y lo mandamos a /transcribir en nuestro
 * backend local, donde Whisper (via faster-whisper) lo transcribe 100% en
 * la maquina del usuario - mas confiable y ademas coherente con el resto
 * del proyecto (Gemma 4 tambien corre local).
 */
(function (global) {
  const IDIOMA_DEFECTO = 'es-MX';

  const CANDIDATOS_MIME = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ];

  function elegirMimeType() {
    if (!global.MediaRecorder || typeof MediaRecorder.isTypeSupported !== 'function') {
      return '';
    }
    return CANDIDATOS_MIME.find((tipo) => MediaRecorder.isTypeSupported(tipo)) || '';
  }

  function extensionParaMime(mimeType) {
    if (!mimeType) return 'webm';
    if (mimeType.includes('ogg')) return 'ogg';
    if (mimeType.includes('mp4')) return 'mp4';
    return 'webm';
  }

  function grabacionDisponible() {
    return Boolean(global.navigator && navigator.mediaDevices && global.MediaRecorder);
  }

  let streamActivo = null;
  let grabadoraActiva = null;
  let fragmentosAudio = [];

  /**
   * Pide permiso de microfono y empieza a grabar. Devuelve true si arrancó,
   * false si no (y en ese caso ya llamó a onError con el motivo).
   */
  async function iniciarGrabacion({ onError } = {}) {
    if (!grabacionDisponible()) {
      if (typeof onError === 'function') {
        onError({ error: 'no-disponible', message: 'MediaRecorder no disponible en este navegador.' });
      }
      return false;
    }

    try {
      // Constraints de calidad de audio: sin esto el navegador manda el
      // audio crudo del microfono (con eco, ruido de fondo y volumen sin
      // normalizar), lo que empeora bastante la transcripcion con Whisper
      // en ambientes ruidosos (un modulo de tramites, la casa de alguien
      // con tele/radio de fondo, etc). No cuesta nada y es un estandar en
      // apps de captura de voz.
      streamActivo = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (error) {
      const tipo = error && error.name === 'NotAllowedError' ? 'not-allowed' : 'audio-capture';
      if (typeof onError === 'function') {
        onError({ error: tipo, message: String(error) });
      }
      return false;
    }

    const mimeType = elegirMimeType();
    fragmentosAudio = [];

    // 128kbps en vez del default del navegador (a veces bastante menor):
    // mas fidelidad para Whisper, especialmente en voces con acento o con
    // ruido de fondo, sin volver el archivo pesado (siguen siendo clips
    // de pocos segundos).
    const opcionesGrabadora = { audioBitsPerSecond: 128000 };
    if (mimeType) opcionesGrabadora.mimeType = mimeType;

    try {
      grabadoraActiva = new MediaRecorder(streamActivo, opcionesGrabadora);
    } catch (error) {
      streamActivo.getTracks().forEach((pista) => pista.stop());
      streamActivo = null;
      if (typeof onError === 'function') {
        onError({ error: 'inicio-fallido', message: String(error) });
      }
      return false;
    }

    grabadoraActiva.ondataavailable = (evento) => {
      if (evento.data && evento.data.size > 0) {
        fragmentosAudio.push(evento.data);
      }
    };

    grabadoraActiva.start();
    return true;
  }

  function grabacionActiva() {
    return Boolean(grabadoraActiva && grabadoraActiva.state === 'recording');
  }

  /**
   * Detiene la grabación en curso y devuelve un Blob con el audio (o null
   * si no había nada grabado). Siempre libera el micrófono al terminar.
   */
  function detenerGrabacion() {
    return new Promise((resolve) => {
      if (!grabadoraActiva) {
        resolve(null);
        return;
      }

      const mimeType = grabadoraActiva.mimeType || 'audio/webm';

      grabadoraActiva.onstop = () => {
        const blob = fragmentosAudio.length
          ? new Blob(fragmentosAudio, { type: mimeType })
          : null;
        fragmentosAudio = [];

        if (streamActivo) {
          streamActivo.getTracks().forEach((pista) => pista.stop());
          streamActivo = null;
        }
        grabadoraActiva = null;

        resolve(blob && blob.size > 0 ? blob : null);
      };

      try {
        grabadoraActiva.stop();
      } catch (error) {
        grabadoraActiva = null;
        resolve(null);
      }
    });
  }

  function cancelarGrabacion() {
    if (streamActivo) {
      streamActivo.getTracks().forEach((pista) => pista.stop());
      streamActivo = null;
    }
    if (grabadoraActiva) {
      grabadoraActiva.ondataavailable = null;
      grabadoraActiva.onstop = null;
      try {
        grabadoraActiva.stop();
      } catch (error) {
        // ignorar
      }
      grabadoraActiva = null;
    }
    fragmentosAudio = [];
  }

  // --- Sintesis de voz (TTS nativo del navegador, sí es local) -----------

  function sintesisDisponible() {
    return Boolean(global.speechSynthesis);
  }

  // Chrome suele traer varias voces para "es-*" y no todas suenan igual de
  // bien: dejar que el navegador elija sola (sin fijar `voice`, solo
  // `lang`) a veces cae en una voz robotica tipo eSpeak en vez de una
  // neuronal clara. Buscamos explicitamente la mejor disponible:
  // 1) es-MX exacta, 2) cualquier es-* que no sea local-only ("Google ..."
  // suele ser una voz de red mas natural), 3) cualquier es-* que haya.
  let _vozPreferidaCache = null;
  let _vozPreferidaResuelta = false;

  function elegirVozPreferida() {
    if (_vozPreferidaResuelta) return _vozPreferidaCache;
    if (!sintesisDisponible() || typeof global.speechSynthesis.getVoices !== 'function') {
      return null;
    }

    const voces = global.speechSynthesis.getVoices();
    if (!voces.length) {
      // Muchos navegadores cargan la lista de voces de forma asincrona la
      // primera vez; no marcamos como "resuelta" todavia para reintentar
      // en la siguiente llamada a hablar().
      return null;
    }

    const esVoces = voces.filter((v) => v.lang && v.lang.toLowerCase().startsWith('es'));
    const exactaMx = esVoces.find((v) => v.lang.toLowerCase() === 'es-mx');
    const googleEs = esVoces.find((v) => /google/i.test(v.name || ''));
    const elegida = exactaMx || googleEs || esVoces[0] || null;

    _vozPreferidaCache = elegida;
    _vozPreferidaResuelta = true;
    return elegida;
  }

  if (sintesisDisponible() && 'onvoiceschanged' in global.speechSynthesis) {
    global.speechSynthesis.onvoiceschanged = () => {
      _vozPreferidaResuelta = false;
    };
  }

  // Diagnostico: si en una maquina la voz sigue sonando mal despues de
  // todo esto, lo mas probable es que Windows no tenga ningun paquete de
  // voz en espanol instalado (Configuracion > Hora e idioma > Voz) y el
  // sistema esta usando una voz de otro idioma o una robotica de
  // respaldo. Esto expone que voces ve realmente el navegador, para
  // confirmarlo desde la consola o el popup en vez de adivinar.
  function listarVocesDisponibles() {
    if (!sintesisDisponible()) return [];
    return global.speechSynthesis.getVoices().map((v) => ({
      nombre: v.name,
      idioma: v.lang,
      local: v.localService,
      esPreferida: v === _vozPreferidaCache,
    }));
  }

  // --- Subtítulos en pantalla (apoyo visual al TTS) -----------------------
  //
  // El elemento lo registra content.js (viene del Shadow DOM de
  // shadow-ui.js) una sola vez; hablar() se encarga solo de mostrarlo
  // mientras se habla y ocultarlo al terminar, sin que cada llamada a
  // hablar() en content.js tenga que preocuparse por esto.
  let _elementoSubtitulos = null;

  function configurarSubtitulos(elemento) {
    _elementoSubtitulos = elemento || null;
  }

  function mostrarSubtitulo(texto) {
    if (!_elementoSubtitulos) return;
    _elementoSubtitulos.textContent = texto;
    _elementoSubtitulos.hidden = false;
  }

  function ocultarSubtitulo() {
    if (!_elementoSubtitulos) return;
    _elementoSubtitulos.hidden = true;
    _elementoSubtitulos.textContent = '';
  }

  // 1.1x por defecto (no 1.0): se pidio que hablara mas rapido y directo -
  // pero 1.25x resulto en que "casi no se entendia", asi que se dejo en
  // un punto medio. Mas importante que el rate para que se entienda bien
  // es elegir una voz de mejor calidad (ver elegirVozPreferida arriba).
  function hablar(texto, { lang = IDIOMA_DEFECTO, onend, onerror, rate = 1.1, pitch = 1 } = {}) {
    if (!sintesisDisponible()) {
      if (typeof onend === 'function') onend();
      return null;
    }

    global.speechSynthesis.cancel();

    const enunciado = new SpeechSynthesisUtterance(texto);
    enunciado.lang = lang;
    enunciado.rate = rate;
    enunciado.pitch = pitch;

    const vozPreferida = elegirVozPreferida();
    if (vozPreferida) {
      enunciado.voice = vozPreferida;
    }

    enunciado.onstart = () => mostrarSubtitulo(texto);

    const finalizarConSubtitulo = (manejador) => (evento) => {
      ocultarSubtitulo();
      if (typeof manejador === 'function') manejador(evento);
    };

    enunciado.onend = finalizarConSubtitulo(onend);
    enunciado.onerror = finalizarConSubtitulo(
      typeof onerror === 'function' ? onerror : onend
    );

    global.speechSynthesis.speak(enunciado);
    return enunciado;
  }

  function detenerHabla() {
    if (sintesisDisponible()) {
      global.speechSynthesis.cancel();
    }
    ocultarSubtitulo();
  }

  global.TramiteHablado = global.TramiteHablado || {};
  global.TramiteHablado.voice = {
    IDIOMA_DEFECTO,
    grabacionDisponible,
    iniciarGrabacion,
    detenerGrabacion,
    cancelarGrabacion,
    grabacionActiva,
    extensionParaMime,
    sintesisDisponible,
    listarVocesDisponibles,
    configurarSubtitulos,
    hablar,
    detenerHabla,
  };
})(typeof window !== 'undefined' ? window : globalThis);
