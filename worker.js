export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return new Response(JSON.stringify({ok:true,service:"LAN File Share signaling",version:"4.1"}), {headers:{"content-type":"application/json"}});
    }
    if (!url.pathname.startsWith("/room/") || request.headers.get("Upgrade") !== "websocket")
      return new Response("LAN File Share signaling", {status: url.pathname.startsWith("/room/") ? 426 : 200});
    const room = decodeURIComponent(url.pathname.slice(6));
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(room)) return new Response("Invalid room",{status:400});
    return env.ROOM.get(env.ROOM.idFromName(room)).fetch(request);
  }
};

export class Room {
  constructor(state) { this.state=state; this.clients=new Set(); this.created=Date.now(); }
  async fetch(request) {
    const pair=new WebSocketPair(), client=pair[0], server=pair[1]; server.accept();
    if(this.clients.size>=2){ server.send(JSON.stringify({type:"error",message:"Room already has two peers."})); server.close(1008,"Room full"); return new Response(null,{status:101,webSocket:client}); }
    this.clients.add(server);
    server.addEventListener("message",e=>{
      try { const m=JSON.parse(e.data); for(const p of this.clients) if(p!==server) p.send(JSON.stringify(m)); }
      catch { try{server.send(JSON.stringify({type:"error",message:"Invalid signaling message."}))}catch{} }
    });
    const cleanup=()=>{this.clients.delete(server);for(const p of this.clients)try{p.send(JSON.stringify({type:"peer-left"}))}catch{}};
    server.addEventListener("close",cleanup); server.addEventListener("error",cleanup);
    if(this.clients.size===2) for(const p of this.clients) if(p!==server) p.send(JSON.stringify({type:"peer-joined",version:41}));
    return new Response(null,{status:101,webSocket:client});
  }
}
