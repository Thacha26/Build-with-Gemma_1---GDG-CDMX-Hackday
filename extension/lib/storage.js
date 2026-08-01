/**
 * lib/storage.js
 * Wrapper around chrome.storage.local for Trámite Hablado.
 *
 * Config (apiUrl, nivelExplicacion) is stored in plain text.
 * The user profile (nombre, apellido, telefono, correo, curp) is stored
 * ENCRYPTED at rest using WebCrypto AES-GCM with a symmetric key that is
 * generated once, stored locally, and never transmitted anywhere.
 *
 * Payment / bank fields (monto, cuenta, clabe, tarjeta, etc.) must NEVER
 * be passed into guardarPerfil - callers are responsible for filtering
 * those out before calling this module, and this module double-checks
 * against a denylist as a defense-in-depth measure.
 */
(function (global) {
  const DB_KEYS = {
    API_URL: 'apiUrl',
    NIVEL: 'nivelExplicacion',
    ANUNCIO_AUTOMATICO: 'anuncioAutomatico',
    PERFIL_CIFRADO: 'perfilCifrado',
    PERFIL_IV: 'perfilIv',
    CLAVE_CIFRADO: 'claveCifrado',
  };

  const DEFAULT_API_URL = 'http://localhost:8000';
  const DEFAULT_NIVEL = 'estandar';
  // Encendido por defecto a propósito: para alguien ciego o analfabeta que
  // entra a una página por primera vez, no hay otra forma de enterarse de
  // que Trámite Hablado existe si nadie se lo dice. Se puede apagar en el
  // popup para quien no lo necesite.
  const DEFAULT_ANUNCIO_AUTOMATICO = true;

  // Defense in depth: never let anything matching these keywords land in
  // the locally-saved profile, even if a caller forgets to filter it.
  const CAMPOS_PROHIBIDOS = [
    'monto', 'pago', 'cuenta', 'clabe', 'tarjeta', 'cvv', 'nip',
    'contrasena', 'contraseña', 'password', 'card', 'bank', 'banco',
  ];

  // Rango Unicode de marcas diacríticas combinantes (U+0300-U+036F), construido
  // por código de carácter para evitar cualquier ambigüedad de codificación.
  const RANGO_DIACRITICOS = new RegExp(
    `[${String.fromCharCode(0x0300)}-${String.fromCharCode(0x036f)}]`,
    'g'
  );

  function esCampoProhibido(nombreCampo) {
    const normalizado = String(nombreCampo || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(RANGO_DIACRITICOS, '');
    return CAMPOS_PROHIBIDOS.some((kw) => normalizado.includes(kw));
  }

  function filtrarPerfil(perfil) {
    const limpio = {};
    for (const [clave, valor] of Object.entries(perfil || {})) {
      if (!esCampoProhibido(clave)) {
        limpio[clave] = valor;
      }
    }
    return limpio;
  }

  async function obtenerOCrearClave() {
    const almacen = await chrome.storage.local.get(DB_KEYS.CLAVE_CIFRADO);
    const claveGuardada = almacen[DB_KEYS.CLAVE_CIFRADO];

    if (claveGuardada) {
      const rawKey = new Uint8Array(claveGuardada);
      return crypto.subtle.importKey(
        'raw',
        rawKey,
        { name: 'AES-GCM' },
        true,
        ['encrypt', 'decrypt']
      );
    }

    const nuevaClave = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt']
    );
    const rawExportada = await crypto.subtle.exportKey('raw', nuevaClave);
    await chrome.storage.local.set({
      [DB_KEYS.CLAVE_CIFRADO]: Array.from(new Uint8Array(rawExportada)),
    });
    return nuevaClave;
  }

  async function guardarPerfil(perfil) {
    const perfilFiltrado = filtrarPerfil(perfil);
    const clave = await obtenerOCrearClave();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const codificado = new TextEncoder().encode(JSON.stringify(perfilFiltrado));

    const cifrado = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      clave,
      codificado
    );

    await chrome.storage.local.set({
      [DB_KEYS.PERFIL_CIFRADO]: Array.from(new Uint8Array(cifrado)),
      [DB_KEYS.PERFIL_IV]: Array.from(iv),
    });

    return perfilFiltrado;
  }

  async function obtenerPerfil() {
    const almacen = await chrome.storage.local.get([
      DB_KEYS.PERFIL_CIFRADO,
      DB_KEYS.PERFIL_IV,
    ]);

    if (!almacen[DB_KEYS.PERFIL_CIFRADO] || !almacen[DB_KEYS.PERFIL_IV]) {
      return null;
    }

    try {
      const clave = await obtenerOCrearClave();
      const iv = new Uint8Array(almacen[DB_KEYS.PERFIL_IV]);
      const datosCifrados = new Uint8Array(almacen[DB_KEYS.PERFIL_CIFRADO]);

      const descifrado = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv },
        clave,
        datosCifrados
      );

      const texto = new TextDecoder().decode(descifrado);
      return JSON.parse(texto);
    } catch (error) {
      console.error('[TramiteHablado] No se pudo descifrar el perfil guardado', error);
      return null;
    }
  }

  async function borrarPerfil() {
    await chrome.storage.local.remove([
      DB_KEYS.PERFIL_CIFRADO,
      DB_KEYS.PERFIL_IV,
      DB_KEYS.CLAVE_CIFRADO,
    ]);
  }

  async function obtenerConfig() {
    const almacen = await chrome.storage.local.get([
      DB_KEYS.API_URL,
      DB_KEYS.NIVEL,
      DB_KEYS.ANUNCIO_AUTOMATICO,
    ]);
    return {
      apiUrl: almacen[DB_KEYS.API_URL] || DEFAULT_API_URL,
      nivelExplicacion: almacen[DB_KEYS.NIVEL] || DEFAULT_NIVEL,
      anuncioAutomatico:
        typeof almacen[DB_KEYS.ANUNCIO_AUTOMATICO] === 'boolean'
          ? almacen[DB_KEYS.ANUNCIO_AUTOMATICO]
          : DEFAULT_ANUNCIO_AUTOMATICO,
    };
  }

  async function guardarConfig({ apiUrl, nivelExplicacion, anuncioAutomatico }) {
    const cambios = {};
    if (typeof apiUrl === 'string' && apiUrl.trim()) {
      cambios[DB_KEYS.API_URL] = apiUrl.trim();
    }
    if (typeof nivelExplicacion === 'string' && nivelExplicacion.trim()) {
      cambios[DB_KEYS.NIVEL] = nivelExplicacion.trim();
    }
    if (typeof anuncioAutomatico === 'boolean') {
      cambios[DB_KEYS.ANUNCIO_AUTOMATICO] = anuncioAutomatico;
    }
    await chrome.storage.local.set(cambios);
    return obtenerConfig();
  }

  global.TramiteHablado = global.TramiteHablado || {};
  global.TramiteHablado.storage = {
    guardarPerfil,
    obtenerPerfil,
    borrarPerfil,
    obtenerConfig,
    guardarConfig,
    esCampoProhibido,
    DEFAULT_API_URL,
    DEFAULT_NIVEL,
    DEFAULT_ANUNCIO_AUTOMATICO,
  };
})(typeof window !== 'undefined' ? window : globalThis);
