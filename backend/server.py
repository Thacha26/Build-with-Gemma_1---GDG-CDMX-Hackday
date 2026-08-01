"""Backend de "Trámite Hablado": traductor coloquial-a-tramite con Gemma 4.

Expone tres endpoints consumidos por la extension de Chrome:
  - GET  /salud             -> estado del backend y modelo cargado.
  - POST /transcribir       -> recibe un clip de audio grabado en el
                                navegador y lo transcribe LOCALMENTE con
                                Whisper (reemplaza al webkitSpeechRecognition
                                de Chrome, que depende de un servicio de
                                Google no documentado y poco confiable).
  - POST /procesar_tramite  -> interpreta lo que dijo la persona y devuelve
                                que campos llenar, que decir en voz alta y
                                si hace falta confirmar algo sensible.

Soporta dos backends de inferencia intercambiables via la variable de
entorno GEMMA_BACKEND:
  - "ollama"       (por defecto): usa un servidor Ollama local. 100% privado,
                     no requiere GPU ni internet. Recomendado para el demo.
  - "transformers": carga pesos de Gemma con HuggingFace transformers +
                     torch (pensado para un notebook de Colab con GPU T4).

El endpoint NUNCA debe regresar 500 ni HTML de error al front: cualquier
falla de generacion o de parseo de JSON cae en una respuesta segura por
defecto.
"""

from __future__ import annotations

import json
import logging
import os
import re
import tempfile
from typing import Any, Optional

import requests
from dotenv import load_dotenv
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, field_validator

from prompts import build_system_prompt

load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("tramite_hablado")

# ---------------------------------------------------------------------------
# Configuracion via entorno
# ---------------------------------------------------------------------------

GEMMA_BACKEND = os.getenv("GEMMA_BACKEND", "ollama").strip().lower()

# Placeholder: el tag exacto de Gemma 4 en Ollama puede variar segun lo que
# el equipo haya publicado/probado. Ajustar en .env si hace falta, ej.:
#   ollama pull gemma3:4b
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "gemma3:4b")
OLLAMA_HOST = os.getenv("OLLAMA_HOST", "http://localhost:11434")

# Pensado para llenarse con la ruta local que deja
# kagglehub.model_download("google/gemma-4/transformers/4b-it") en Colab.
GEMMA_MODEL_PATH = os.getenv("GEMMA_MODEL_PATH", "")

PORT = int(os.getenv("PORT", "8000"))

# "small" da bastante mejor precision que "base" con voz acentuada/con ruido
# de fondo (el escenario real de un tramite hablado) y en CPU con int8 sigue
# siendo utilizable para clips cortos (unos segundos mas de latencia por
# transcripcion, no minutos); si el equipo demuestra en una laptop muy
# limitada que "small" se siente lento, se puede bajar a "base" o "tiny" via
# WHISPER_MODEL_SIZE sin tocar codigo.
WHISPER_MODEL_SIZE = os.getenv("WHISPER_MODEL_SIZE", "small")
WHISPER_DEVICE = os.getenv("WHISPER_DEVICE", "cpu")
WHISPER_COMPUTE_TYPE = os.getenv("WHISPER_COMPUTE_TYPE", "int8")
WHISPER_IDIOMA = os.getenv("WHISPER_IDIOMA", "es")


# ---------------------------------------------------------------------------
# Modelos pydantic (request / response)
# ---------------------------------------------------------------------------


class AyudaDisponible(BaseModel):
    """Enlace/boton cercano a un campo que ofrece una via alterna cuando la
    persona no conoce/tiene el dato pedido (ej. "¿No conoces tu CURP?")."""

    texto: str
    id: str


class OpcionCampo(BaseModel):
    """Una <option> real de un <select> (ej. mes de nacimiento, entidad,
    sexo). `valor` es el value EXACTO que hay que poner en
    campos_a_llenar - casi nunca es lo que la persona diria en voz alta
    (ej. la pagina pide "3", la persona dice "marzo")."""

    valor: str
    texto: str


class Campo(BaseModel):
    id: str
    tipo: str
    etiqueta: str
    placeholder: Optional[str] = None
    valor_actual: str = ""
    requerido: bool = False
    sensible: bool = False
    ayuda_disponible: Optional[AyudaDisponible] = None
    # Nombre de la seccion/parte del formulario a la que pertenece este
    # campo (ej. "Datos personales", "Domicilio"), detectada por el
    # escaner via encabezados/legend cercanos. None si no se detecto
    # ninguna (formulario simple de una sola parte).
    seccion: Optional[str] = None
    # Solo para tipo "select": las opciones reales disponibles. None para
    # cualquier otro tipo de campo.
    opciones: Optional[list[OpcionCampo]] = None


