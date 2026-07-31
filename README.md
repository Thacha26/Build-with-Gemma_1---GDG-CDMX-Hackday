# Tramite hablado — Trámites por voz, con Gemma 4

**Hackathon:** [Build with Gemma — GDG CDMX Hackday](https://gdg.community.dev/events/details/google-gdg-cdmx-presents-build-with-gemma-gdg-cdmx-hackday/)
**Categoría:** Equidad e inclusión digitales
**Modelo:** Gemma 4 (único motor de IA del proyecto)

## El problema

Millones de personas en México quedan fuera de los trámites digitales del gobierno (CFE, IMSS, SAT, gob.mx) no por falta de ganas, sino por una doble barrera: **la brecha digital** (formularios complejos, letra chica, procesos pensados para gente que ya sabe navegar la web) y **la barrera del lenguaje** (la web habla en burocratés, la gente habla en español coloquial y regional). Esa marginación golpea más fuerte a personas mayores, personas con baja alfabetización o que no saben leer/escribir bien, y personas con discapacidad visual.

## La solución

**Tramite hablado** es una extensión de Chrome que convierte cualquier portal de trámites en una conversación de voz. La persona presiona un botón (o usa el atajo de teclado `Alt+Shift+C`) y simplemente habla como le hablaría a un vecino: *"Oye, quiero pagar la luz de mi cantón, soy Juan Pérez"*. Gemma 4 entiende la intención, mapea los datos a los campos del formulario, y la extensión los llena sola mientras le responde por voz.

No es solo un "autofill por voz". El proyecto se diseñó alrededor de seis diferenciadores pensados específicamente para el usuario más vulnerable:

1. **Privacidad por diseño** — Gemma 4 puede correr 100% local (Ollama), sin nube ni conexión a internet: los datos de un trámite de gobierno nunca tienen que salir del dispositivo del usuario.
2. **Zero-UI real, no solo autofill** — un modo narrador lee la página en voz alta y en lenguaje simple *antes* de que la persona empiece a hablar, pensado para usuarios ciegos o que no saben leer.
3. **Barrera anti-fraude / anti-error** — cualquier campo sensible (montos, cuentas, tarjetas) exige una lectura completa en voz alta y una confirmación explícita hablada antes de considerarse listo. La extensión **nunca** hace clic en un botón de enviar/pagar por sí sola.
4. **Niveles de explicación adaptativos** — Gemma 4 ajusta su forma de hablar (simple / estándar / detallado) según qué tan familiarizada esté la persona con estos trámites.
5. **Perfil de voz local y reutilizable** — datos como nombre o CURP se guardan cifrados en el propio dispositivo (nunca los de pago) para no repetirlos en cada trámite.
6. **Detección de campos generalizada** — usa `<label>`, `aria-label` y texto cercano (no solo `id`), para funcionar en distintos portales de gobierno, no solo en uno.

## Estructura del repo

```
extension/   Extensión de Chrome (Manifest V3): captura de voz, lectura de la página,
             llenado de formularios, perfil cifrado local.
backend/     Servidor FastAPI que integra Gemma 4 (local vía Ollama o Colab vía
             kagglehub/transformers) como traductor coloquial-a-trámite.
demo/        Mockups estáticos de CFE e IMSS para hacer el demo en vivo sin depender
             de sitios reales (CAPTCHAs, wifi del venue, etc.).
docs/        Arquitectura, guion de pitch, borrador del artículo de Kaggle y FAQ
             para jueces.
```

## Cómo probarlo

1. **Levanta el backend** (elige una opción — ver detalles en `backend/run_local_ollama.md` o `backend/colab_setup.md`):
   - Local con Ollama (recomendado para el demo, sin GPU ni internet):
     ```
     cd backend
     pip install -r requirements.txt
     ollama pull gemma3:4b   # ajusta al tag de Gemma 4 disponible
     uvicorn server:app --reload --port 8000
     ```
   - O en Google Colab con GPU T4 gratuita (ver `backend/colab_setup.md`).

2. **Carga la extensión** en Chrome:
   - Ve a `chrome://extensions/`, activa "Modo desarrollador".
   - Clic en "Cargar descomprimida" y selecciona la carpeta `extension/`.
   - Abre el popup de la extensión y confirma que `API_URL` apunte a tu backend (por defecto `http://localhost:8000`).

3. **Abre un mockup de demo**:
   - Abre `demo/cfe-mockup.html` o `demo/imss-mockup.html` en Chrome (o sírvelos con `python -m http.server` desde `demo/`).
   - Toca el botón flotante 🎙️ y empieza a hablar.

Ver `demo/README.md` para más detalle.

## Documentación

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — arquitectura técnica, contrato de API, máquina de estados de seguridad.
- [`docs/PITCH.md`](docs/PITCH.md) — guion de demo de 3 minutos para jueces.
- [`docs/KAGGLE_WRITEUP.md`](docs/KAGGLE_WRITEUP.md) — borrador del artículo requerido para la entrega.
- [`docs/FAQ_JUECES.md`](docs/FAQ_JUECES.md) — preguntas anticipadas de jueces y respuestas.

## Nota de alcance

Este proyecto es un MVP construido en el marco de un hackathon de fin de semana ("sprint para experimentar, no código de producción"). Prioriza demostrar la integración con Gemma 4, el diseño centrado en accesibilidad y las barreras de seguridad por encima de la cobertura completa de casos reales de producción.
