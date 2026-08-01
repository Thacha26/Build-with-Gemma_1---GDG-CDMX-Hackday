/**
 * background.js
 * Minimal MV3 service worker: forwards the keyboard shortcut command to the
 * active tab's content script so it can toggle the microphone.
 */
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-microphone') return;

  const [tabActiva] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tabActiva || !tabActiva.id) return;

  chrome.tabs.sendMessage(tabActiva.id, { tipo: 'tramite-hablado-alternar-microfono' }).catch(() => {
    // La pestaña activa puede no tener el content script inyectado (p. ej. chrome://) - se ignora.
  });
});
