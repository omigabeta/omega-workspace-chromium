import http from "node:http";
import { WebSocketServer } from "ws";
import { chromium } from "playwright";

const PORT = process.env.PORT || 8080;
const MAX_SESSIONS = +(process.env.MAX_SESSIONS || 2);   // concurrent browsers; raise with more CPU
const QUALITY = +(process.env.QUALITY || 60);            // JPEG quality 1-100
const START_URL = process.env.START_URL || "https://www.google.com";
// Lower resolution = fewer pixels to encode = higher FPS on a weak CPU.
// Raise VIEW_W/VIEW_H for a sharper picture if you move to a beefier instance.
const VIEW = { width: +(process.env.VIEW_W || 1024), height: +(process.env.VIEW_H || 576) };

// Chromium flags tuned for a small (512MB) container.
const LAUNCH_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--disable-gpu",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--js-flags=--max-old-space-size=256",
];

const httpServer = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
  res.end("Omega Chromium server is running.\n");
});

const wss = new WebSocketServer({ server: httpServer });
let active = 0;

function keyEventFrom(m) {
  // Build a CDP key event from simple client fields.
  const ev = { type: m.sub === "up" ? "keyUp" : "keyDown", modifiers: m.modifiers || 0 };
  if (m.key) ev.key = m.key;
  if (m.code) ev.code = m.code;
  if (m.keyCode != null) { ev.windowsVirtualKeyCode = m.keyCode; ev.nativeVirtualKeyCode = m.keyCode; }
  if (m.sub !== "up" && m.text) { ev.text = m.text; ev.type = "keyDown"; }
  return ev;
}

const waiting = [];
function broadcastQueue() {
  waiting.forEach((ws, i) => {
    try { if (ws.readyState === 1) ws.send(JSON.stringify({ t: "queue", pos: i + 1, total: waiting.length })); } catch (e) {}
  });
}
function pump() {
  while (active < MAX_SESSIONS && waiting.length) {
    const ws = waiting.shift();
    if (!ws || ws.readyState !== 1) continue;
    active++;
    startSession(ws);
  }
  broadcastQueue();
}

wss.on("connection", (ws) => {
  if (active < MAX_SESSIONS) { active++; startSession(ws); return; }
  // All browsers busy -> hold this connection open in a queue.
  waiting.push(ws);
  const drop = () => { const i = waiting.indexOf(ws); if (i >= 0) { waiting.splice(i, 1); broadcastQueue(); } };
  ws.on("close", drop); ws.on("error", drop);
  broadcastQueue();
});

async function startSession(ws) {
  let browser = null, page = null, cdp = null, closed = false;
  const send = (o) => { if (ws.readyState === 1) { try { ws.send(JSON.stringify(o)); } catch (e) {} } };
  const cleanup = async () => {
    if (closed) return; closed = true; active = Math.max(0, active - 1);
    try { await browser?.close(); } catch (e) {}
    pump();   // a slot opened -> promote the next person in line
  };
  // Attach early: if the user drops while Chromium is still launching, free the slot.
  ws.on("close", cleanup);
  ws.on("error", cleanup);

  try {
    browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
    const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1 });
    page = await ctx.newPage();
    cdp = await ctx.newCDPSession(page);

    cdp.on("Page.screencastFrame", async (f) => {
      send({ t: "frame", data: f.data });
      try { await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }); } catch (e) {}
    });
    page.on("framenavigated", (fr) => { if (fr === page.mainFrame()) send({ t: "url", url: page.url() }); });
    page.on("download", async (dl) => {
      send({ t: "download", name: dl.suggestedFilename(), url: dl.url() });
    });

    await page.goto(START_URL, { waitUntil: "domcontentloaded" }).catch(() => {});
    await cdp.send("Page.startScreencast", {
      format: "jpeg", quality: QUALITY, everyNthFrame: 1,
      maxWidth: VIEW.width, maxHeight: VIEW.height,
    });
    send({ t: "ready", view: VIEW, url: page.url() });
  } catch (e) {
    send({ t: "error", msg: String(e && e.message || e) });
    await cleanup();
    try { ws.close(); } catch (_) {}
    return;
  }

  ws.on("message", async (raw) => {
    let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
    try {
      switch (m.t) {
        case "nav": {
          let u = (m.url || "").trim();
          if (!u) break;
          if (!/^https?:\/\//i.test(u))
            u = (/^[\w-]+(\.[\w-]+)+/.test(u) && !/\s/.test(u)) ? "https://" + u
              : "https://www.google.com/search?q=" + encodeURIComponent(u);
          await page.goto(u, { waitUntil: "domcontentloaded" }).catch((err) => send({ t: "naverror", msg: String(err.message || err) }));
          break;
        }
        case "mouse": {
          const type = m.sub === "down" ? "mousePressed" : m.sub === "up" ? "mouseReleased" : "mouseMoved";
          await cdp.send("Input.dispatchMouseEvent", {
            type, x: m.x | 0, y: m.y | 0,
            button: m.button || "left",
            buttons: m.buttons || 0,
            clickCount: m.sub === "move" ? 0 : 1,
            modifiers: m.modifiers || 0,
          });
          break;
        }
        case "wheel":
          await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: m.x | 0, y: m.y | 0, deltaX: m.dx || 0, deltaY: m.dy || 0 });
          break;
        case "key":
          await cdp.send("Input.dispatchKeyEvent", keyEventFrom(m));
          break;
        case "back": await page.goBack({ waitUntil: "domcontentloaded" }).catch(() => {}); break;
        case "fwd": await page.goForward({ waitUntil: "domcontentloaded" }).catch(() => {}); break;
        case "reload": await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {}); break;
      }
    } catch (e) { /* ignore transient input errors */ }
  });
}

httpServer.listen(PORT, "0.0.0.0", () => console.log(`Omega Chromium server listening on :${PORT}`));
