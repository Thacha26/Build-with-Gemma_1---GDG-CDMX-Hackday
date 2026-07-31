/**
 * lib/dom-scanner.js
 * Scans the current page for fillable form fields and builds the
 * `campos[]` array of the shared backend contract, plus a plain-language
 * narrator description of the page for "zero-UI" orientation mode.
 */
(function (global) {
  const SELECTOR_CAMPOS = [
    'input[type="text"]',
    'input[type="email"]',
    'input[type="tel"]',
    'input[type="number"]',
    'input[type="checkbox"]',
    'input:not([type])',
    'textarea',
    'select',
  ].join(',');

  const PALABRAS_SENSIBLES = [
    'monto', 'pago', 'cuenta', 'clabe', 'tarjeta', 'cvv', 'nip',
    'contrasena', 'contraseña', 'password', 'card',
  ];

  // Solo aplica a checkboxes: una casilla de "acepto los términos" o de
  // autorización es una decisión de consentimiento, no de dinero, pero
  // merece la misma compuerta de confirmación explícita antes de marcarse.
  const PALABRAS_CONSENTIMIENTO = [
    'terminos', 'términos', 'condiciones', 'acepto', 'autorizo',
    'consentimiento', 'aviso de privacidad', 'privacidad',
  ];

  // Rango Unicode de marcas diacríticas combinantes (U+0300-U+036F), construido
  // por código de carácter para evitar cualquier ambigüedad de codificación.
  const RANGO_DIACRITICOS = new RegExp(
    `[${String.fromCharCode(0x0300)}-${String.fromCharCode(0x036f)}]`,
    'g'
  );

  function normalizarTexto(texto) {
    return String(texto || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(RANGO_DIACRITICOS, '')
      .trim();
  }

  function mapearTipo(el) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'select') return 'select';
    if (tag === 'textarea') return 'textarea';
    const tipo = (el.getAttribute('type') || 'text').toLowerCase();
    if (['text', 'email', 'tel', 'number', 'checkbox'].includes(tipo)) return tipo;
    return 'text';
  }

  function textoPorAriaLabelledby(el) {
    const ids = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    if (!ids.length) return '';
    const textos = ids
      .map((id) => document.getElementById(id))
      .filter(Boolean)
      .map((n) => n.textContent.trim());
    return textos.join(' ').trim();
  }

  function textoPorLabelFor(el) {
    if (!el.id) return '';
    const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    return label ? label.textContent.trim() : '';
  }

  function textoPorLabelEnvolvente(el) {
    const label = el.closest('label');
    if (!label) return '';
    const clon = label.cloneNode(true);
    clon.querySelectorAll('input, textarea, select').forEach((n) => n.remove());
    return clon.textContent.trim();
  }

  function textoCercanoAnterior(el) {
    let nodo = el.previousElementSibling;
    let intentos = 0;
    while (nodo && intentos < 3) {
      const texto = nodo.textContent && nodo.textContent.trim();
      if (texto) return texto.slice(0, 120);
      nodo = nodo.previousElementSibling;
      intentos += 1;
    }
    const padre = el.parentElement;
    if (padre) {
      const heading = padre.closest('div,section,fieldset,li,tr,td');
      if (heading) {
        const posibleTitulo = heading.querySelector('label, h1, h2, h3, h4, legend, span, p');
        if (posibleTitulo && posibleTitulo !== el && !posibleTitulo.contains(el)) {
          const texto = posibleTitulo.textContent.trim();
          if (texto) return texto.slice(0, 120);
        }
      }
    }
    return '';
  }

  function resolverEtiqueta(el) {
    return (
      textoPorLabelFor(el) ||
      el.getAttribute('aria-label') ||
      textoPorAriaLabelledby(el) ||
      textoPorLabelEnvolvente(el) ||
      el.getAttribute('placeholder') ||
      textoCercanoAnterior(el) ||
      el.name ||
      el.id ||
      'Campo sin nombre'
    ).trim();
  }

  function esSensible(el, etiqueta) {
    // Una página puede marcar explícitamente un campo como sensible
    // (data-sensible="true"); eso siempre gana sobre la heurística de palabras.
    if (el.getAttribute('data-sensible') === 'true') return true;

    const candidatos = [
      el.id, el.name, el.getAttribute('placeholder'), etiqueta,
      el.getAttribute('autocomplete'),
    ];
    const normalizado = candidatos.map(normalizarTexto).join(' ');

    if (PALABRAS_SENSIBLES.some((kw) => normalizado.includes(normalizarTexto(kw)))) {
      return true;
    }

    // Una casilla de términos/condiciones/autorización también requiere
    // confirmación explícita, aunque no hable de dinero.
    if (mapearTipo(el) === 'checkbox') {
      return PALABRAS_CONSENTIMIENTO.some((kw) => normalizado.includes(normalizarTexto(kw)));
    }

    return false;
  }

  function esRequerido(el) {
    return el.hasAttribute('required') || el.getAttribute('aria-required') === 'true';
  }

  function idEstable(el, indice) {
    if (el.id) return el.id;
    if (el.name) return el.name;
    return `compa-campo-${indice}`;
  }

  function elementoVisible(el) {
    if (el.disabled || el.hidden) return false;
    if (el.type === 'hidden') return false;
    const estilo = global.getComputedStyle ? global.getComputedStyle(el) : null;
    if (estilo && (estilo.display === 'none' || estilo.visibility === 'hidden')) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  }

  function escanearCampos() {
    const elementos = Array.from(document.querySelectorAll(SELECTOR_CAMPOS)).filter(elementoVisible);

    return elementos.map((el, indice) => {
      const etiqueta = resolverEtiqueta(el);
      const id = idEstable(el, indice);
      if (!el.id && !el.name) {
        el.setAttribute('data-compa-id', id);
      }
      const tipo = mapearTipo(el);

      return {
        id,
        tipo,
        etiqueta,
        placeholder: el.getAttribute('placeholder') || null,
        valor_actual: tipo === 'checkbox' ? String(el.checked) : (el.value || ''),
        requerido: esRequerido(el),
        sensible: esSensible(el, etiqueta),
      };
    });
  }

  function buscarElementoPorId(id) {
    return (
      document.getElementById(id) ||
      document.getElementsByName(id)[0] ||
      document.querySelector(`[data-compa-id="${CSS.escape(id)}"]`) ||
      null
    );
  }

  function construirDescripcionNarrador(campos) {
    const titulo = document.title || 'esta página';
    if (!campos.length) {
      return `Estás en la página "${titulo}". No encontré campos para llenar aquí.`;
    }

    const requeridos = campos.filter((c) => c.requerido);
    const partes = [
      `Estás en la página "${titulo}".`,
      `Encontré ${campos.length} ${campos.length === 1 ? 'campo' : 'campos'} para llenar.`,
    ];

    if (requeridos.length) {
      const lista = requeridos.map((c) => c.etiqueta).join(', ');
      partes.push(`Los campos obligatorios son: ${lista}.`);
    }

    partes.push('Puedes empezar a hablar cuando quieras, por ejemplo diciendo tu nombre y qué trámite quieres hacer.');

    return partes.join(' ');
  }

  global.CompaDigital = global.CompaDigital || {};
  global.CompaDigital.domScanner = {
    escanearCampos,
    buscarElementoPorId,
    construirDescripcionNarrador,
  };
})(typeof window !== 'undefined' ? window : globalThis);
