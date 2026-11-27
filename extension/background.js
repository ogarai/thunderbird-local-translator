"use strict";

// ------------------------------------------------------------------ in-place translation bar

function errorResult(e) {
  console.error("Local Translator:", e);
  return { error: e.message || String(e), hint: e.hint };
}

messenger.ltInline.onRequest.addListener(async (kind, data) => {
  switch (kind) {
    case "settings":
      return getSettings();
    case "setSettings":
      await setSettings(data);
      return true;
    case "detect":
      return detectLang(data || "");
    case "translateUnits": {
      try {
        const s = await getSettings();
        return { blocks: await FastEngine.translateRuns(data.blocks, data.kinds, data.src, data.tgt, s) };
      } catch (e) {
        return errorResult(e);
      }
    }
    case "translatePieces": {
      // Best effort: short phrases through the fast engine, used to place formatting.
      try {
        const s = await getSettings();
        return { texts: await FastEngine.translate(data.texts, data.src, data.tgt, s) };
      } catch {
        return null;
      }
    }
    case "translateText": {
      try {
        const s = await getSettings();
        const text = await OllamaEngine.translateStream(data.text, data.src, data.tgt, s, { onUpdate: () => {} });
        return { text };
      } catch (e) {
        return errorResult(e);
      }
    }
  }
  return null;
});

messenger.ltInline.start();

messenger.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (["targetLangs", "inlineBar", "autoLangs"].some((k) => k in changes)) messenger.ltInline.refresh();
});

// ------------------------------------------------------------------ menus and popup window

const MENU_MESSAGES = "lt-translate-messages";
const MENU_SELECTION = "lt-translate-selection";

function createMenus() {
  messenger.menus.removeAll().then(() => {
    messenger.menus.create({
      id: MENU_MESSAGES,
      title: "Translate message (local)",
      contexts: ["message_list"],
    });
    messenger.menus.create({
      id: MENU_SELECTION,
      title: "Translate selection (local)",
      contexts: ["selection"],
    });
  });
}
createMenus();

function openTranslateWindow(query) {
  return messenger.windows.create({
    type: "popup",
    url: `translate.html?${new URLSearchParams({ ...query, window: "1" })}`,
    width: 780,
    height: 820,
  });
}

messenger.menus.onClicked.addListener(async (info) => {
  if (info.menuItemId === MENU_MESSAGES) {
    const ids = (info.selectedMessages?.messages || []).map((m) => m.id);
    if (ids.length) await openTranslateWindow({ ids: ids.join(",") });
  } else if (info.menuItemId === MENU_SELECTION && info.selectionText) {
    const key = `sel-${Date.now()}`;
    await messenger.storage.session.set({ [key]: info.selectionText });
    await openTranslateWindow({ sel: key });
  }
});

// The popup asks us to open the same translation in a bigger window.
messenger.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "openWindow") return openTranslateWindow(msg.query);
  return undefined;
});