class Pagina(BaseModel):
    titulo: str = ""
    url: str = ""
    campos: list[Campo] = Field(default_factory=list)


class ProcesarTramiteRequest(BaseModel):
    texto_usuario: str
    pagina: Pagina
    perfil_usuario: dict[str, Any] = Field(default_factory=dict)
    nivel_explicacion: str = "estandar"
    modo: str = "formulario"

    @field_validator("perfil_usuario", mode="before")
    @classmethod
    def _normalizar_perfil_usuario(cls, v: Any) -> dict[str, Any]:
        # storage.obtenerPerfil() en la extension devuelve `null` (no `{}`)
        # cuando todavia no hay un perfil guardado - el caso normal para
        # cualquier persona nueva. Sin esto, Pydantic rechaza la peticion
        # completa con un 422 ANTES de que el endpoint siquiera se ejecute,
        # asi que nunca aparece en los logs propios - parece que la
        # peticion nunca llego, cuando en realidad si llego y fue
        # rechazada por el framework.
        return v or {}


class AccionSugerida(BaseModel):
    """Accion NO destructiva que Gemma propone ejecutar en la pagina (ej.
    abrir un enlace de ayuda). NUNCA se usa para enviar/pagar/confirmar -
    esas siguen exigiendo el clic manual de la persona, sin excepcion."""

    tipo: str
    ayuda_id: str


class ProcesarTramiteResponse(BaseModel):
    campos_a_llenar: dict[str, str] = Field(default_factory=dict)
    respuesta_voz: str
    requiere_confirmacion: bool = False
    campos_sensibles_tocados: list[str] = Field(default_factory=list)
    pregunta_pendiente: Optional[str] = None
    resumen_lectura: Optional[str] = None
    listo_para_enviar: bool = False
    accion_sugerida: Optional[AccionSugerida] = None


def _respuesta_segura_por_defecto() -> ProcesarTramiteResponse:
    """Respuesta de respaldo cuando el modelo falla o su salida es invalida."""

    return ProcesarTramiteResponse(
        campos_a_llenar={},
        respuesta_voz=(
            "Perdon, no logre entender bien eso. ¿Me lo podria repetir, "
            "por favor?"
        ),
        requiere_confirmacion=False,
        campos_sensibles_tocados=[],
        pregunta_pendiente=None,
        resumen_lectura=None,
        listo_para_enviar=False,
        accion_sugerida=None,
    )


# ---------------------------------------------------------------------------
# Backends de inferencia (cargados de forma perezosa y cacheados en modulo)
# ---------------------------------------------------------------------------

_transformers_state: dict[str, Any] = {"model": None, "tokenizer": None}
_whisper_state: dict[str, Any] = {"modelo": None}


def _cargar_whisper():
    """Carga (una sola vez) el modelo local de transcripcion Whisper."""

    if _whisper_state["modelo"] is not None:
        return _whisper_state["modelo"]

    # Import perezoso: faster-whisper/ctranslate2 son pesados y solo se
    # necesitan para transcribir, no para /procesar_tramite.
    from faster_whisper import WhisperModel

    logger.info(
        "Cargando modelo Whisper '%s' (device=%s, compute_type=%s)...",
        WHISPER_MODEL_SIZE,
        WHISPER_DEVICE,
        WHISPER_COMPUTE_TYPE,
    )
    modelo = WhisperModel(
        WHISPER_MODEL_SIZE,
        device=WHISPER_DEVICE,
        compute_type=WHISPER_COMPUTE_TYPE,
    )
    _whisper_state["modelo"] = modelo
    logger.info("Modelo Whisper cargado.")
    return modelo


# Firma clasica de la alucinacion por repeticion de Whisper: una frase corta
# (1 a 6 palabras) que se repite 3 o mas veces seguidas. No es un dedup
# general de NLP, solo atrapa ese patron especifico.
_PATRON_REPETICION = re.compile(
    r"\b((?:[\w]+\s+){0,5}[\w]+)\b(?:\s+\1\b){2,}",
    re.IGNORECASE | re.UNICODE,
)


