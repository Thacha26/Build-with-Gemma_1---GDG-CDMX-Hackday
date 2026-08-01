(function () {
  const { storage } = window.TramiteHablado || {};

  const campoApiUrl = document.getElementById('api-url');
  const campoNivel = document.getElementById('nivel-explicacion');
  const campoAnuncioAutomatico = document.getElementById('anuncio-automatico');
  const botonGuardar = document.getElementById('guardar');
  const estadoGuardado = document.getElementById('estado-guardado');
  const listaPerfil = document.getElementById('perfil-lista');
  const perfilVacio = document.getElementById('perfil-vacio');
  const botonBorrar = document.getElementById('borrar-datos');

  const ETIQUETAS_PERFIL = {
    nombre: 'Nombre',
    apellido: 'Apellido',
    telefono: 'Teléfono',
    correo: 'Correo',
    curp: 'CURP',
  };

  async function cargarConfig() {
    const config = await storage.obtenerConfig();
    campoApiUrl.value = config.apiUrl;
    campoNivel.value = config.nivelExplicacion;
    campoAnuncioAutomatico.checked = config.anuncioAutomatico;
  }

  async function cargarPerfil() {
    const perfil = await storage.obtenerPerfil();
    listaPerfil.innerHTML = '';

    const entradas = Object.entries(perfil || {}).filter(([, valor]) => valor);

    if (!entradas.length) {
      perfilVacio.style.display = 'block';
      listaPerfil.style.display = 'none';
      return;
    }

    perfilVacio.style.display = 'none';
    listaPerfil.style.display = 'block';

    for (const [clave, valor] of entradas) {
      const item = document.createElement('li');
      const etiqueta = ETIQUETAS_PERFIL[clave] || clave;
      item.textContent = `${etiqueta}: ${valor}`;
      listaPerfil.appendChild(item);
    }
  }

  async function guardarConfiguracion() {
    await storage.guardarConfig({
      apiUrl: campoApiUrl.value,
      nivelExplicacion: campoNivel.value,
      anuncioAutomatico: campoAnuncioAutomatico.checked,
    });
    estadoGuardado.textContent = 'Configuración guardada.';
    setTimeout(() => {
      estadoGuardado.textContent = '';
    }, 2500);
  }

  async function borrarDatos() {
    await storage.borrarPerfil();
    await cargarPerfil();
    estadoGuardado.textContent = 'Tus datos fueron borrados de este dispositivo.';
    setTimeout(() => {
      estadoGuardado.textContent = '';
    }, 2500);
  }

  botonGuardar.addEventListener('click', guardarConfiguracion);
  botonBorrar.addEventListener('click', borrarDatos);

  cargarConfig();
  cargarPerfil();
})();
