# Trámite Hablado: un traductor de voz coloquial a trámites de gobierno, con Gemma 4 como motor de confianza

> Borrador para el Kaggle Article requerido por **Build with Gemma** (GDG CDMX, jul–ago 2026), categoría **Digital Equity & Inclusion**. Límite: 1500 palabras. Este es un borrador de equipo listo para editar, no un texto final.

## Problema y usuaria objetivo

Doña Carmelita tiene 68 años, vive en Iztapalapa, y cada bimestre necesita ayuda de su nieto para pagar el recibo de la CFE en línea. Sabe leer, pero el lenguaje burocrático de los formularios de gobierno —"homoclave", "número de servicio", "referencia"— y la ansiedad de no saber si un clic hará algo irreversible la excluyen de un trámite que, en teoría, ya está "digitalizado". Multipliquen a Doña Carmelita por millones de personas mexicanas adultas mayores, con baja alfabetización digital, o con discapacidad visual, y tienen un problema real de equidad digital, no solo de UX.

Trámite Hablado es una extensión de Chrome (Manifest V3) que le permite a esa persona **hablar en su español coloquial**, con modismos regionales y frases incompletas, para llenar formularios de CFE, IMSS y, de forma generalizable, SAT y otros portales de gob.mx — sin tener que entender la jerga del formulario ni navegar una interfaz compleja.

## Visión general de la solución

El flujo es simple de describir y deliberadamente conservador en lo que automatiza: un content script inyecta un botón de micrófono en cualquier página; captura voz con la Web Speech API nativa del navegador (`es-MX`); escanea el DOM para describir qué campos existen usando etiquetas, `aria-label` y texto cercano (no solo `id`s, porque los sitios de gobierno reales rara vez los tienen limpios); envía esa transcripción y esa descripción a un backend local FastAPI que usa **Gemma 4** para decidir qué llenar, qué preguntar, y si algo requiere confirmación; y finalmente llena el DOM real y lee la respuesta en voz alta. La extensión **nunca hace clic en Enviar o Pagar** — ese acto queda siempre en manos humanas.

## Por qué esto es más que "autofill por voz"

Un bot de autofill por voz ya sería útil. Diseñamos seis diferenciadores concretos porque el reto pide impacto real, no solo una demostración técnica:

1. **Privacidad y soberanía de datos por diseño.** El modo recomendado corre Gemma 4 localmente vía Ollama: ningún dato personal ni gubernamental sale de la máquina de la persona usuaria. Para una población que es blanco frecuente de fraude y desconfía —con razón— de dar sus datos a herramientas desconocidas, esto no es un detalle técnico, es la condición para que el producto sea usable en la vida real.
2. **Accesibilidad de "cero interfaz", no solo conveniencia manos-libres.** Un modo narrador de orientación describe en lenguaje simple qué pide la página *antes* de que la persona empiece a hablar. Está pensado para personas con discapacidad visual o baja alfabetización, no solo como atajo para quien ya puede ver y leer perfectamente.
3. **Salvaguardas anti-fraude y anti-error.** Cualquier campo sensible (montos, cuentas, tarjetas, CLABE, contraseñas) obliga a un resumen leído completo y una confirmación hablada explícita e inequívoca antes de considerarse listo. La extensión nunca envía ni hace clic en automático.
4. **Niveles de alfabetización adaptativos.** El mismo Gemma 4 ajusta su forma de hablar entre "simple", "estándar" y "detallado" según quién lo está usando, en vez de una sola voz burocrática para todos.
5. **Perfil de voz reutilizable, cifrado localmente.** Nombre, CURP, teléfono, se guardan una vez con AES-GCM (WebCrypto) y se reutilizan entre CFE, IMSS y SAT — pero los datos de pago están explícitamente excluidos y bloqueados por una lista negra de defensa en profundidad.
6. **Comprensión de DOM generalizada, no hardcodeada.** El escáner usa heurísticas de accesibilidad (labels, aria, texto cercano) que funcionan en portales construidos de forma distinta, en vez de un integración pegada a un solo sitio.

## Integración con Gemma 4 — a fondo

Gemma 4 es el único motor de decisión del sistema: no hay reglas de negocio hardcodeadas sobre qué es "correcto" para cada trámite; todo pasa por el modelo con un prompt cuidadosamente diseñado (`backend/prompts.py`).

**Diseño del prompt para JSON confiable.** El system prompt define una persona ("Trámite Hablado": cálida, paciente, nunca condescendiente), instruye comprensión explícita de español coloquial y regional (con ejemplos: "cantón"/"jacal" = casa, "amá"/"apá" = padres, números dichos con palabras), y exige una salida **exclusivamente JSON**, sin bloques de markdown ni texto fuera de la estructura, con un ejemplo completo incluido en el prompt para anclar el formato. Esto resolvió, dentro del tiempo del hackathon, el problema más común de usar un modelo generativo como backend estructurado: texto extra antes/después del JSON que rompe el parseo.

