# Correr el backend en Google Colab con GPU (RESPALDO)

Esta ruta es el **plan B**: usarla solo si en tu equipo no hay una maquina
con suficiente RAM/CPU para correr Ollama comodamente. Google Colab te da
acceso gratis a una GPU T4 y aqui corremos el backend en modo
`transformers`, exponiendolo a internet con `pyngrok` para que la extension
de Chrome (que corre en la compu de quien hace la demo) le pueda hablar.

Ojo: esta ruta depende de internet estable durante todo el demo (el tunel
de ngrok y la sesion de Colab), por eso NO es la recomendada si tienes
alternativa. Ver `run_local_ollama.md` para la opcion recomendada.

## 1. Crear un notebook nuevo en Colab

Ve a https://colab.research.google.com/, crea un notebook nuevo y en
`Entorno de ejecucion > Cambiar tipo de entorno de ejecucion` selecciona
GPU (T4).

## 2. Subir/clonar el codigo del backend

En una celda, clona el repo del proyecto (o sube manualmente los archivos
de la carpeta `backend/`):

```python
!git clone https://github.com/<tu-org>/<tu-repo>.git
%cd <tu-repo>/backend
```

## 3. Instalar dependencias

```python
!pip install -q fastapi "uvicorn[standard]" pydantic requests python-dotenv
!pip install -q transformers torch accelerate kagglehub pyngrok
```

## 4. Configurar credenciales de Kaggle (para bajar los pesos de Gemma)

Gemma se descarga desde Kaggle Hub con `kagglehub`, lo que requiere tus
credenciales de Kaggle (usuario + API key) que puedes generar en
https://www.kaggle.com/settings -> "Create New Token" (descarga un
`kaggle.json`).

```python
import os
os.environ["KAGGLE_USERNAME"] = "tu_usuario_kaggle"
os.environ["KAGGLE_KEY"] = "tu_api_key_kaggle"
```

## 5. Descargar los pesos de Gemma con kagglehub

```python
import kagglehub

# Ajusta el handle exacto segun la variante de Gemma 4 disponible en
# Kaggle Hub al momento del hackathon (tamaño/instruction-tuned, etc.)
ruta_modelo = kagglehub.model_download("google/gemma-4/transformers/4b-it")
print(ruta_modelo)
```

## 6. Configurar variables de entorno del backend

```python
import os

os.environ["GEMMA_BACKEND"] = "transformers"
os.environ["GEMMA_MODEL_PATH"] = ruta_modelo
os.environ["PORT"] = "8000"
```

(Tambien puedes escribir un archivo `.env` con estos valores si prefieres
usar `python-dotenv`; con `os.environ` en la celda es suficiente para Colab.)

## 7. Exponer el servidor a internet con pyngrok

Necesitas una cuenta gratis en https://ngrok.com/ y tu authtoken
(Dashboard -> "Your Authtoken").

```python
from pyngrok import ngrok

ngrok.set_auth_token("TU_NGROK_AUTHTOKEN")
tunel_publico = ngrok.connect(8000)
print("URL publica:", tunel_publico.public_url)
```

Copia esa URL publica: es la que vas a poner en la extension.

## 8. Levantar uvicorn en un hilo de fondo

Colab bloquea la celda mientras un proceso corre en primer plano, asi que
levantamos uvicorn en un thread aparte para poder seguir usando el
notebook (y ver logs) en la misma sesion:

```python
import threading
import uvicorn
from server import app

def _correr_servidor():
    uvicorn.run(app, host="0.0.0.0", port=8000)

hilo_servidor = threading.Thread(target=_correr_servidor, daemon=True)
hilo_servidor.start()
```

## 9. Probar que responde

En otra celda:

```python
import requests

print(requests.get("http://localhost:8000/salud").json())
```

Deberia regresar algo como:

```json
{"status": "ok", "modelo": "<ruta_local_del_modelo>", "backend": "transformers"}
```

## 10. Configurar la extension de Chrome

En el popup/configuracion de la extension, pon la URL publica de ngrok del
paso 7 como `API_URL`, por ejemplo:

```
https://xxxx-xx-xx-xxx-xx.ngrok-free.app
```

## Notas importantes

- La sesion de Colab se puede desconectar por inactividad; si eso pasa
  antes del demo, vuelve a correr las celdas desde el paso 5 (la descarga
  de pesos puede quedar cacheada) y vuelve a generar una URL de ngrok
  (cambia cada vez que reconectas, hay que actualizarla en la extension).
- Este modo usa `torch_dtype=torch.bfloat16` y `device_map="auto"` para
  aprovechar la GPU T4 gratuita de Colab.
- Si `kagglehub.model_download` falla por permisos, confirma que aceptaste
  los terminos de uso del modelo Gemma en la pagina del modelo en Kaggle
  con la cuenta cuyas credenciales estas usando.
