/**
 * lib/voice.js
 * Thin wrapper around Web Speech API (SpeechRecognition for STT,
 * speechSynthesis for TTS) tuned for es-MX.
 */
(function (global) {
  const IDIOMA_DEFECTO = 'es-MX';

  function obtenerConstructorReconocimiento() {
    return global.SpeechRecognition || global.webkitSpeechRecognition || null;
  }

  function reconocimientoDisponible() {
    return Boolean(obtenerConstructorReconocimiento());
  }

  function sintesisDisponible() {
    return Boolean(global.speechSynthesis);
  }

  function crearReconocedor({
    lang = IDIOMA_DEFECTO,
    onResult,
    onError,
    onStart,
    onEnd,
    continuous = false,
    interimResults = false,
  } = {}) {
    const Constructor = obtenerConstructorReconocimiento();
    if (!Constructor) {
      if (typeof onError === 'function') {
        onError({ error: 'no-disponible', message: 'Reconocimiento de voz no disponible en este navegador.' });
      }
      return null;
    }

    const reconocedor = new Constructor();
    reconocedor.lang = lang;
    reconocedor.continuous = continuous;
    reconocedor.interimResults = interimResults;
    reconocedor.maxAlternatives = 1;

    reconocedor.onresult = (evento) => {
      const ultimoResultado = evento.results[evento.results.length - 1];
      const transcripcion = ultimoResultado[0].transcript.trim();
      const esFinal = ultimoResultado.isFinal;
      if (typeof onResult === 'function') {
        onResult({ transcripcion, esFinal });
      }
    };

    reconocedor.onerror = (evento) => {
      if (typeof onError === 'function') {
        onError({ error: evento.error, message: `Error de reconocimiento: ${evento.error}` });
      }
    };

    reconocedor.onstart = () => {
      if (typeof onStart === 'function') onStart();
    };

    reconocedor.onend = () => {
      if (typeof onEnd === 'function') onEnd();
    };

    return reconocedor;
  }

  let reconocedorActivo = null;

  function iniciarEscucha(opciones = {}) {
    if (reconocedorActivo) {
      detenerEscucha();
    }
    reconocedorActivo = crearReconocedor(opciones);
    if (reconocedorActivo) {
      try {
        reconocedorActivo.start();
      } catch (error) {
        if (typeof opciones.onError === 'function') {
          opciones.onError({ error: 'inicio-fallido', message: String(error) });
        }
      }
    }
    return reconocedorActivo;
  }

  function detenerEscucha() {
    if (reconocedorActivo) {
      try {
        // abort() en vez de stop(): libera la sesion de audio de inmediato
        // en vez de esperar un resultado final pendiente. Como siempre
        // creamos un reconocedor nuevo para el siguiente turno, no nos
        // interesa ningun resultado tardio del anterior, y esto reduce el
        // riesgo de "InvalidStateError: recognition already started" al
        // arrancar el siguiente turno justo despues.
        reconocedorActivo.abort();
      } catch (error) {
        // ignorar: puede que ya se haya detenido
      }
      reconocedorActivo = null;
    }
  }

  function hablar(texto, { lang = IDIOMA_DEFECTO, onend, onerror, rate = 1, pitch = 1 } = {}) {
    if (!sintesisDisponible()) {
      if (typeof onend === 'function') onend();
      return null;
    }

    global.speechSynthesis.cancel();

    const enunciado = new SpeechSynthesisUtterance(texto);
    enunciado.lang = lang;
    enunciado.rate = rate;
    enunciado.pitch = pitch;

    if (typeof onend === 'function') {
      enunciado.onend = onend;
    }
    if (typeof onerror === 'function') {
      enunciado.onerror = onerror;
    } else if (typeof onend === 'function') {
      // Aseguramos que la cadena de conversación continúe aunque falle la voz.
      enunciado.onerror = onend;
    }

    global.speechSynthesis.speak(enunciado);
    return enunciado;
  }

  function detenerHabla() {
    if (sintesisDisponible()) {
      global.speechSynthesis.cancel();
    }
  }

  global.CompaDigital = global.CompaDigital || {};
  global.CompaDigital.voice = {
    IDIOMA_DEFECTO,
    reconocimientoDisponible,
    sintesisDisponible,
    iniciarEscucha,
    detenerEscucha,
    hablar,
    detenerHabla,
  };
})(typeof window !== 'undefined' ? window : globalThis);
