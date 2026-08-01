# Arquitectura — Trámite Hablado

> Documento técnico de arquitectura para el hackathon **Build with Gemma** (GDG CDMX, 31 jul – 1 ago 2026).
> Este es un MVP de hackathon: prioriza demostrar el flujo completo end-to-end de forma confiable, no cobertura exhaustiva de casos o dureza de producción.

## Resumen en una frase

Una extensión de Chrome (Manifest V3) captura voz en español coloquial mexicano, la manda junto con una descripción del formulario que está en pantalla a un backend local que usa **Gemma 4** para traducir esa intención humana en un JSON estructurado de "qué llenar y qué preguntar", y la extensión llena el DOM real, lee la respuesta en voz alta y **nunca envía nada sensible sin confirmación explícita hablada**.

## Diagrama de componentes

```mermaid
flowchart TB
    subgraph Navegador["Navegador (extensión Chrome, Manifest V3)"]
        MIC["🎤 Botón flotante (Shadow DOM)\npresione-para-hablar: graba audio\ncon MediaRecorder\nlib/voice.js"]
        SCAN["🔍 Escáner de DOM\nlabels / aria / placeholder /\ntexto cercano heurístico\nlib/dom-scanner.js"]
        STATUS["♿ Región aria-live\n(estado hablado/visual)"]
        PROFILE["🔐 Perfil de voz local\nAES-GCM (WebCrypto)\nnunca se transmite\nlib/storage.js"]
        TTS["🔊 Síntesis de voz\n(Web Speech API, TTS es-MX,\nesto sí es local del navegador)"]
        FILL["✍️ Relleno del DOM real"]
        GATE{"🛑 Compuerta de\nconfirmación sensible"}
    end

    subgraph Backend["Backend local (FastAPI)"]
        STT["POST /transcribir\nWhisper local (faster-whisper)\n✅ reemplaza al STT en la nube\nde Chrome, no confiable"]
        API["POST /procesar_tramite"]
        PROMPT["Prompt engineering\n(prompts.py)\nformal, empatía, JSON estricto + reglas"]
        subgraph Modelo["Gemma 4 — dos backends intercambiables"]
            OLLAMA["Ollama (local)\n✅ RECOMENDADO\nsin datos en la nube"]
            TRANSFORMERS["transformers + kagglehub\nen Colab (T4 GPU) + ngrok\nfallback sin GPU local"]
        end
    end

    USUARIO(["Persona usuaria\nhabla en español coloquial"]) --> MIC
    MIC -->|"clip de audio\n(webm/opus)"| STT
    STT -->|texto transcrito| API
    SCAN -->|"pagina.campos[]"| API
    PROFILE -.->|"perfil_usuario\n(sin datos de pago)"| API

    API --> PROMPT --> OLLAMA
    PROMPT -.->|alternativa| TRANSFORMERS

    OLLAMA -->|JSON estructurado| API
    TRANSFORMERS -.-> API
    API -->|"respuesta JSON"| FILL
    API --> STATUS
    FILL --> GATE
    GATE -->|"campo sensible:\nrequiere 'sí, confirmo' hablado"| TTS
    GATE -->|"campo no sensible: continúa"| TTS
    TTS -->|"respuesta_voz /\nresumen_lectura"| USUARIO
    USUARIO -->|"confirmación hablada\n(nueva grabación)"| MIC

    GATE -.->|"❌ la extensión NUNCA\nhace clic en Enviar/Pagar"| SUBMIT["Botón Enviar / Pagar\n(la persona lo hace,\nno el bot)"]

    style GATE fill:#7a2e2e,stroke:#e0a0a0,color:#fff
    style OLLAMA fill:#1f5c3f,stroke:#8fd9b6,color:#fff
    style STT fill:#1f5c3f,stroke:#8fd9b6,color:#fff
    style SUBMIT fill:#5c4a1f,stroke:#e0c98f,color:#fff
```

## Componentes y responsabilidades

### 1. Content script (`extension/`)

Inyectado en cualquier página (portales reales de CFE/IMSS/SAT, o los mockups de `demo/`). Responsabilidades:

- **Botón de micrófono flotante**: UI mínima e inyectada, no depende de que el sitio de gobierno coopere con nada.
- **Región `aria-live`**: todo cambio de estado (escuchando, procesando, pregunta pendiente, confirmación requerida, listo) se anuncia también de forma accesible para lectores de pantalla, no solo por voz — es el corazón del enfoque "Zero-UI".
- **Captura STT** (`lib/voice.js`): modelo "presione para hablar" — graba audio con `MediaRecorder` (no usa el `SpeechRecognition` nativo del navegador, que depende de un servicio de Google no documentado, sin garantía de disponibilidad y con errores de red frecuentes) y lo manda al backend LOCAL (`POST /transcribir`) para transcribirlo con Whisper. El audio nunca sale de la red local del usuario.
- **Síntesis TTS** (`lib/voice.js`): usa `speechSynthesis` nativo en `es-MX` para leer `respuesta_voz` y `resumen_lectura`.
- **Escáner de DOM** (`lib/dom-scanner.js`): recorre `input`/`textarea`/`select` visibles y resuelve una etiqueta legible por humano probando, en orden: `label[for]` → `aria-label` → `aria-labelledby` → label envolvente → `placeholder` → texto del nodo anterior más cercano → `name`/`id`. Esto es deliberado: los sitios de gobierno reales rara vez tienen `id`s limpios o semánticos, así que apoyarse solo en `id` habría hecho el sistema frágil ante cualquier portal fuera del demo. También marca campos como `sensible` si su id/etiqueta/placeholder/autocomplete contiene palabras como `monto`, `pago`, `cuenta`, `clabe`, `tarjeta`, `cvv`, `nip`, `contraseña`.
- **Perfil de voz local** (`lib/storage.js`): guarda datos reutilizables (nombre, apellido, teléfono, correo, CURP) cifrados en reposo con AES-GCM 256 vía WebCrypto, con una clave simétrica generada una vez y almacenada localmente — **la clave y el perfil cifrado nunca salen del dispositivo**. Tiene una lista negra de defensa en profundidad (`esCampoProhibido`) que bloquea guardar cualquier campo que suene a dato de pago/banco, incluso si quien llama a la función se equivocó y no lo filtró antes.
- **Relleno del DOM**: aplica `campos_a_llenar` del JSON de respuesta a los elementos reales de la página.
- **Compuerta de confirmación**: ver estado "asking-for-missing-field / confirming-sensitive-action" más abajo. **La extensión nunca hace clic en botones de "Enviar" o "Pagar" — eso solo lo hace la persona, con su propio clic.**

### 2. Backend local (`backend/`)

Un servidor FastAPI cuyo único trabajo es hacer *prompt engineering* confiable sobre Gemma 4: convertir "lo que la persona dijo, en su español de la calle" + "qué pide la página" en un JSON estructurado y accionable. No tiene lógica de negocio de gobierno — es un traductor coloquial-a-burocrático.