def _colapsar_repeticiones(texto: str) -> str:
    """Red de seguridad (defensa en profundidad) ademas del tuning de
    ``transcribe()``: si a pesar de todo el modelo alucino repitiendo la
    misma frase corta 3+ veces seguidas, la colapsamos a una sola aparicion
    y dejamos un warning en el log para poder ver que tan seguido pasa
    durante el demo.
    """

    def _reemplazar(match: "re.Match[str]") -> str:
        return match.group(1)

    texto_colapsado, n_reemplazos = _PATRON_REPETICION.subn(_reemplazar, texto)
    if n_reemplazos:
        logger.warning(
            "Se detecto y colapso una posible alucinacion por repeticion "
            "en la transcripcion (%d ocurrencia(s)). Texto original: %r",
            n_reemplazos,
            texto,
        )
    return texto_colapsado.strip()


def _transcribir_audio(datos_audio: bytes, sufijo: str) -> str:
    """Transcribe un clip de audio corto a texto en espanol, 100% local."""

    modelo = _cargar_whisper()

    # faster-whisper/av necesitan un archivo real (no solo bytes en memoria)
    # para poder detectar el contenedor (webm/ogg/wav) y decodificarlo.
    with tempfile.NamedTemporaryFile(suffix=sufijo, delete=False) as archivo_temporal:
        archivo_temporal.write(datos_audio)
        ruta_temporal = archivo_temporal.name

    try:
        segmentos, _info = modelo.transcribe(
            ruta_temporal,
            language=WHISPER_IDIOMA,
            # Busqueda mas amplia que el default (5): ayuda con acentos
            # regionales y audio no perfecto, a costa de un poco mas de
            # tiempo. A temperatura 0 (la que se usa primero) esto SOLO
            # puede ayudar a la precision, nunca la empeora.
            beam_size=8,
            # Sesga la transcripcion hacia el vocabulario esperado en este
            # dominio (tramites de gobierno mexicanos), para que palabras
            # como "CURP" o "domicilio" no se confundan con otras que
            # suenan parecido.
            initial_prompt=(
                "Tramite de gobierno mexicano por voz. Vocabulario: CURP, "
                "RFC, domicilio, nombre completo, apellido materno, fecha "
                "de nacimiento, numero de servicio, correo electronico, "
                "si acepto, no lo se."
            ),
            vad_filter=True,
            # 700ms de silencio para considerarlo una pausa real (no el
            # default de 2000ms, pensado para audio largo) - pero sin
            # bajarlo mas, para no arriesgarse a cortar el arranque o el
            # final de una palabra real en una pausa corta.
            vad_parameters=dict(min_silence_duration_ms=700),
            # LA causa mas comun de que Whisper entre en un loop repitiendo
            # la misma frase: por defecto, cada segmento se condiciona en el
            # texto que el propio modelo genero para el segmento anterior,
            # asi que si ese texto ya iba mal (audio ruidoso/silencioso) el
            # error se retroalimenta y se repite en cascada. Cada grabacion
            # nuestra es una sola instruccion corta e independiente: no hay
            # ningun "texto previo" real que valga la pena condicionar.
            condition_on_previous_text=False,
            # Prohibe a nivel de decodificacion repetir la misma secuencia
            # de 3 palabras (defensa adicional a la de arriba, y anterior a
            # el post-proceso de _colapsar_repeticiones). A diferencia de
            # los umbrales de confianza de abajo, esto NO dispara un
            # reintento con mas temperatura, asi que no le cuesta precision
            # al resto de la transcripcion.
            no_repeat_ngram_size=3,
            # OJO: a proposito NO se endurecen compression_ratio_threshold
            # ni log_prob_threshold por debajo de los defaults de
            # faster-whisper. Se probo mas estricto antes para atacar la
            # repeticion, pero eso hace que el modelo rechace mas seguido
            # su primer intento (temperatura 0, el mas preciso) y reintente
            # con temperaturas mas altas - que son MAS aleatorias y es
            # probable que sean la causa real de que "cambie palabras por
            # otras". Las defensas de arriba (condition_on_previous_text,
            # no_repeat_ngram_size) ya atacan la repeticion sin ese costo.
            word_timestamps=True,
            hallucination_silence_threshold=2.0,
        )
        texto = " ".join(segmento.text.strip() for segmento in segmentos).strip()
        logger.info(
            "Transcripcion cruda de Whisper: %d caracteres. Preview: %r",
            len(texto),
            texto[:160],
        )
        return _colapsar_repeticiones(texto)
    finally:
        try:
            os.remove(ruta_temporal)
        except OSError:
            pass


