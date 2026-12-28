import { DurableObject } from "cloudflare:workers";
import { liveMessage, liveRole, reaches } from "../shared/live.mjs";
import { DEFAULT_TENANT_ID } from "../shared/tenant.mjs";

/**
 * The live channel on Cloudflare: one Durable Object ("hub") holds every open
 * /ws socket, the way server/realtime.mjs holds them in the Node process.
 * What an event is and who hears it is shared/live.mjs's.
 *
 * The sockets are accepted with the hibernation API, so an idle restaurant
 * costs nothing: the object sleeps between events and each socket's role
 * travels as its tag.
 */
export class LiveHub extends DurableObject {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/publish" && request.method === "POST") {
      const event = await request.json();
      const message = liveMessage(event);
      for (const role of ["staff", "guest"]) {
        if (!reaches(event, role)) continue;
        for (const socket of this.ctx.getWebSockets(role)) {
          try { socket.send(message); } catch { /* A socket closing as we speak. */ }
        }
      }
      return new Response(null, { status: 204 });
    }
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [liveRole(url.searchParams)]);
    server.send(liveMessage({ type: "connected" }));
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketClose(socket, code) {
    try { socket.close(code); } catch { /* Already closed. */ }
  }
}

/** One hub per restaurant, so an event only ever reaches its own sockets. The default restaurant keeps the name it always had. */
function hub(env, tenantId) {
  const name = !tenantId || tenantId === DEFAULT_TENANT_ID ? "hub" : `tenant:${tenantId}`;
  return env.LIVE?.get(env.LIVE.idFromName(name));
}

/** Hands a /ws request to its restaurant's hub; `live` says which restaurant it is and whether it may hear the floor (store.resolveLiveSocket). */
export function openLive(request, env, live) {
  const stub = hub(env, live.tenantId);
  if (!stub) return new Response("Live updates are not configured", { status: 404 });
  const url = new URL(request.url);
  url.searchParams.set("role", live.staff ? "staff" : "guest");
  return stub.fetch(new Request(url, request));
}

/** Tells every socket of that restaurant that should know. Never fails the write it follows. */
export async function publishLive(env, event, tenantId) {
  try {
    await hub(env, tenantId)?.fetch("https://live/publish", { method: "POST", body: JSON.stringify(event) });
  } catch { /* The next poll catches up. */ }
}