- **`prompts.py`**: construye el system prompt en el formato de chat de Gemma (`<start_of_turn>user ... <end_of_turn>\n<start_of_turn>model\n`). Ahí vive toda la personalidad ("Trámite Hablado", formal — trato de "usted", sin apodos —, cálido, paciente, nunca condescendiente), las reglas de comprensión de español coloquial/regional del USUARIO (la formalidad aplica solo a cómo habla el asistente), la regla de seguridad de campos sensibles, el modo de confirmación estricta, y el formato de salida JSON obligatorio — ver contrato más abajo.
- **`POST /transcribir`**: recibe un clip de audio (`multipart/form-data`) y lo transcribe con Whisper local (`faster-whisper`, modelo configurable via `WHISPER_MODEL_SIZE`, "small" por defecto — mejor precision que "base" con voz acentuada/con ruido de fondo, a costa de unos segundos mas por clip en CPU). Devuelve `{"texto": "..."}`. Es el reemplazo directo del STT nativo del navegador.
- **`POST /procesar_tramite`**: el endpoint principal, descrito abajo.
- **Dos backends de modelo intercambiables** (mismo contrato de API, el equipo elige uno en config):
  - **`ollama` (recomendado)**: Gemma 4 corriendo localmente vía [Ollama](https://ollama.com). Ningún dato personal o gubernamental sale de la máquina del usuario — es la opción "privacy-first" y la que este proyecto recomienda por defecto para el caso de uso real.
  - **`transformers`**: Gemma 4 vía Colab + `kagglehub` + GPU T4 gratuita + túnel `ngrok`, como alternativa para equipos/usuarios sin hardware local suficiente. Útil para demo o desarrollo, pero implica que el texto sale hacia un notebook de Colab — por eso no es el modo recomendado para datos reales.

### 3. Los mockups (`demo/`)

Dos portales de gobierno estáticos (pago de recibo CFE, cita IMSS) servidos localmente. Existen porque los sitios reales de gobierno tienen CAPTCHA, cambian de estructura sin aviso y no se puede depender de ellos para un demo en vivo de 3 minutos en el wifi del venue. El escáner de DOM funciona igual sobre estos mockups que sobre un sitio real, porque usa las mismas heurísticas genéricas — eso es justamente lo que se está demostrando.

## Contrato de API

### Request — `POST /procesar_tramite`

```json
{
  "texto_usuario": "me llamo Carmelita Ruiz, mi domicilio es calle Reforma 42",
  "pagina": {
    "titulo": "CFE - Pago de recibo",
    "url": "https://demo.local/cfe-pago.html",
    "campos": [
      {
        "id": "nombre",
        "tipo": "text",
        "etiqueta": "Nombre completo",
        "placeholder": "Ej. Juan Pérez",
        "valor_actual": "",
        "requerido": true,
        "sensible": false
      },
      {
        "id": "monto_pago",
        "tipo": "text",
        "etiqueta": "Monto a pagar",
        "placeholder": null,
        "valor_actual": "",
        "requerido": true,
        "sensible": true
      }
    ]
  },
  "perfil_usuario": { "nombre": "Carmelita Ruiz", "curp": "..." },
  "nivel_explicacion": "simple",
  "modo": "formulario"
}
```

`modo` es `"formulario"` para un turno de conversación regular, o `"confirmacion"` cuando `texto_usuario` es la respuesta de la persona a una pregunta de confirmación pendiente (ver máquina de estados).

### Response

```json
{
  "campos_a_llenar": { "nombre": "Carmelita Ruiz" },
  "respuesta_voz": "Listo, ya registré su nombre. ¿Cuál es su domicilio?",
  "requiere_confirmacion": false,
  "campos_sensibles_tocados": [],
  "pregunta_pendiente": "domicilio",
  "resumen_lectura": null,
  "listo_para_enviar": false
}
```

Cuando se toca un campo sensible (p. ej. `monto_pago`), la respuesta cambia de forma:

```json
{
  "campos_a_llenar": { "monto_pago": "850" },
  "respuesta_voz": "Va a pagar 850 pesos de su recibo CFE. Antes de continuar, ¿me confirma que esto es correcto?",
  "requiere_confirmacion": true,
  "campos_sensibles_tocados": ["monto_pago"],
  "pregunta_pendiente": null,
  "resumen_lectura": "Vas a pagar 850 pesos a nombre de Carmelita Ruiz, referencia terminación 42. ¿Confirmas que todo esto es correcto?",
  "listo_para_enviar": false
}
```

`listo_para_enviar` solo puede pasar a `true` en un turno posterior con `modo: "confirmacion"`, y solo si la persona respondió con una afirmación clara e inequívoca (`"sí"`, `"confirmo"`, `"correcto"`, `"autorizo"`). Cualquier otra cosa — duda, silencio, "no sé", "espera" — se trata como **no confirmado**.

## Máquina de estados de seguridad y confirmación

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> listening: usuario toca el micrófono
    listening --> processing: STT produce transcripción final
    processing --> asking_for_missing_field: falta un campo requerido
    processing --> confirming_sensitive_action: requiere_confirmacion = true
    processing --> filled: no faltan campos y no hay campos sensibles nuevos

    asking_for_missing_field --> listening: la persona responde (nuevo turno, modo=formulario)

    confirming_sensitive_action --> listening: modo=confirmacion, respuesta NO es afirmación clara\n(listo_para_enviar sigue en false)
    confirming_sensitive_action --> filled: modo=confirmacion, respuesta ES afirmación clara\n(listo_para_enviar puede ser true)

    filled --> idle: TTS termina de leer la respuesta
    filled --> [*]: la persona hace clic en Enviar/Pagar\n(acción humana, NUNCA automática)
```

Puntos clave de esta máquina:

- **Nunca hay una transición automática hacia "enviado".** El estado final `filled` solo dispara la lectura en voz alta del resumen; el clic real en el botón de envío del sitio queda siempre en manos de la persona.
- **Un campo sensible fuerza siempre un ciclo extra de confirmación**, incluso si la persona ya dijo el dato con toda claridad. Esto es intencional: es más lento, y es la salvaguarda central del proyecto contra fraude y error, priorizada explícitamente sobre la velocidad.
- **Una pregunta a la vez.** Si faltan varios campos, Gemma 4 debe preguntar por uno solo (el más importante primero) en vez de soltar una lista — reduce la carga cognitiva para alguien con baja alfabetización digital.

## Diseño de privacidad — qué se guarda, qué se transmite, qué se excluye

| Dato | ¿Dónde vive? | ¿Se transmite? |
|---|---|---|
| Audio de voz crudo | Nunca se guarda en disco; se graba en memoria y se envía una sola vez al backend LOCAL para transcribirse con Whisper, luego se descarta | Solo hacia el backend local (`POST /transcribir`) en la misma máquina/red del usuario — nunca a un servicio de terceros |
| Perfil (nombre, apellido, teléfono, correo, CURP) | `chrome.storage.local`, cifrado AES-GCM con clave generada en el dispositivo | Se envía como `perfil_usuario` al backend **local** en cada petición, pero nunca sale de la red local/máquina del usuario en el modo `ollama` |
| Datos de pago/banco (monto, cuenta, CLABE, tarjeta, CVV, NIP, contraseñas) | **Nunca se guardan** — bloqueados explícitamente por lista negra en `storage.js`, tanto en el punto de guardado como en el filtrado de perfil | Solo transitan en memoria durante la petición en curso; jamás se persisten en el perfil de voz |
| Transcripción de la petición en curso | En memoria del backend durante el procesamiento | Se envía a Gemma 4 vía Ollama (local) o vía Colab/ngrok (fallback, sale de la máquina) |
| Clave de cifrado del perfil | `chrome.storage.local`, nunca se exporta ni se transmite | No |

El modo `ollama` es la opción recomendada precisamente porque, con él, ningún dato personal ni gubernamental tiene que salir de la computadora de la persona usuaria en ningún punto del flujo — una historia de confianza real para una población que suele ser blanco de fraude y que tiene razones legítimas para desconfiar de "dar sus datos" a una extensión desconocida.