def _ollama_generar(prompt: str) -> str:
    """Llama al servidor Ollama local (/api/generate) y regresa el texto crudo."""

    url = f"{OLLAMA_HOST}/api/generate"
    payload = {
        "model": OLLAMA_MODEL,
        "prompt": prompt,
        "stream": False,
        # CRITICO: Gemma 4 trae un modo de "razonamiento" (thinking) que
        # Ollama activa por defecto para modelos que lo soportan. Esos
        # tokens de razonamiento salen del mismo presupuesto que
        # num_predict pero NO aparecen en el campo "response" - con un
        # prompt largo (el system prompt completo ronda 3000+ tokens), el
        # modelo a veces gasta TODO el presupuesto "pensando" y nunca
        # llega a escribir el JSON, lo que se ve identico a que el modelo
        # no respondio nada. Lo desactivamos porque no lo necesitamos
        # (solo queremos una extraccion de datos directa a JSON, no una
        # cadena de razonamiento) y porque tambien hace la respuesta mas
        # rapida al no gastar tokens en algo que se descarta.
        "think": False,
        "options": {
            "temperature": 0.1,
            # CRITICO: sin esto, Ollama usa su ventana de contexto por
            # defecto (historicamente 2048 tokens). El system prompt por
            # si solo ya ronda los 3000+ tokens (todas las reglas de
            # formalidad, brevedad, secciones, ayuda, etc.), asi que sin
            # num_ctx explicito el prompt puede llenar TODA la ventana y
            # no dejar espacio para que el modelo genere nada - el modelo
            # responde con una cadena vacia, que se ve identico a una
            # falla de "no entendio nada" pero en realidad es que nunca
            # tuvo lugar para escribir.
            "num_ctx": 8192,
            # Limite generoso para la respuesta JSON (nunca deberia
            # necesitar tanto, pero evita truncar a media palabra si el
            # resumen_lectura de un turno de confirmacion sale largo).
            "num_predict": 512,
        },
    }
    resp = requests.post(url, json=payload, timeout=120)
    resp.raise_for_status()
    data = resp.json()
    return data.get("response", "")


def _cargar_transformers() -> tuple[Any, Any]:
    """Carga (una sola vez) el modelo y tokenizer de HuggingFace transformers."""

    if _transformers_state["model"] is not None:
        return _transformers_state["model"], _transformers_state["tokenizer"]

    # Import perezoso: transformers/torch son pesados y solo se necesitan en
    # modo "transformers" (ej. Colab con GPU). Asi el modo "ollama" no
    # requiere tenerlos instalados.
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer

    if not GEMMA_MODEL_PATH:
        raise RuntimeError(
            "GEMMA_MODEL_PATH no esta configurado. En Colab, primero baja "
            "los pesos con kagglehub.model_download(...) y pon esa ruta en "
            "la variable de entorno GEMMA_MODEL_PATH."
        )

    logger.info("Cargando modelo transformers desde %s ...", GEMMA_MODEL_PATH)
    tokenizer = AutoTokenizer.from_pretrained(GEMMA_MODEL_PATH)
    model = AutoModelForCausalLM.from_pretrained(
        GEMMA_MODEL_PATH,
        device_map="auto",
        torch_dtype=torch.bfloat16,
    )
    _transformers_state["model"] = model
    _transformers_state["tokenizer"] = tokenizer
    logger.info("Modelo transformers cargado.")
    return model, tokenizer


def _transformers_generar(prompt: str) -> str:
    """Genera texto con el modelo/tokenizer de transformers (temperatura baja)."""

    import torch

    model, tokenizer = _cargar_transformers()
    inputs = tokenizer(prompt, return_tensors="pt").to(model.device)
    with torch.no_grad():
        salida = model.generate(
            **inputs,
            max_new_tokens=512,
            do_sample=True,
            temperature=0.1,
            top_p=0.9,
        )
    texto_completo = tokenizer.decode(salida[0], skip_special_tokens=True)
    # El texto generado incluye el prompt; nos quedamos solo con lo nuevo.
    if texto_completo.startswith(prompt):
        return texto_completo[len(prompt):]
    return texto_completo


def _generar_con_backend_activo(prompt: str) -> str:
    if GEMMA_BACKEND == "transformers":
        return _transformers_generar(prompt)
    # "ollama" es el default y el respaldo si llega un valor desconocido.
    return _ollama_generar(prompt)


def _nombre_modelo_activo() -> str:
    if GEMMA_BACKEND == "transformers":
        return GEMMA_MODEL_PATH or "(GEMMA_MODEL_PATH no configurado)"
    return OLLAMA_MODEL


# ---------------------------------------------------------------------------
# Extraccion robusta de JSON desde la salida cruda del modelo
# ---------------------------------------------------------------------------


