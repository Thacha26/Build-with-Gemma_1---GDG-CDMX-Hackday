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

  // Enlaces/botones que suelen ofrecer una vía alterna cuando la persona no
  // conoce/tiene el dato que se le pide (ej. "¿No conoces tu CURP?"). Muchos
  // sitios de gobierno ya traen esto; solo hay que saber reconocerlo.
  const PALABRAS_AYUDA = [
    'no conoces', 'no conoce', 'no sabes', 'no sabe', 'no tienes', 'no tiene',
    'no recuerdas', 'no recuerda', 'no cuentas con', 'no cuenta con',
    'olvidaste', 'olvido', 'olvide', 'buscar', 'ayuda',
  ];

  // Nunca se debe ofrecer/clicar un elemento de "ayuda" que en realidad sea
  // una acción de envío/pago - misma lista de palabras peligrosas que usa
  // content.js para el botón de Enviar/Pagar, para no confundir una cosa
  // con la otra.
  const PALABRAS_PELIGROSAS_CLIC = [
    'enviar', 'pagar', 'confirmar', 'continuar', 'submit', 'pay', 'siguiente', 'aceptar',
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
    return `tramite-campo-${indice}`;
  }

  function elementoVisible(el) {
    if (el.disabled || el.hidden) return false;
    if (el.type === 'hidden') return false;
    const estilo = global.getComputedStyle ? global.getComputedStyle(el) : null;
    if (estilo && (estilo.display === 'none' || estilo.visibility === 'hidden')) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  }

  // Busca, cerca de un campo, un enlace/botón que ofrezca una vía alterna
  // cuando la persona no conoce ese dato (ej. "¿No conoces tu CURP?" al lado
  // del campo CURP). Deliberadamente acotado al contenedor más cercano del
  // campo (no a toda la página) para no agarrar un enlace de ayuda genérico
  // que no tenga nada que ver con este campo en particular.
  function buscarAyudaCercana(el) {
    const contenedor = el.closest('div, section, fieldset, li, form') || el.parentElement;
    if (!contenedor) return null;

    const candidatos = Array.from(
      contenedor.querySelectorAll('a[href], button, [role="button"]')
    );

    for (const candidato of candidatos) {
      if (candidato === el || !elementoVisible(candidato)) continue;
      const texto = (candidato.textContent || '').trim();
      if (!texto) continue;
      const normalizado = normalizarTexto(texto);

      const esPeligroso = PALABRAS_PELIGROSAS_CLIC.some((kw) => normalizado.includes(normalizarTexto(kw)));
      if (esPeligroso) continue;

      const esDeAyuda = PALABRAS_AYUDA.some((kw) => normalizado.includes(normalizarTexto(kw)));
      if (esDeAyuda) return candidato;
    }

    return null;
  }

  // Detecta las "secciones" visuales de un formulario (ej. "Datos
  // personales", "Domicilio", "Contacto") para poder describir la página
  // por partes y guiar la conversación sección por sección, en vez de
  // tratar todos los campos como una sola lista plana sin estructura.
  // Heurística simple y robusta: junta todos los encabezados (h1-h4) y
  // <legend> de <fieldset> visibles, en orden del documento, y a cada
  // campo se le asigna el ÚLTIMO de esos marcadores que aparece antes que
  // él - funciona tanto con formularios armados con <fieldset>/<legend>
  // como con los mucho más comunes en sitios reales, que solo usan
  // encabezados sueltos para separar visualmente cada parte.
  function recolectarMarcadoresSeccion() {
    const elementos = Array.from(document.querySelectorAll('h1, h2, h3, h4, legend')).filter(elementoVisible);
    return elementos
      .map((el) => ({ el, texto: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80) }))
      .filter((marcador) => marcador.texto);
  }

  function obtenerSeccion(el, marcadores) {
    let seccionActual = null;
    for (const marcador of marcadores) {
      // DOCUMENT_POSITION_PRECEDING (2): el marcador aparece ANTES que el
      // campo en el documento. Como `marcadores` ya viene en orden, el
      // último que cumpla esto es el más cercano/relevante para el campo.
      const posicion = el.compareDocumentPosition(marcador.el);
      // eslint-disable-next-line no-bitwise
      if (posicion & Node.DOCUMENT_POSITION_PRECEDING) {
        seccionActual = marcador.texto;
      }
    }
    return seccionActual;
  }

  // Para un <select> (ej. mes de nacimiento, sexo, entidad), Gemma no
  // puede adivinar que valor exacto espera la pagina - un <select> solo
  // acepta el `value` EXACTO de una de sus <option>, y esos values casi
  // nunca son lo que alguien diria en voz alta (ej. la pagina pide "3"
  // pero la persona dice "marzo"). Sin esto, Gemma intenta poner el texto
  // que la persona dijo tal cual, el <select> no encuentra ninguna opcion
  // que coincida, se queda vacio, y en el siguiente turno el campo sigue
  // viendose "sin llenar" - eso es lo que se sentia como que la
  // conversacion se trababa o retrocedia. Exponer las opciones reales le
  // da a Gemma lo que necesita para hacer la conversion (dia/mes en
  // palabras -> numero, etc.) sin adivinar.
  const LIMITE_OPCIONES = 60;

  function obtenerOpciones(el) {
    if (el.tagName.toLowerCase() !== 'select') return null;
    const opciones = Array.from(el.options)
      .filter((o) => o.value !== '')
      .map((o) => ({ valor: o.value, texto: (o.textContent || '').trim() }))
      .filter((o) => o.texto);
    if (!opciones.length) return null;
    // Un <select> con demasiadas opciones (ej. "Pais" con 190+) inflaria
    // el prompt sin necesidad; se recorta y se deja que Gemma use su
    // propio conocimiento para acercarse al `texto` mas parecido.
    return opciones.slice(0, LIMITE_OPCIONES);
  }

  let _contadorAyuda = 0;

  // Importante: escanearCampos() se llama varias veces por turno (al
  // orientar y otra vez al procesar lo que la persona dijo). Si aquí se
  // generara un id nuevo cada vez, el mismo enlace de ayuda tendría un id
  // distinto en cada escaneo y `accion_sugerida.ayuda_id` (que el backend
  // solo repite de lo que vio) dejaría de coincidir con el DOM real. Por
  // eso primero se reutiliza el id ya asignado antes, si existe.
  function idEstableAyuda(el) {
    if (el.id) return el.id;
    const idPrevio = el.getAttribute('data-tramite-ayuda-id');
    if (idPrevio) return idPrevio;
    _contadorAyuda += 1;
    return `tramite-ayuda-${_contadorAyuda}`;
  }

  function escanearCampos() {
    const elementos = Array.from(document.querySelectorAll(SELECTOR_CAMPOS)).filter(elementoVisible);
    const marcadoresSeccion = recolectarMarcadoresSeccion();

    return elementos.map((el, indice) => {
      const etiqueta = resolverEtiqueta(el);
      const id = idEstable(el, indice);
      if (!el.id && !el.name) {
        el.setAttribute('data-tramite-id', id);
      }
      const tipo = mapearTipo(el);

      const elementoAyuda = buscarAyudaCercana(el);
      let ayudaDisponible = null;
      if (elementoAyuda) {
        const idAyuda = idEstableAyuda(elementoAyuda);
        if (!elementoAyuda.id) {
          elementoAyuda.setAttribute('data-tramite-ayuda-id', idAyuda);
        }
        ayudaDisponible = {
          texto: (elementoAyuda.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 120),
          id: idAyuda,
        };
      }

      return {
        id,
        tipo,
        etiqueta,
        placeholder: el.getAttribute('placeholder') || null,
        valor_actual: tipo === 'checkbox' ? String(el.checked) : (el.value || ''),
        requerido: esRequerido(el),
        sensible: esSensible(el, etiqueta),
        ayuda_disponible: ayudaDisponible,
        seccion: obtenerSeccion(el, marcadoresSeccion),
        opciones: obtenerOpciones(el),
      };
    });
  }

  function buscarElementoPorId(id) {
    return (
      document.getElementById(id) ||
      document.getElementsByName(id)[0] ||
      document.querySelector(`[data-tramite-id="${CSS.escape(id)}"]`) ||
      null
    );
  }

  function buscarElementoAyudaPorId(id) {
    return (
      document.getElementById(id) ||
      document.querySelector(`[data-tramite-ayuda-id="${CSS.escape(id)}"]`) ||
      null
    );
  }

  // Deja una etiqueta lista para decirse en voz alta: quita aclaraciones entre
  // paréntesis (siglas como "(CURP)"), asteriscos/dos puntos de "obligatorio"
  // y la recorta si es muy larga, para que el ejemplo hablado no se alargue.
  function limpiarEtiquetaParaHabla(etiqueta) {
    let texto = String(etiqueta || '').trim();
    texto = texto.replace(/\([^)]*\)/g, ' ');
    texto = texto.replace(/[*:]+\s*$/g, '');
    texto = texto.replace(/\s+/g, ' ').trim();
    const palabras = texto.split(' ').filter(Boolean);
    if (palabras.length > 8) {
      texto = palabras.slice(0, 8).join(' ');
    }
    return texto.toLowerCase();
  }

  // Arma un ejemplo corto de qué decir, a partir del primer campo obligatorio
  // (o el primero disponible si no hay ninguno marcado como obligatorio). Los
  // checkboxes son un caso especial: ahí no se "dicta un dato", se confirma o
  // se rechaza, así que el ejemplo debe sonar distinto.
  function construirEjemploHabla(campo) {
    if (!campo) return '';
    const etiqueta = limpiarEtiquetaParaHabla(campo.etiqueta || campo.id);
    if (!etiqueta) return '';
    if (campo.tipo === 'checkbox') {
      return `Ej: "sí acepto" o "no acepto".`;
    }
    return `Ej: "mi ${etiqueta} es..."`;
  }

  function textoVisibleDeElemento(el) {
    const texto = (el.value || el.textContent || el.getAttribute('aria-label') || '')
      .replace(/\s+/g, ' ')
      .trim();
    return texto;
  }

  function unirConY(lista) {
    if (lista.length <= 1) return lista.join('');
    if (lista.length === 2) return `${lista[0]} y ${lista[1]}`;
    return `${lista.slice(0, -1).join(', ')} y ${lista[lista.length - 1]}`;
  }

  // Cuando no hay campos que llenar, busca enlaces/botones visibles con texto
  // real para que la persona no se quede sin nada que hacer ni saber. No es
  // un puntaje de relevancia sofisticado: simplemente toma, en orden de
  // aparición en el documento, los primeros que tengan texto útil.
  function buscarElementosAccionables(limite) {
    const selector = 'a[href], button, input[type="submit"], input[type="button"], [role="button"]';
    const elementos = Array.from(document.querySelectorAll(selector)).filter(elementoVisible);
    const vistos = new Set();
    const resultado = [];

    for (const el of elementos) {
      const texto = textoVisibleDeElemento(el);
      if (!texto || texto.length < 2) continue;
      const clave = texto.toLowerCase();
      if (vistos.has(clave)) continue;
      vistos.add(clave);
      resultado.push(texto.length > 60 ? `${texto.slice(0, 60).trim()}…` : texto);
      if (resultado.length >= limite) break;
    }

    return resultado;
  }

  // Agrupa los campos por su `seccion` (ver obtenerSeccion), conservando
  // el orden en que cada sección aparece por primera vez.
  function agruparPorSeccion(campos) {
    const orden = [];
    const grupos = new Map();
    for (const campo of campos) {
      const clave = campo.seccion || null;
      if (!grupos.has(clave)) {
        grupos.set(clave, []);
        orden.push(clave);
      }
      grupos.get(clave).push(campo);
    }
    return orden.map((clave) => ({ nombre: clave, campos: grupos.get(clave) }));
  }

  // Nota de estilo: esto se lee en voz alta en cada turno, así que se
  // mantiene deliberadamente breve y directo - frases cortas, sin relleno,
  // sin repetir información que ya se dijo en el mismo mensaje.
  function construirDescripcionNarrador(campos) {
    const titulo = document.title || 'esta página';

    if (!campos.length) {
      const accionables = buscarElementosAccionables(3);

      if (accionables.length) {
        const lista = unirConY(accionables.map((t) => `"${t}"`));
        return `"${titulo}". Sin campos, pero encontré: ${lista}. Toque lo que le sirva.`;
      }
      return `"${titulo}". No encontré nada para llenar aquí.`;
    }

    const requeridos = campos.filter((c) => c.requerido);
    const primerCampo = requeridos[0] || campos[0];
    const partes = [`"${titulo}". ${campos.length} ${campos.length === 1 ? 'campo' : 'campos'}.`];

    // Si el formulario tiene partes reales (ej. "Datos personales",
    // "Domicilio"), describir por ahí es justo lo que orienta a alguien
    // que no puede ver la pantalla: sabe que hay varias partes y cuántos
    // datos trae cada una, antes de que se le empiece a preguntar. Si solo
    // hay una parte (o ninguna detectada), no tiene caso anunciar
    // "secciones" para un formulario simple - se sigue con la lista plana
    // de antes.
    const grupos = agruparPorSeccion(campos).filter((g) => g.nombre);
    if (grupos.length >= 2) {
      const resumen = grupos
        .slice(0, 5)
        .map((g) => `${g.nombre} (${g.campos.length})`)
        .join(', ');
      partes.push(`En ${grupos.length} partes: ${resumen}${grupos.length > 5 ? '…' : ''}. Vamos por partes.`);
    } else if (requeridos.length && requeridos.length <= 3) {
      // Con muchos obligatorios y sin secciones, leer la lista completa es
      // justo el tipo de "habla mucho" que se pidió evitar - basta con ir
      // preguntando uno a uno, que es lo que ya hace el flujo.
      partes.push(`Obligatorios: ${requeridos.map((c) => c.etiqueta).join(', ')}.`);
    }

    const ejemplo = construirEjemploHabla(primerCampo);
    if (ejemplo) partes.push(ejemplo);

    if (primerCampo && primerCampo.ayuda_disponible) {
      partes.push('¿No lo sabe? Dígame y busco otra opción.');
    }

    partes.push('Grabando en un momento; toque el micrófono al terminar.');

    return partes.join(' ');
  }

  global.TramiteHablado = global.TramiteHablado || {};
  global.TramiteHablado.domScanner = {
    escanearCampos,
    buscarElementoPorId,
    buscarElementoAyudaPorId,
    construirDescripcionNarrador,
  };
})(typeof window !== 'undefined' ? window : globalThis);
