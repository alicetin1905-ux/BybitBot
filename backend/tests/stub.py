"""Tiny HTTP server for exercising real clients in tests."""
import asyncio
import json


class StubServer:
    def __init__(self, handler):
        self.handler = handler

    async def _serve(self, r, w):
        try:
            head = (await r.readuntil(b"\r\n\r\n")).decode().lower()
            n = next((int(x.split(":")[1]) for x in head.split("\r\n") if x.startswith("content-length")), 0)
            status, out = await self.handler(await r.readexactly(n))
            b = json.dumps(out).encode()
            w.write(f"HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {len(b)}\r\n"
                    "connection: close\r\n\r\n".encode() + b)
            await w.drain()
        except (ConnectionError, asyncio.IncompleteReadError):
            pass
        finally:
            w.close()

    async def __aenter__(self):
        self.srv = await asyncio.start_server(self._serve, "127.0.0.1", 0)
        return f"http://127.0.0.1:{self.srv.sockets[0].getsockname()[1]}"

    async def __aexit__(self, *a):
        self.srv.close()