def _extraer_json(texto_crudo: str) -> Optional[dict[str, Any]]:
    """Busca el primer objeto JSON `{...}` dentro del texto y lo parsea.

    Gemma a veces envuelve la salida en texto extra o fences de markdown a
    pesar de las instrucciones; esto intenta rescatar el JSON de todos modos.
    """

    if not texto_crudo:
        return None

    inicio = texto_crudo.find("{")
    fin = texto_crudo.rfind("}")
    if inicio == -1 or fin == -1 or fin < inicio:
        return None

    fragmento = texto_crudo[inicio : fin + 1]
    try:
        parseado = json.loads(fragmento)
    except json.JSONDecodeError:
        logger.warning("No se pudo parsear el JSON extraido del modelo.")
        return None

    if not isinstance(parseado, dict):
        return None
    return parseado


def _construir_respuesta_desde_json(bruto: dict[str, Any]) -> ProcesarTramiteResponse:
    """Valida/normaliza el dict crudo del modelo contra el esquema de respuesta.

    Cualquier campo faltante o de tipo incorrecto cae en su valor por
    defecto en vez de tronar la peticion.
    """

    try:
        return ProcesarTramiteResponse(**bruto)
    except Exception:
        logger.warning("JSON del modelo no cumple el esquema esperado.", exc_info=True)
        return _respuesta_segura_por_defecto()


# ---------------------------------------------------------------------------
# App FastAPI
# ---------------------------------------------------------------------------

app = FastAPI(title="Trámite Hablado - Backend Gemma")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/salud")
def salud() -> dict[str, str]:
    return {
        "status": "ok",
        "modelo": _nombre_modelo_activo(),
        "backend": GEMMA_BACKEND,
    }


@app.post("/transcribir")
async def transcribir(audio: UploadFile = File(...)) -> dict[str, str]:
    datos = await audio.read()
    if not datos:
        raise HTTPException(status_code=400, detail="Audio vacio.")

    nombre = audio.filename or ""
    sufijo = os.path.splitext(nombre)[1] or ".webm"

    try:
        texto = _transcribir_audio(datos, sufijo)
    except Exception:
        logger.error("Fallo al transcribir audio con Whisper.", exc_info=True)
        raise HTTPException(
            status_code=502,
            detail="No se pudo transcribir el audio. Intente de nuevo.",
        )

    logger.info("Transcripcion: %r", texto)
    return {"texto": texto}


@app.post("/procesar_tramite", response_model=ProcesarTramiteResponse)
def procesar_tramite(req: ProcesarTramiteRequest) -> ProcesarTramiteResponse:
    datos_para_modelo = {
        "texto_usuario": req.texto_usuario,
        "pagina": req.pagina.model_dump(),
        "perfil_usuario": req.perfil_usuario,
        "nivel_explicacion": req.nivel_explicacion,
        "modo": req.modo,
    }

    logger.info(
        "POST /procesar_tramite | modo=%s nivel=%s pagina=%s texto_usuario=%r "
        "perfil_usuario=<redactado, %d llaves>",
        req.modo,
        req.nivel_explicacion,
        req.pagina.url,
        req.texto_usuario,
        len(req.perfil_usuario),
    )

    system_prompt = build_system_prompt(req.nivel_explicacion)
    datos_json = json.dumps(datos_para_modelo, ensure_ascii=False)
    prompt_completo = (
        f"{system_prompt}DATOS DE LA PETICION (JSON):\n{datos_json}"
        "<end_of_turn>\n<start_of_turn>model\n"
    )

    try:
        texto_crudo = _generar_con_backend_activo(prompt_completo)
    except Exception:
        logger.error("Fallo al generar con el backend '%s'.", GEMMA_BACKEND, exc_info=True)
        respuesta = _respuesta_segura_por_defecto()
        logger.info("Respuesta (fallback por error de generacion): %s", respuesta.model_dump())
        return respuesta

    bruto = _extraer_json(texto_crudo)
    if bruto is None:
        logger.warning("No se encontro JSON valido en la salida del modelo: %r", texto_crudo)
        respuesta = _respuesta_segura_por_defecto()
        logger.info("Respuesta (fallback por JSON invalido): %s", respuesta.model_dump())
        return respuesta

    respuesta = _construir_respuesta_desde_json(bruto)
    logger.info("Respuesta generada: %s", respuesta.model_dump())
    return respuesta


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("server:app", host="0.0.0.0", port=PORT, reload=True)
