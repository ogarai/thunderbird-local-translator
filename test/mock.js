// Minimal stand-in for Thunderbird's messenger API so translate.html can run in a normal browser.
const store = { fastUrl: "http://127.0.0.1:5005" };
const MSGS = {
  1: { id: 1, subject: "Propuesta para la fase dos", author: "Marta <marta@example.org>", date: new Date("2026-11-24T10:00:00"),
       parts: [{ contentType: "text/plain", content:
"Hola Orko,\n\ngracias por tu mensaje de ayer. He revisado el documento que nos enviaste y creo\nque la propuesta tiene buena pinta, aunque hay un par de puntos que me gustaría\ncomentar contigo antes de la reunión del jueves.\n\n- El calendario parece demasiado ajustado.\n- Necesitamos aclarar quién hace las pruebas.\n\n¿Podemos hablar mañana por la tarde?\n\nUn saludo,\nMarta\n\nEl lun, 23 nov 2026 a las 9:00, Orko <orko@example.org>\nescribió:\n> Hi Marta, here is the proposal.\n> Thanks\n" }] },
  2: { id: 2, subject: "Re: Propuesta", author: "Luis <luis@example.org>", date: new Date("2026-11-25T09:00:00"),
       parts: [{ contentType: "text/html", content: "<div><p>Perfecto, <b>nos vemos</b> el jueves a las diez.</p><p>Saludos,<br>Luis</p></div><div class='gmail_quote'><blockquote>texto antiguo</blockquote></div>" }] },
};
window.messenger = {
  storage: {
    local: { get: async (d) => ({ ...d, ...store }), set: async (o) => Object.assign(store, o) },
    session: { get: async () => ({}), remove: async () => {} },
  },
  i18n: { getUILanguage: () => "en-US", detectLanguage: async () => ({ languages: [{ language: "es", percentage: 99 }] }) },
  tabs: { query: async () => [{ id: 1 }] },
  messageDisplay: { getDisplayedMessages: async () => ({ messages: [MSGS[1], MSGS[2]] }) },
  mailTabs: { getSelectedMessages: async () => ({ messages: [] }) },
  messages: { listInlineTextParts: async (id) => MSGS[id].parts, get: async (id) => MSGS[id] },
  runtime: { openOptionsPage: () => {}, sendMessage: async () => {} },
};
