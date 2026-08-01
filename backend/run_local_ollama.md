# Correr el backend localmente con Ollama (RECOMENDADO para el demo)

Esta es la forma **recomendada** de correr el backend de "Trámite Hablado"
durante el hackathon. Todo corre en tu propia laptop, no se necesita GPU,
no se necesita internet mientras Gemma esta pensando, y ningun dato de la
persona sale de la maquina. Esto tambien la hace mas confiable que depender
del wifi del venue (nada de tuneles como ngrok que se pueden caer).

## 1. Instalar Ollama

Descarga e instala Ollama para tu sistema operativo desde:

https://ollama.com/download

En Windows, corre el instalador y sigue los pasos. Al terminar, Ollama
queda corriendo como servicio local en `http://localhost:11434`.

Verifica que quedo instalado abriendo una terminal y corriendo:

```bash
ollama --version
```

## 2. Descargar (pull) un modelo Gemma

Descarga el modelo Gemma que vayas a usar. El nombre exacto del tag puede
variar segun lo que este disponible en el momento del hackathon; como punto
de partida prueba:

```bash
ollama pull gemma3:4b
```

Si ese tag no existe cuando lo intentes, busca en https://ollama.com/library
el nombre de tag vigente para Gemma (ej. otra variante `gemma3:*`) y usa ese
en su lugar.

Puedes probar que el modelo responde con:

```bash
ollama run gemma3:4b "Hola, ¿como estas?"
```

## 3. Configurar el archivo `.env`

Dentro de la carpeta `backend/`, copia el archivo de ejemplo:

```bash
cp .env.example .env
```

Y confirma que tenga (ajusta `OLLAMA_MODEL` si usaste otro tag):

```
GEMMA_BACKEND=ollama
OLLAMA_MODEL=gemma3:4b
OLLAMA_HOST=http://localhost:11434
PORT=8000
```

## 4. Instalar dependencias de Python

Dentro de `backend/`, crea un entorno virtual (opcional pero recomendado) e
instala las dependencias:

```bash
pip install -r requirements.txt
```

No hace falta instalar los extras de `transformers`/`torch`/`kagglehub` para
este modo: solo se usan si corres el backend en modo `transformers` (ver
`colab_setup.md`).

## 5. Levantar el servidor

Con Ollama corriendo en segundo plano (se queda corriendo despues de
instalarlo), levanta el backend:

```bash
uvicorn server:app --reload --port 8000
```

Deberias ver el servidor arrancar en `http://localhost:8000`.

## 6. Probar que todo funciona

En otra terminal:

```bash
curl http://localhost:8000/salud
```

Deberia responder algo como:

```json
{"status": "ok", "modelo": "gemma3:4b", "backend": "ollama"}
```

La primera vez que la extensión (o tú) llame a `/transcribir`, el backend
descarga automáticamente el modelo local de Whisper (definido por
`WHISPER_MODEL_SIZE` en `.env`, "small" por defecto — mejor precision que
"base" con voz acentuada/con ruido, a costa de unos segundos mas por clip)
desde Hugging Face —
puede tardar uno o dos minutos la primera vez; después queda en caché y
arranca rápido. Puedes probarlo así:

```bash
curl -X POST http://localhost:8000/transcribir -F "audio=@ruta/a/un/audio.wav"
```

Debería responder algo como:

```json
{"texto": "lo que se dijo en el audio"}
```

Y para probar el endpoint principal:

```bash
curl -X POST http://localhost:8000/procesar_tramite \
  -H "Content-Type: application/json" \
  -d '{
    "texto_usuario": "me llamo Juan Perez y vivo en la calle Reforma numero 42",
    "pagina": {
      "titulo": "Alta de servicio",
      "url": "https://ejemplo.gob.mx/alta",
      "campos": [
        {"id": "nombre", "tipo": "text", "etiqueta": "Nombre completo", "placeholder": null, "valor_actual": "", "requerido": true, "sensible": false},
        {"id": "domicilio", "tipo": "text", "etiqueta": "Domicilio", "placeholder": null, "valor_actual": "", "requerido": true, "sensible": false}
      ]
    },
    "perfil_usuario": {},
    "nivel_explicacion": "simple",
    "modo": "formulario"
  }'
```

## 7. Configurar la extension de Chrome

En el popup/configuracion de la extension, apunta `API_URL` a:

```
http://localhost:8000
```

## Notas para el demo

- Si el servidor tarda mucho en la primera peticion, es normal: Ollama
  puede tardar unos segundos en cargar el modelo en memoria la primera vez.
- Si algo falla (Ollama no esta corriendo, el modelo no responde JSON
  valido, etc.), el backend NUNCA truena con error 500: siempre regresa una
  respuesta valida pidiendole a la persona que repita lo que dijo.
- Si necesitas cambiar de maquina justo antes del demo, repite los pasos 1-3
  ahi mismo; no depende de ninguna cuenta ni credencial externa.
