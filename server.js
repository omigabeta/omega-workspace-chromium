import http from "node:http";
import { server as wisp, logging } from "@mercuryworkshop/wisp-js/server";

logging.set_level(logging.INFO);

// Safety: never let the proxy reach private / internal network addresses.
wisp.options.allow_private_ips = false;

const PORT = process.env.PORT || 5001;   // Render supplies PORT
const HOST = "0.0.0.0";                   // listen on all interfaces

const httpServer = http.createServer((req, res) => {
  // Plain health/status page (Render pings "/").
  res.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
  res.end("Omega Wisp server is running.\n");
});

// Every WebSocket upgrade is a Wisp connection.
httpServer.on("upgrade", (req, socket, head) => {
  wisp.routeRequest(req, socket, head);
});

httpServer.listen(PORT, HOST, () => {
  console.log(`Omega Wisp server listening on ${HOST}:${PORT}`);
});
