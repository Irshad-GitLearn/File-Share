import asyncio,json,time,os,secrets
import websockets

ROOM_TTL=10*60
rooms={}

async def send(ws,msg):
    try: await ws.send(json.dumps(msg))
    except: pass

async def handler(ws):
    room=None
    try:
        async for raw in ws:
            m=json.loads(raw)
            if m.get("type")=="join":
                room=m.get("room","")
                if len(room)<16:
                    await send(ws,{"type":"error","message":"Room code must be at least 16 characters."})
                    continue
                bucket=rooms.setdefault(room,{"created":time.time(),"peers":set()})
                if len(bucket["peers"])>=2:
                    await send(ws,{"type":"error","message":"Room already has two peers."})
                    continue
                bucket["peers"].add(ws)
                for peer in list(bucket["peers"]):
                    if peer is not ws: await send(peer,{"type":"peer-joined","version":4})
            elif room in rooms:
                # Signaling only: offer/answer/ICE never contains file bytes.
                for peer in list(rooms[room]["peers"]):
                    if peer is not ws: await send(peer,m)
    finally:
        if room in rooms:
            rooms[room]["peers"].discard(ws)
            for peer in list(rooms[room]["peers"]):
                await send(peer,{"type":"peer-left"})
            if not rooms[room]["peers"]: rooms.pop(room,None)

async def cleanup():
    while True:
        await asyncio.sleep(30)
        now=time.time()
        for r,b in list(rooms.items()):
            if now-b["created"]>ROOM_TTL: rooms.pop(r,None)

async def main():
    asyncio.create_task(cleanup())
    async with websockets.serve(handler,"0.0.0.0",8765,max_size=2*1024*1024):
        await asyncio.Future()

asyncio.run(main())
