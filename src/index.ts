import { randomBytes } from "node:crypto";
import type { ServerWebSocket } from "bun";
import { SignalingHub } from "./signaling";

interface SocketData {
  peerId: string;
}

const port = Number.parseInt(process.env.PORT ?? "3004", 10) || 3004;
const hub = new SignalingHub(6);
const sockets = new Map<string, ServerWebSocket<SocketData>>();

function dispatchPackets(packets: ReturnType<SignalingHub["handleRawFrame"]>): void {
  for (const pkt of packets) {
    const ws = sockets.get(pkt.toPeerId);
    if (ws) {
      ws.send(JSON.stringify(pkt.payload));
    }
  }
}

const server = Bun.serve<SocketData>({
  port,
  async fetch(req, srv) {
    const url = new URL(req.url);
    const pathname = url.pathname;

    if (pathname === "/ws") {
      const peerId = `peer_${randomBytes(6).toString("hex")}`;
      if (srv.upgrade(req, { data: { peerId } })) {
        return undefined;
      }
      return new Response("WebSocket upgrade failed", { status: 400 });
    }

    if (pathname === "/health") {
      return new Response(
        JSON.stringify({ status: "ok", rooms: hub.getActiveRoomStats() }),
        { headers: { "Content-Type": "application/json; charset=utf-8" } }
      );
    }

    if (pathname === "/" || pathname === "/styles.css" || pathname === "/client.js") {
      const asset = pathname === "/" ? "index.html" : pathname.slice(1);
      const file = Bun.file(`dist/site/${asset}`);
      if (await file.exists()) {
        const mime = asset.endsWith(".css")
          ? "text/css; charset=utf-8"
          : asset.endsWith(".js")
            ? "application/javascript; charset=utf-8"
            : "text/html; charset=utf-8";
        return new Response(file, { headers: { "Content-Type": mime } });
      }
    }

    return new Response("Not Found", { status: 404 });
  },
  websocket: {
    open(ws) {
      sockets.set(ws.data.peerId, ws);
    },
    message(ws, message) {
      const raw = typeof message === "string" ? message : new TextDecoder().decode(message);
      const outbound = hub.handleRawFrame(ws.data.peerId, raw);
      dispatchPackets(outbound);
    },
    close(ws) {
      sockets.delete(ws.data.peerId);
      const outbound = hub.disconnectPeer(ws.data.peerId);
      dispatchPackets(outbound);
    },
  },
});

console.log(`app-video-chat WebRTC signaling server listening on http://localhost:${server.port}`);
