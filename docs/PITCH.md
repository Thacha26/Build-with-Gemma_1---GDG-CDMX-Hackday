# Guion de demo en vivo — 3 minutos (para jueces)

> Build with Gemma — GDG CDMX, Hotel Virreyes, Ciudad de México.
> Formato: un(a) presentador(a) hablando directo a cámara/jueces + pantalla compartida con la extensión activa sobre el mockup de `demo/`.
> Objetivo del guion: cada segundo apunta a uno de los 4 criterios de evaluación (Integración con Gemma 30%, Innovación e Impacto 30%, Funcionalidad 20%, Presentación 20%). Los tiempos son orientativos — practicarlo en voz alta y ajustar.

---

## [0:00–0:15] — Gancho: nombrar a la usuaria real

> "Les presento a Doña Carmelita, 68 años, de Iztapalapa. Sabe leer, pero las letras chiquitas y las palabras como 'termina en homoclave' la hacen sentir tonta. Cada bimestre, para pagar su recibo de la CFE en línea, le pide a su nieto que le ayude. Hoy, Doña Carmelita no necesita a su nieto — solo necesita hablar."

*(Pantalla: mockup CFE cargado, extensión con el botón de micrófono flotante visible.)*

## [0:15–0:40] — Problema: brecha digital × idioma × accesibilidad

> "En México, millones de personas —adultas mayores, con baja alfabetización digital, o con discapacidad visual— quedan fuera de los trámites en línea. No es que no puedan usar una computadora: es que las interfaces asumen que todos leemos burocracia con fluidez y hablamos 'formulario', no español de la calle. Esto no es solo un problema de accesibilidad — es un problema de equidad digital."

## [0:40–1:40] — Demo en vivo: mockup CFE

*(Click en el micrófono. El estado `aria-live` cambia visualmente a "escuchando".)*

> **Presentador, hablando como Doña Carmelita:**
> "Buenas, me llamo Carmen Ruiz, quiero pagar mi luz, mi domicilio es calle Reforma terminación... este... 24 — ah no espera, era terminación 42, no 24."

*(Pausa breve — la app sigue escuchando/procesando.)*

> **Narración del presentador (voz propia, no personaje):**
> "Noten que me corregí a media frase, como hablamos de verdad. Eso no es un truco de edición — así habla la gente. Vean qué hace Gemma 4 con eso."

*(Pantalla: la respuesta hablada de la extensión confirma "terminación 42", y el campo de domicilio se llena correctamente con 42, no con 24. El estado `aria-live` lo anuncia también por texto.)*

> "Gemma 4 se quedó con el último valor que confirmé, ignoró el primero, y le siguió la conversación sin que yo tuviera que reiniciar nada. Esto no es un script de reglas fijas — es comprensión real de lenguaje natural, coloquial, con muletillas y autocorrecciones, tal como se habla en la calle."

## [1:40–2:05] — ★ MOMENTO WOW: la compuerta de confirmación en el campo de pago

*(Continúa la conversación: se llega al campo "Monto a pagar", que está marcado como sensible.)*

> **Presentador (como Doña Carmelita):**
> "Sí, quiero pagar los ochocientos cincuenta pesos."

*(Pantalla: la extensión llena el campo, pero el botón "Pagar" del mockup permanece inactivo/gris. La voz de la extensión lee en voz alta un resumen completo: nombre, domicilio, monto, referencia.)*

> **[2:00] — ★★★ MOMENTO WOW [2:00–2:05]:**
> La extensión dice, en voz alta: *"Vas a pagar 850 pesos de tu recibo CFE, a nombre de Carmen Ruiz, terminación 42. ¿Confirmas que todo esto es correcto?"* — **y NO avanza, NO llena el estado como listo, y NO hace clic en Pagar, hasta que la persona diga explícitamente "sí, confirmo".**

> **Presentador, dirigiéndose a los jueces:**
> "Esto es intencional y es el corazón del proyecto. Cualquiera puede construir un autofill por voz. Nosotros diseñamos una **compuerta de confirmación obligatoria** para cualquier campo sensible: dinero, cuentas, tarjetas. Gemma 4 identifica el campo como sensible, obliga un resumen leído completo, y solo acepta un 'sí, confirmo' inequívoco — cualquier duda, silencio o 'no sé' se trata como no confirmado. Y la extensión **nunca** hace clic en Enviar o Pagar por su cuenta; eso lo hace la persona, siempre. Esto no es solo una demo bonita de autofill — es un sistema diseñado desde cero para proteger a una población que es blanco frecuente de fraude, y que muchas veces no puede revisar visualmente un formulario para confirmarlo dos veces como haríamos tú o yo."

## [2:05–2:25] — Generalización multi-portal: mockup IMSS

*(Cambio de pestaña al mockup de cita IMSS.)*

> "Y esto no está cableado a un solo sitio. Cambiamos a otro trámite completamente distinto — sacar una cita en el IMSS — mismo backend, mismo modelo, cero código nuevo por portal."

*(Click en micrófono, una frase corta: "Necesito una cita para consulta general, me llamo Carmen Ruiz." — el campo se llena, el narrador de orientación lee brevemente qué pide la página.)*

> "El escáner de la extensión no busca un `id` mágico programado a mano — lee etiquetas, `aria-label`, texto cercano, igual que lo haría una persona viendo la pantalla. Por eso funciona en CFE, en IMSS, y está listo para generalizarse a SAT o cualquier otro portal de gob.mx."

## [2:25–2:55] — Cierre: los tres pilares del reto

> "Trámite Hablado ataca los tres pilares de este reto de Equidad e Inclusión Digital, con Gemma 4 como el motor: **diversidad lingüística**, porque entiende el español coloquial y regional real de México, no español de manual; **interfaces intuitivas de 'cero interfaz'**, porque para una persona con discapacidad visual o que no sabe leer bien, el modo narrador orienta a la persona hablando, antes incluso de que empiece a hablar ella; y **cerrar la brecha de habilidades en IA**, porque Doña Carmelita nunca necesita saber qué es un 'prompt' — para ella, solo está platicando con alguien que la escucha, la cuida, y no la deja cometer un error con su dinero."

## [2:55–3:00] — Cierre final

> "Trámite Hablado: para que hacer un trámite de gobierno se sienta como pedirle ayuda a alguien de confianza — no como pelear con una pantalla. Gracias."

---

### Notas de producción para quien presente

- Practicar la autocorrección "ah no espera, era terminación 42, no 24" con timing natural — no sonar leído.
- Confirmar antes de la demo que Ollama está corriendo localmente y respondiendo rápido (menos de ~2-3s por turno) para que el ritmo del guion no se rompa; tener el modo `transformers`/Colab como plan B si el wifi del venue falla, aunque agregue latencia.
- El momento wow (`[2:00–2:05]`) depende de que el botón "Pagar" del mockup se vea visualmente inactivo — verificar el estado del DOM antes de salir a presentar.
- Si algo falla en vivo, no hay que fingir: decir en una frase qué se esperaba ver y seguir — los jueces valoran honestidad sobre pulido, según las reglas del propio hackathon.
