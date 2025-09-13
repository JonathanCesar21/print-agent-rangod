// main.js
const { app, BrowserWindow, Tray, Menu, nativeImage } = require("electron");
const path = require("node:path");
const os = require("node:os");
const express = require("express");
const cors = require("cors");
const { autoUpdater } = require("electron-updater");

const PORT = process.env.PORT || 3001;
let tray = null;
let hiddenWin = null; // janela invisível reaproveitada para listar/imprimir

function createHiddenWin() {
  if (hiddenWin && !hiddenWin.isDestroyed()) return hiddenWin;
  hiddenWin = new BrowserWindow({
    show: false,
    width: 800,
    height: 600,
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true }
  });
  // carrega uma página vazia
  hiddenWin.loadURL("data:text/html;charset=utf-8," + encodeURIComponent("<html></html>"));
  hiddenWin.on("closed", () => (hiddenWin = null));
  return hiddenWin;
}

async function listPrinters() {
  const win = createHiddenWin();
  await win.webContents.executeJavaScript("document.readyState", true);
  const printers = await win.webContents.getPrintersAsync();
  return printers.map(p => ({
    name: p.name,
    deviceName: p.name,            // para Windows, deviceName = name
    isDefault: !!p.isDefault,
    status: p.status || ""
  }));
}

function mmToMicrons(mm) {
  return Math.max(1, Math.round(mm * 1000)); // Electron usa microns
}

/**
 * Imprime HTML silenciosamente.
 * @param {Object} opts
 * @param {string} opts.html - HTML completo
 * @param {string} [opts.printerName] - nome exato da impressora (deviceName)
 * @param {number} [opts.widthMm=58]  - largura em mm
 * @param {number} [opts.copies=1]    - cópias
 */
async function printHtmlSilent({ html, printerName, widthMm = 58, copies = 1 }) {
  if (!html || typeof html !== "string") {
    throw new Error("html ausente");
  }

  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true }
  });

  const htmlWithMeta = html.includes("<meta charset")
    ? html
    : html.replace("<head>", '<head><meta charset="utf-8">');

  await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(htmlWithMeta));

  const pageSize = {
    width: mmToMicrons(Number(widthMm) || 58),
    height: mmToMicrons(2000) // alto o suficiente para bobina
  };

  // cópias em loop (Electron ainda não respeita 'copies' em modo silent em todos OS)
  const copiesCount = Math.max(1, Number(copies) || 1);
  const results = [];

  for (let i = 0; i < copiesCount; i++) {
    // importante: aguardar render
    await new Promise(r => setTimeout(r, 80));

    const ok = await new Promise(resolve => {
      win.webContents.print(
        {
          silent: true,
          printBackground: true,
          deviceName: printerName || undefined,
          pageSize
        },
        (success, failureReason) => {
          if (!success) console.warn("[print] falha:", failureReason);
          resolve(!!success);
        }
      );
    });
    results.push(ok);
    if (i < copiesCount - 1) await new Promise(r => setTimeout(r, 160));
  }

  setTimeout(() => { if (!win.isDestroyed()) win.close(); }, 300);
  return results.every(Boolean);
}

/** Servidor HTTP local (127.0.0.1) */
function createHttpServer() {
  const srv = express();

  // CORS — ajuste origins permitidas conforme seu painel
  const allowAll = process.env.CORS_ALLOW_ALL === "1";
  const allowedOrigins = allowAll
    ? true
    : [
        "http://localhost:3000",
        "http://localhost:5173",
        "https://www.rangod.com.br",
        "https://rangod.com.br",
      ];

  srv.use(cors({ origin: allowedOrigins, credentials: false }));

  // Private Network Access (Chrome) — responde ao preflight com o cabeçalho exigido
  srv.use((req, res, next) => {
    if (req.method === "OPTIONS" && req.headers["access-control-request-private-network"] === "true") {
      res.setHeader("Access-Control-Allow-Private-Network", "true");
    }
    // Não faz mal expor também nas respostas normais
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    next();
  });

  srv.use(express.json({ limit: "2mb" }));

  srv.get("/health", (_req, res) => {
    res.json({ ok: true, name: "rango-print-agent", version: app.getVersion(), platform: os.platform() });
  });

  srv.get("/printers", async (_req, res) => {
    try {
      const list = await listPrinters();
      res.json({ ok: true, printers: list });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e?.message || e) });
    }
  });

  srv.post("/print-html", async (req, res) => {
    try {
      const { html, printerName, widthMm, copies } = req.body || {};
      const ok = await printHtmlSilent({ html, printerName, widthMm, copies });
      res.json({ ok });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e?.message || e) });
    }
  });

  srv.listen(PORT, "127.0.0.1", () => {
    console.log(`[agent] HTTP pronto em http://127.0.0.1:${PORT}`);
  });
}

/** Tray + menu */
function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, "tray.png"));
  tray = new Tray(icon.isEmpty() ? undefined : icon);
  const menu = Menu.buildFromTemplate([
    { label: "Rango Print Agent", enabled: false },
    { type: "separator" },
    {
      label: "Atualizar agora",
      click: () => {
        autoUpdater.checkForUpdates().catch(() => {});
      }
    },
    {
      label: "Iniciar com o Windows",
      type: "checkbox",
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked, openAsHidden: true });
      }
    },
    { type: "separator" },
    {
      label: "Sair",
      click: () => app.quit()
    }
  ]);
  tray.setToolTip("Rango Print Agent");
  tray.setContextMenu(menu);
}

/** Auto-updater */
function setupAutoUpdater() {
  autoUpdater.autoDownload = true;

  // Fallback opcional: permite sobrescrever a URL do feed por variável de ambiente (ex.: testes)
  if (process.env.FEED_URL) {
    try {
      autoUpdater.setFeedURL({ provider: "generic", url: process.env.FEED_URL });
      console.log("[update] Feed override:", process.env.FEED_URL);
    } catch (e) {
      console.warn("[update] setFeedURL falhou (seguindo config do builder):", e?.message || e);
    }
  }

  autoUpdater.on("error", (e) => console.warn("[update] erro:", e?.message || e));
  autoUpdater.on("update-available", () => tray?.displayBalloon?.({ title: "Atualização disponível", content: "Baixando atualização…" }));
  autoUpdater.on("update-downloaded", () => {
    tray?.displayBalloon?.({ title: "Atualização pronta", content: "Reiniciando para atualizar…" });
    setTimeout(() => autoUpdater.quitAndInstall(false, true), 1500);
  });

  // checa na inicialização e de tempos em tempos
  setTimeout(() => autoUpdater.checkForUpdates().catch(() => {}), 3000);
  setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 4 * 60 * 60 * 1000);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

app.on("second-instance", () => {
  // nada a abrir — é um agente; só focaria janela se houvesse UI
});

app.whenReady().then(() => {
  // bom para notificações/balloons no Windows
  try { app.setAppUserModelId("com.seuapp.rango.printagent"); } catch {}

  app.setLoginItemSettings({ openAtLogin: true, openAsHidden: true }); // auto-launch padrão (ajustável no Tray)
  createHiddenWin();      // prepara contexto para printers/print
  createHttpServer();     // sobe API local
  createTray();           // bandeja
  setupAutoUpdater();     // atualizações

  // Segurança: não criar janelas visíveis / bloquear popups
  app.on("web-contents-created", (_e, wc) => {
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
  });
});

app.on("window-all-closed", (e) => {
  // prevenir sair: agente roda “headless”
  e.preventDefault();
});

app.on("before-quit", () => {
  if (hiddenWin && !hiddenWin.isDestroyed()) hiddenWin.destroy();
});
