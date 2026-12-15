/**
 * Mac app shell for the laptop hub. It opens the deployed hub in its own window,
 * because the hub must be served by the same Worker as the pairing room, the
 * shot API and the phone page. What the app adds over a browser tab: camera
 * access granted to the hub alone, no background throttling, the display kept
 * awake during a session, and links that open in the real browser.
 *
 * Server address: GOLF_SIM_URL if set, otherwise the one saved from the
 * first-launch setup screen (menu: Golf Sim → Change Server Address…).
 */
const { app, BrowserWindow, Menu, ipcMain, net, session, shell, systemPreferences, powerSaveBlocker } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const configPath = () => path.join(app.getPath("userData"), "config.json");

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath(), "utf8"));
  } catch {
    return {};
  }
}

function writeConfig(cfg) {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2));
}

/** Accept only http(s) addresses; return the origin, or null. */
function normaliseUrl(raw) {
  let s = String(raw || "").trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`; // "golf-sim.x.workers.dev" → https://…
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

const serverUrl = () => normaliseUrl(process.env.GOLF_SIM_URL || readConfig().url || "");

let win = null;

function loadHub() {
  const url = serverUrl();
  if (url) win.loadURL(url);
  else win.loadFile(path.join(__dirname, "setup.html"));
}

function showSetup() {
  win.loadFile(path.join(__dirname, "setup.html"), { query: { current: serverUrl() || "" } });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: "Golf Sim",
    backgroundColor: "#0f1412",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      // keep the camera loop running at full rate even when the window is covered
      backgroundThrottling: false,
    },
  });

  // window.open / target=_blank (e.g. the phone link) → default browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  // stay on the hub's origin; anything else opens in the browser
  win.webContents.on("will-navigate", (e, url) => {
    const hub = serverUrl();
    if (url.startsWith("file:") || (hub && new URL(url).origin === hub)) return;
    e.preventDefault();
    if (/^https?:/.test(url)) shell.openExternal(url);
  });

  win.webContents.on("did-fail-load", (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 /* aborted */) return;
    win.loadFile(path.join(__dirname, "offline.html"), { query: { url, error: desc } });
  });

  loadHub();
}

function buildMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          { role: "about" },
          { type: "separator" },
          { label: "Change Server Address…", click: () => showSetup() },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          { label: "Reload Hub", accelerator: "CmdOrCtrl+R", click: () => loadHub() },
          { role: "togglefullscreen" },
          { type: "separator" },
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { type: "separator" },
          { role: "toggleDevTools" },
        ],
      },
      { role: "windowMenu" },
    ]),
  );
}

// Setup screen → save the address and open the hub. Only our own file:// pages may call this.
ipcMain.handle("golfsim:set-url", async (e, raw) => {
  if (!e.senderFrame?.url.startsWith("file:")) return { ok: false, error: "Not allowed." };
  const url = normaliseUrl(raw);
  if (!url) return { ok: false, error: "That doesn't look like a web address. It should look like golf-sim.your-name.workers.dev" };
  // make sure it's really the golf sim before saving it
  try {
    const res = await net.fetch(`${url}/phone.html`, { cache: "no-store" });
    const html = res.ok ? await res.text() : "";
    if (!html.includes("phone-cam")) return { ok: false, error: `${url} answered, but it isn't the golf sim. Check the address npm run deploy printed.` };
  } catch {
    return { ok: false, error: `Couldn't reach ${url}. Check the spelling and your internet connection.` };
  }
  writeConfig({ ...readConfig(), url });
  win.loadURL(url);
  return { ok: true };
});
ipcMain.handle("golfsim:retry", (e) => {
  if (e.senderFrame?.url.startsWith("file:")) loadHub();
});
ipcMain.handle("golfsim:setup", (e) => {
  if (e.senderFrame?.url.startsWith("file:")) showSetup();
});

app.setName("Golf Sim");

app.whenReady().then(async () => {
  // Camera for the hub's origin only; every other permission request is refused.
  const allowed = new Set(["media", "mediaKeySystem", "fullscreen"]);
  const fromHub = (origin) => {
    const hub = serverUrl();
    try {
      return !!hub && new URL(origin).origin === hub;
    } catch {
      return false;
    }
  };
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    cb(allowed.has(permission) && fromHub(details.requestingUrl || wc.getURL()));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => allowed.has(permission) && fromHub(origin));

  if (process.platform === "darwin") await systemPreferences.askForMediaAccess("camera").catch(() => false);

  // the laptop is a launch monitor while the app is open: don't let the screen sleep
  powerSaveBlocker.start("prevent-display-sleep");

  buildMenu();
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => app.quit());
