"""Backend de "Compa Digital": traductor coloquial-a-tramite con Gemma 4.

Expone dos endpoints consumidos por la extension de Chrome:
  - GET  /salud             -> estado del backend y modelo cargado.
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
from typing import Any, Optional

import requests
from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from prompts import build_system_prompt

load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("compa_digital")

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


# ---------------------------------------------------------------------------
# Modelos pydantic (request / response)
# ---------------------------------------------------------------------------


class Campo(BaseModel):
    id: str
    tipo: str
    etiqueta: str
    placeholder: Optional[str] = None
    valor_actual: str = ""
    requerido: bool = False
    sensible: bool = False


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


class ProcesarTramiteResponse(BaseModel):
    campos_a_llenar: dict[str, str] = Field(default_factory=dict)
    respuesta_voz: str
    requiere_confirmacion: bool = False
    campos_sensibles_tocados: list[str] = Field(default_factory=list)
    pregunta_pendiente: Optional[str] = None
    resumen_lectura: Optional[str] = None
    listo_para_enviar: bool = False


def _respuesta_segura_por_defecto() -> ProcesarTramiteResponse:
    """Respuesta de respaldo cuando el modelo falla o su salida es invalida."""

    return ProcesarTramiteResponse(
        campos_a_llenar={},
        respuesta_voz=(
            "Perdon, no logre entender bien eso. ¿Me lo puedes repetir, "
            "por favor?"
        ),
        requiere_confirmacion=False,
        campos_sensibles_tocados=[],
        pregunta_pendiente=None,
        resumen_lectura=None,
        listo_para_enviar=False,
    )


# ---------------------------------------------------------------------------
# Backends de inferencia (cargados de forma perezosa y cacheados en modulo)
# ---------------------------------------------------------------------------

_transformers_state: dict[str, Any] = {"model": None, "tokenizer": None}


def _ollama_generar(prompt: str) -> str:
    """Llama al servidor Ollama local (/api/generate) y regresa el texto crudo."""

    url = f"{OLLAMA_HOST}/api/generate"
    payload = {
        "model": OLLAMA_MODEL,
        "prompt": prompt,
        "stream": False,
        "options": {"temperature": 0.1},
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

app = FastAPI(title="Compa Digital - Backend Gemma")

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
