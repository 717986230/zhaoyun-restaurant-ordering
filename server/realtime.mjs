import { DEFAULT_TENANT_ID } from "../shared/tenant.mjs";
import { liveMessage, reaches } from "../shared/live.mjs";

/**
 * The live channel on the Node server: every open /ws socket, its role,
 * "staff" (the console, the POS) or "guest" (a menu), and the restaurant it
 * listens to. What an event is and who hears it is shared/live.mjs's; an event
 * only reaches its own restaurant's sockets. This only holds the sockets.
 */
export function createRealtimeHub() {
  const clients = new Map();

  return {
    connect(socket, role = "guest", tenantId = DEFAULT_TENANT_ID) {
      clients.set(socket, { role, tenantId });
      socket.send(liveMessage({ type: "connected" }));
      socket.on("close", () => clients.delete(socket));
      socket.on("error", () => clients.delete(socket));
    },
    /** @param {{ type: string, table?: string }} event */
    publish(event, tenantId = DEFAULT_TENANT_ID) {
      const message = liveMessage(event);
      for (const [socket, client] of clients) {
        if (client.tenantId === tenantId && reaches(event, client.role) && socket.readyState === 1) socket.send(message);
      }
    },
    size() {
      return clients.size;
    }
  };
}
