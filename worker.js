import { DurableObject } from "cloudflare:workers";

function b64url(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmacSha1(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    {name:"HMAC", hash:"SHA-1"}, false, ["sign"]
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({ok:true, service:"LAN File Share signaling", version:"4.2"});
    }

    if (url.pathname === "/turn-credentials") {
      const origin = request.headers.get("Origin");
      const allowed = env.ALLOWED_ORIGIN || "";
      if (allowed && origin && origin !== allowed)
        return new Response("Forbidden", {status:403});

      if (!env.TURN_SECRET || !env.TURN_URL)
        return Response.json({error:"TURN is not configured"}, {status:503});

      // Short-lived TURN REST credentials.
      // coturn must use the same static-auth-secret.
      const ttl = Number(env.TURN_TTL || 3600);
      const expiry = Math.floor(Date.now()/1000) + ttl;
      const username = `${expiry}:web-${crypto.randomUUID()}`;
      const password = b64url(await hmacSha1(env.TURN_SECRET, username));

      return Response.json({
        iceServers: [
          {urls: env.TURN_URL, username, credential: password},
          ...(env.TURN_URL_TLS ? [{urls: env.TURN_URL_TLS, username, credential: password}] : [])
        ],
        expiresAt: expiry
      }, {
        headers: {
          "Cache-Control":"no-store",
          "Access-Control-Allow-Origin": allowed || "*",
          "Access-Control-Allow-Methods":"GET"
        }
      });
    }

    if (url.pathname.startsWith("/room/")) {
      if (request.headers.get("Upgrade") !== "websocket")
        return new Response("WebSocket required", {status:426});
      const room = decodeURIComponent(url.pathname.slice("/room/".length));
      if (!/^[A-Za-z0-9_-]{16,128}$/.test(room))
        return new Response("Invalid room", {status:400});
      const id = env.ROOM.idFromName(room);
      return env.ROOM.get(id).fetch(request);
    }

    return new Response("LAN File Share signaling V4.2");
  }
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket")
      return new Response("WebSocket required", {status:426});

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    // Hibernation API: recommended for Durable Object WebSockets.
    this.ctx.acceptWebSocket(server);

    const peers = this.ctx.getWebSockets();
    if (peers.length >= 2) {
      server.send(JSON.stringify({type:"error",message:"Room already has two connected peers."}));
      server.close(1008, "Room full");
      return new Response(null, {status:101, webSocket:client});
    }

    return new Response(null, {status:101, webSocket:client});
  }

  async webSocketMessage(ws, message) {
    let msg;
    try { msg = JSON.parse(message); }
    catch { ws.send(JSON.stringify({type:"error",message:"Invalid signaling message"})); return; }

    const peers = this.ctx.getWebSockets();

    if (msg.type === "join") {
      if (peers.length > 2) {
        ws.send(JSON.stringify({type:"error",message:"Room full"})); return;
      }
      for (const peer of peers) {
        if (peer !== ws && peer.readyState === WebSocket.OPEN)
          peer.send(JSON.stringify({type:"peer-joined",version:msg.version || 42}));
      }
      return;
    }

    // Only signaling messages are forwarded. File data is never sent here.
    for (const peer of peers) {
      if (peer !== ws && peer.readyState === WebSocket.OPEN) peer.send(message);
    }
  }

  async webSocketClose(ws) {
    for (const peer of this.ctx.getWebSockets()) {
      if (peer !== ws && peer.readyState === WebSocket.OPEN)
        peer.send(JSON.stringify({type:"peer-left"}));
    }
  }

  async webSocketError(ws) {
    for (const peer of this.ctx.getWebSockets()) {
      if (peer !== ws && peer.readyState === WebSocket.OPEN)
        peer.send(JSON.stringify({type:"peer-left"}));
    }
  }
}