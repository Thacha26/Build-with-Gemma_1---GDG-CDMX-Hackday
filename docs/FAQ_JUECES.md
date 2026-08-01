# Preguntas anticipadas de jueces — Trámite Hablado

> Respuestas cortas, honestas y directas para el Q&A después de la demo. Build with Gemma, GDG CDMX, jul–ago 2026.
> Alcance: este es un MVP de fin de semana de hackathon — respondemos con confianza sobre lo que sí construimos, y con la misma honestidad sobre lo que todavía es diseño y no implementación completa.

---

### ¿Por qué no usaron GPT-4, Claude o algún otro modelo, si son más conocidos?

Dos razones, y no son solo "porque las reglas lo piden". Primero, el reto exige explícitamente usar Gemma como el motor de IA central, con integración auténtica y bien demostrada — y eso cumplimos. Segundo, y más importante para el producto en sí: **los pesos abiertos de Gemma son justamente lo que hace posible nuestra historia de privacidad**. Con un modelo abierto podemos correrlo localmente vía Ollama, sin que ningún dato personal o gubernamental tenga que salir hacia la nube de un tercero. Eso no es posible de la misma forma con un modelo cerrado detrás de una API — ahí siempre hay un salto de red hacia afuera. Para una población que es blanco frecuente de fraude, ese "no sale de tu máquina" es una diferencia real, no un detalle técnico.

### ¿Qué pasa si el reconocimiento de voz falla, o la persona no tiene micrófono?

El reconocimiento de voz corre 100% local: la extensión graba el audio con `MediaRecorder` y lo manda a nuestro propio backend, donde Whisper (`faster-whisper`) lo transcribe en la misma máquina — decidimos NO depender del `SpeechRecognition` nativo del navegador porque en la práctica llama a un servicio de Google no documentado ni garantizado, y falla con errores de red con más frecuencia de la que un producto de accesibilidad puede permitirse. Si el permiso de micrófono no está disponible, la extensión lo detecta y lo comunica claramente por la región `aria-live` en vez de fallar en silencio. En el estado actual de MVP no construimos todavía una ruta de captura alterna (por ejemplo, escribir el texto a mano como respaldo) — es una limitación honesta del alcance de un hackathon de un fin de semana, y es de las primeras cosas que agregaríamos después: un campo de texto de respaldo que entra al mismo backend y al mismo contrato de API, sin duplicar lógica.

### ¿Cómo evitan que la extensión llene mal un dato y la persona pague de más o algo incorrecto?

Con dos capas, no una. Primero, el escáner de DOM y el prompt de Gemma 4 marcan como "sensible" cualquier campo relacionado con dinero, cuentas o credenciales. Segundo —y esta es la salvaguarda central del proyecto— **ningún campo sensible se da por llenado sin que la persona escuche un resumen completo en voz alta y responda con una confirmación explícita e inequívoca** ("sí", "confirmo", "correcto", "autorizo"); cualquier duda, silencio o respuesta ambigua se trata como no confirmado, y el sistema no avanza. Además, la extensión **nunca hace clic en Enviar ni en Pagar por su cuenta** — ese acto final siempre lo ejecuta la persona con su propio clic, viendo la pantalla llena. No eliminamos el error humano por completo (nada lo hace), pero sí eliminamos el error *silencioso*: la persona siempre tiene la última palabra, hablada en voz alta, antes de que algo sea irreversible.

### ¿Esto reemplaza al personal de las oficinas de gobierno o a los trámites presenciales?

No, y no es la intención. Trámite Hablado es un puente hacia los canales oficiales que ya existen —CFE, IMSS, SAT—, no un sustituto de ellos ni de la asesoría humana cuando un trámite se complica de verdad. Si un caso requiere criterio humano, documentos especiales, o simplemente la persona prefiere ir en persona, este proyecto no intenta quitar esa opción ni desviar a nadie de ella. Lo que sí busca es que la barrera para usar el canal digital —cuando ya existe y ya es válido— no sea "saber leer burocracia" o "poder ver bien una pantalla", sino simplemente poder platicar en su propio español.

### ¿Qué tan lista está esta herramienta para producción?

Es un MVP de hackathon, construido en el tiempo de un sprint, y lo decimos con la misma franqueza con la que los organizadores enmarcaron el reto: esto prioriza demostrar funcionalidad central, creatividad e impacto real, no ser código listo para producción. Cosas como manejo robusto de errores de red, cobertura amplia de portales reales de gobierno, pruebas de accesibilidad con usuarios reales, y un respaldo de captura sin voz, son trabajo pendiente y honesto, no algo que estemos ocultando.
