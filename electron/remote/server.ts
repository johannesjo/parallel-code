import { createServer } from 'http';
import type { AddressesMessage } from './protocol.js';
import { createAgentList } from './agent-list.js';
import { createCanvasAgents } from './canvas-agents.js';
import { getNetworkIps, toFriendlyListenError } from './network-address.js';
import { createPhoneAccess } from './phone-access.js';
import { createPhoneSockets } from './phone-sockets.js';
import { createRequestHandler } from './request-handler.js';
import type { RemoteServer, StartRemoteServerOptions } from './server-options.js';
import { createTokens } from './tokens.js';

export function startRemoteServer(opts: StartRemoteServerOptions): Promise<RemoteServer> {
  const agentList = createAgentList(opts);
  const ips = getNetworkIps();
  const canvasAgents = createCanvasAgents();
  const phones = createPhoneAccess();
  const tokens = createTokens(phones, canvasAgents);
  const deps = { opts, phones, canvasAgents, tokens, agentList };
  const server = createServer(createRequestHandler(deps));

  let bindHost = opts.host ?? '0.0.0.0';
  let rebinding: Promise<void> | undefined;

  const primaryIp = ips.wifi ?? ips.tailscale ?? '127.0.0.1';
  // url embeds the mobileToken — a view-only credential (see the write
  // gate in phone-sockets.ts), so it is safe to surface in the UI and the QR code.
  // Coordinator token never leaves the main process.
  const phoneUrl = () => `http://${primaryIp}:${opts.port}?token=${phones.mobileToken()}`;
  /** Re-detects IPs each call so newly connected interfaces (e.g. Tailscale) are picked up. */
  function networkBaseUrls(): Omit<AddressesMessage, 'type'> {
    const cur = getNetworkIps();
    // result.port, not opts.port: it holds the bound port when opts.port is 0.
    const base = (ip: string) => `http://${ip}:${result.port}`;
    return {
      wifi: cur.wifi && base(cur.wifi),
      tailscale: cur.tailscale && base(cur.tailscale),
      lan: cur.lan.map(base),
    };
  }

  const sockets = createPhoneSockets({ ...deps, server, networkBaseUrls });

  const result: RemoteServer = {
    unregisterCanvasAgent: (agentId) => {
      canvasAgents.remove(agentId);
    },
    registerCanvasAgent: canvasAgents.register,
    getSessionAgents: canvasAgents.sessionAgents,
    hasCanvasAgents: canvasAgents.hasActive,
    coordinatorTokenFor: tokens.coordinatorTokenFor,
    token: tokens.token,
    subtaskToken: tokens.subtaskToken,
    get mobileToken() {
      return phones.mobileToken();
    },
    port: opts.port,
    get bindHost() {
      return bindHost;
    },
    get listening() {
      return server.listening;
    },
    rebind: async (host) => {
      if (rebinding) await rebinding;
      if (bindHost === host) return;
      const previous = bindHost;
      // Keep the HTTP handler, credentials and WebSocket server when changing interfaces.
      rebinding = new Promise<void>((resolve, reject) => {
        // close() releases the listener at once but its callback waits for every socket,
        // including upgraded WebSockets, so drop them all and listen again immediately.
        sockets.terminateAll();
        server.close();
        server.closeAllConnections();
        const listenOn = (target: string, done: (error?: Error) => void) => {
          const onListening = () => {
            server.off('error', onError);
            bindHost = target;
            done();
          };
          const onError = (error: Error) => {
            // listen() keeps its callback as a once('listening') handler after a failed
            // bind; drop ours so a fallback's success cannot resolve for the failed target.
            server.off('listening', onListening);
            done(error);
          };
          server.once('listening', onListening);
          server.once('error', onError);
          server.listen(result.port, target);
        };
        listenOn(host, (error) => {
          if (!error) return resolve();
          // The previous listener is already closed; get it back so the handle stays usable.
          listenOn(previous, (restoreError) => {
            if (!restoreError) return reject(error);
            // Nothing listens any more: release what stop() would, then hand back the failure.
            void result.stop().finally(() => reject(restoreError));
          });
        });
      });
      try {
        await rebinding;
      } finally {
        rebinding = undefined;
      }
    },
    get url() {
      return phoneUrl();
    },
    /** Re-detect network IPs so newly connected interfaces (e.g. Tailscale) are picked up. */
    get wifiUrl() {
      const { wifi } = networkBaseUrls();
      return wifi ? `${wifi}?token=${phones.mobileToken()}` : null;
    },
    get tailscaleUrl() {
      const { tailscale } = networkBaseUrls();
      return tailscale ? `${tailscale}?token=${phones.mobileToken()}` : null;
    },
    connectedClients: sockets.connectedClients,
    shownAgentIds: sockets.shownAgentIds,
    generatePairingPin: phones.generatePairingPin,
    enableRememberedDevices: phones.enableRememberedDevices,
    forgetRememberedDevices: phones.disconnectPhones,
    listPairedDevices: phones.listPairedDevices,
    revokePairedDevice: phones.revokePairedDevice,
    stop: (forgetDevices = false) => {
      if (forgetDevices) phones.revokePairedDevices();
      phones.stop();
      return new Promise<void>((resolve) => {
        sockets.close();
        const timeout = setTimeout(() => resolve(), 5_000);
        server.close(() => {
          clearTimeout(timeout);
          resolve();
        });
      });
    },
  };

  return new Promise<RemoteServer>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      phones.stop();
      sockets.close();
      reject(toFriendlyListenError(err, opts.port));
    };
    server.once('error', onError);
    server.listen(opts.port, bindHost, () => {
      server.removeListener('error', onError);
      // Capture the actual bound port (important when opts.port === 0)
      const addr = server.address();
      if (addr && typeof addr === 'object') result.port = addr.port;
      resolve(result);
    });
  });
}