**La compuerta de confirmación depende de que Gemma clasifique bien lo sensible.** El prompt define explícitamente qué cuenta como sensible (campo marcado `sensible: true` por el escáner de DOM, o cuyo id/etiqueta contenga palabras como monto, pago, cuenta, clabe, tarjeta, cvv, nip, contraseña) y obliga, sin excepción, a que cualquier turno que toque uno de esos campos incluya `requiere_confirmacion: true`, un `resumen_lectura` completo, y `listo_para_enviar: false` — nunca `true` en el mismo turno en que el campo sensible se llenó por primera vez. En el turno de confirmación (`modo: "confirmacion"`), el prompt es deliberadamente estricto: solo cuenta como "sí" un conjunto cerrado de expresiones claras ("sí", "confirmo", "correcto", "autorizo"); cualquier otra cosa —duda, silencio, "no sé"— se trata como no confirmado. Esta doble capa (heurística de DOM + clasificación del modelo) es la pieza de seguridad más importante del proyecto, y depende enteramente de que Gemma 4 siga instrucciones de forma consistente turno tras turno.

**Manejo de habla coloquial y autocorrecciones.** El prompt instruye explícitamente que, ante una autocorrección a media frase ("ah no espera, era el 42, no el 24"), el modelo debe quedarse con el **último** valor confirmado por la persona, no el primero — un patrón real de habla que un parser basado en reglas simples no manejaría bien, pero que un modelo de lenguaje entrenado para seguir intención sí puede resolver con la instrucción correcta.

**Decodificación y confiabilidad.** Priorizamos temperatura baja y salida acotada por el prompt estructurado sobre creatividad: el objetivo no es una respuesta interesante, es una respuesta *parseable y correcta* cada vez, dado que el DOM real depende de que el JSON tenga exactamente las llaves esperadas.

**Dos modos de despliegue.** `ollama` (local, recomendado) corre Gemma 4 en la máquina de la persona sin dependencia de nube — la opción de privacidad real. `transformers` vía Colab + `kagglehub` + GPU T4 gratuita + túnel `ngrok` es el respaldo para equipos sin GPU local. Priorizamos local-first porque es la única opción congruente con la promesa de privacidad del proyecto para datos gubernamentales sensibles.

## Arquitectura (versión corta)

Content script (captura de voz, escaneo de DOM, síntesis de voz) → backend FastAPI local (prompt engineering + Gemma 4 vía Ollama o Colab) → de regreso al navegador (relleno de DOM + confirmación hablada) → envío controlado por la persona, nunca automático. Diagrama completo y contrato de API en [`ARCHITECTURE.md`](./ARCHITECTURE.md).

## Retos y cómo los resolvimos

- **Sacar JSON confiable de un modelo generativo, bajo el reloj de un hackathon.** Resuelto con un prompt que incluye la forma exacta del JSON, un ejemplo completo, y una instrucción explícita de "nada de markdown, nada de texto fuera del JSON" — no es infalible al 100%, pero es el nivel de robustez razonable para un MVP de sprint.
- **Detectar campos en HTML de gobierno real, que suele ser desordenado.** Resuelto con una cascada de heurísticas de accesibilidad (label, aria, texto cercano) en vez de depender de `id`s bien nombrados.
- **Mantener el demo confiable con el wifi del venue.** Resuelto con dos mockups estáticos (`demo/`) que replican CFE e IMSS sin CAPTCHA ni dependencias externas, combinados con el modo Ollama local — el demo en vivo no depende de que ningún sitio externo esté disponible ese día.

## Impacto real y ética

Este proyecto mantiene deliberadamente a un humano en el ciclo para cualquier acción irreversible: nunca envía ni paga automáticamente, y exige confirmación hablada explícita para todo campo sensible. Nunca guarda datos de pago o bancarios. No pretende reemplazar los canales oficiales de gobierno ni al personal de ventanilla — es un puente de accesibilidad hacia esos mismos canales, no un sustituto de ellos ni de la asesoría humana cuando un trámite se complica.

## Qué sigue

Como dirección de estiramiento, exploraríamos reconocimiento de voz en lenguas indígenas de México (náhuatl, maya, entre otras), retomando la idea original del equipo, "Voces Vitales", como siguiente paso natural de esta misma filosofía de inclusión lingüística.

## Equipo y agradecimientos

*(Espacio para que el equipo complete: nombres, roles, agradecimientos a GDG CDMX y organizadores del hackathon.)*
