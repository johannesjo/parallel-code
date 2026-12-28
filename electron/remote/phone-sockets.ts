import type { Server } from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import { createHash } from 'crypto';
import { warn } from '../log.js';
import { killAgent, onPtyEvent, resizeAgent, scrollAgent, setAgentRemoteSize } from '../ipc/pty.js';
import {
  type AddressesMessage,
  parseClientMessage,
  type RemoteAgent,
  type ServerMessage,
} from './protocol.js';
import { createChatSubscriptions, runRemoteChatAction } from './chat-bridge.js';
import { projectOfProjectChat } from './agent-list.js';
import type { CanvasAgents } from './canvas-agents.js';
import { isBrowserOriginAllowed } from './http-helpers.js';
import type { PhoneAccess } from './phone-access.js';
import { projectChatMessage } from './prompt-text.js';
import type { StartRemoteServerOptions } from './server-options.js';
import { createTerminalInput } from './terminal-input.js';
import { createTerminalStreams, SOCKET_BACKLOG_BYTES } from './terminal-streams.js';
import type { Tokens } from './tokens.js';

export interface PhoneSocketDeps {
  server: Server;
  opts: Pick<
    StartRemoteServerOptions,
    'chats' | 'sendToProjectChatFromMobile' | 'heartbeatMs' | 'onTerminalInput'
  >;
  phones: PhoneAccess;
  canvasAgents: CanvasAgents;
  tokens: Tokens;
  agentList: () => RemoteAgent[];
  networkBaseUrls: () => Omit<AddressesMessage, 'type'>;
}

/** The WebSocket side of the server: live agent lists, terminals and chats for phones. */
export function createPhoneSockets(deps: PhoneSocketDeps) {
  const { server, opts, phones, canvasAgents, agentList, networkBaseUrls } = deps;
  const { clientTokenTypes, clientPairedHashes, push } = phones;
  const { classifyCandidate, classifyToken } = deps.tokens;
  const wss = new WebSocketServer({
    server,
    maxPayload: 64 * 1024,
    verifyClient: (info, cb) => {
      if (!isBrowserOriginAllowed(info.req.headers)) {
        cb(false, 403, 'Forbidden origin');
        return;
      }
      if (wss.clients.size >= 10) {
        cb(false, 429, 'Too many connections');
        return;
      }
      // Also accept token in URL query for backward compatibility, but
      // the preferred flow is first-message auth (avoids token in URL).
      cb(true);
    },
  });

  const streams = createTerminalStreams();
  const input = createTerminalInput(opts.onTerminalInput);
  // Which phone currently sizes each agent's PTY (see ViewSizeCommand).
  const viewSizeOwners = new Map<string, WebSocket>();
  const authenticatedClients = new Set<WebSocket>();
  const authTimers = new WeakMap<WebSocket, ReturnType<typeof setTimeout>>();
  const clientChats = new WeakMap<WebSocket, ReturnType<typeof createChatSubscriptions>>();

  /** The project whose Project chat runs as this chat, if any. */
  function projectOfChat(agentId: string): string | undefined {
    const chat = opts.chats?.list().find((candidate) => candidate.agentId === agentId);
    return chat && projectOfProjectChat(chat.taskId);
  }

  /**
   * A message sent to Project chat like one to any other chat, as the Android app
   * does, follows the desktop's rules for it all the same. That app shows nothing
   * of what waits, so a message that would have to wait is refused with the reason.
   */
  async function sendChatToProjectChat(projectId: string, value: unknown): Promise<void> {
    const send = opts.sendToProjectChatFromMobile;
    if (!send) throw new Error('Project chat unavailable');
    const text = projectChatMessage(value);
    if (typeof text !== 'string') throw new Error(text.error);
    await send({ projectId, text, onlyNow: true });
  }

  function broadcast(msg: ServerMessage): void {
    const json = JSON.stringify(msg);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN && authenticatedClients.has(client)) {
        client.send(json);
      }
    }
  }

  // Baseline existing tasks so enabling remote access does not replay old requests.
  push.snapshot(agentList());
  const publishAgents = () => {
    const list = agentList();
    push.snapshot(list);
    broadcast({ type: 'agents', list });
  };
  const unsubSpawn = onPtyEvent('spawn', (agentId, data) => {
    publishAgents();
    if ((data as { reattached?: boolean } | undefined)?.reattached) return;
    // A new PTY under a known ID (a task switched back from chat to terminal)
    // starts with no subscribers, and the phone still believes it is streaming.
    for (const client of wss.clients) streams.restart(client, agentId);
  });

  const unsubChats =
    opts.chats?.onChange(() => {
      publishAgents();
      for (const client of wss.clients) clientChats.get(client)?.rebind();
    }) ?? (() => {});

  const unsubListChanged = onPtyEvent('list-changed', publishAgents);

  const unsubExit = onPtyEvent('exit', (agentId, data) => {
    canvasAgents.remove(agentId);
    const { exitCode } = (data ?? {}) as { exitCode?: number };
    broadcast({ type: 'status', agentId, status: 'exited', exitCode: exitCode ?? null });
    // Clean stale subscription entries from all connected clients
    for (const client of wss.clients) streams.forget(client, agentId);
    setTimeout(() => {
      publishAgents();
    }, 100);
  });

  // A phone that leaves Wi-Fi sends no close frame, so without pings its socket
  // (and any PTY size it owns) would linger until TCP gives up, which for an
  // idle agent can be never. A socket that misses one ping is terminated, which
  // runs the close handler and hands view sizes back to the desktop.
  const awaitingPong = new WeakSet<WebSocket>();
  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (awaitingPong.has(client)) {
        client.terminate();
        continue;
      }
      awaitingPong.add(client);
      client.ping();
    }
  }, opts.heartbeatMs ?? 30_000);
  heartbeat.unref();

  wss.on('connection', (ws, req) => {
    streams.open(ws);
    ws.on('pong', () => awaitingPong.delete(ws));
    // A malformed or oversized frame makes ws emit 'error' on the socket, then
    // close it; with no listener that would throw in the main process.
    ws.on('error', (err) => warn('remote', 'WebSocket client error', { err: err.message }));
    if (opts.chats)
      clientChats.set(
        ws,
        createChatSubscriptions(
          opts.chats,
          (message) => {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
          },
          () => ws.bufferedAmount > SOCKET_BACKLOG_BYTES,
        ),
      );

    // Support legacy URL-based auth (verifyClient accepted all connections).
    // Only coordinator token grants WS access; subtask and mobile tokens are denied.
    if (classifyToken(req) === 'coordinator') {
      authenticatedClients.add(ws);
      clientTokenTypes.set(ws, 'coordinator');
      const list = agentList();
      ws.send(JSON.stringify({ type: 'agents', list } satisfies ServerMessage));
    } else {
      // Close unauthenticated connections after 5 seconds. Distinct code from
      // 4001: the phone treats 4001 as "my token is stale" and discards it,
      // which a slow network must not trigger.
      const authTimer = setTimeout(() => {
        if (authenticatedClients.has(ws)) return;
        ws.close(4002, 'Auth timeout');
        // A client that never answers the close frame would hold one of the ten
        // connection slots for ws's 30 s closing timeout.
        setTimeout(() => ws.terminate(), 1_000).unref();
      }, 5_000);
      authTimers.set(ws, authTimer);
    }

    ws.on('message', (raw) => {
      const msg = parseClientMessage(String(raw));
      if (!msg) return;

      // Handle first-message auth. Coordinator, mobile, and paired tokens
      // grant WS access (with different write rights, below); subtask tokens
      // are denied.
      if (msg.type === 'auth') {
        const tokenType = classifyCandidate(msg.token);
        if (tokenType === 'coordinator' || tokenType === 'mobile' || tokenType === 'paired') {
          authenticatedClients.add(ws);
          clientTokenTypes.set(ws, tokenType);
          if (tokenType === 'paired') {
            clientPairedHashes.set(ws, createHash('sha256').update(msg.token).digest());
          }
          const timer = authTimers.get(ws);
          if (timer) clearTimeout(timer);
          const list = agentList();
          ws.send(JSON.stringify({ type: 'agents', list } satisfies ServerMessage));
          ws.send(
            JSON.stringify({ type: 'addresses', ...networkBaseUrls() } satisfies ServerMessage),
          );
        } else {
          ws.close(4001, 'Unauthorized');
        }
        return;
      }

      // Reject messages from unauthenticated clients
      if (!authenticatedClients.has(ws)) {
        ws.close(4001, 'Unauthorized');
        return;
      }

      // Write rights by token class. The mobile token travels in a QR-code
      // URL over plain HTTP, so it is view-only: anything that can capture
      // that URL must not be able to type into a shell on this machine.
      // Typing (`input`) needs the paired token — the phone proved it can
      // read the pairing PIN off the desktop screen. Resize (desktop owns the
      // geometry) and kill stay coordinator-only.
      const tokenType = clientTokenTypes.get(ws);
      if (
        (msg.type === 'input' || msg.type === 'chat-action') &&
        tokenType !== 'coordinator' &&
        tokenType !== 'paired'
      ) {
        ws.close(4003, 'Pairing required');
        return;
      }
      // A viewing phone may size or scroll the terminal once paired: both change
      // what the desktop pane shows, and typing already needs the same trust.
      if (
        (msg.type === 'view-size' || msg.type === 'scroll') &&
        tokenType !== 'coordinator' &&
        tokenType !== 'paired'
      ) {
        ws.close(4003, 'Pairing required');
        return;
      }
      if ((msg.type === 'resize' || msg.type === 'kill') && tokenType !== 'coordinator') {
        ws.close(4003, 'Forbidden');
        return;
      }

      switch (msg.type) {
        case 'chat-subscribe':
          clientChats.get(ws)?.subscribe(msg.agentId);
          break;

        case 'chat-unsubscribe':
          clientChats.get(ws)?.unsubscribe(msg.agentId);
          break;

        case 'chat-action': {
          const reply = (ok: boolean, error?: string) => {
            if (ws.readyState !== WebSocket.OPEN) return;
            ws.send(
              JSON.stringify({
                type: 'input-result',
                requestId: msg.requestId,
                ok,
                error,
              } satisfies ServerMessage),
            );
          };
          if (!opts.chats) {
            reply(false, 'Chat is not available from this computer.');
            break;
          }
          // From a paired phone only: these count as the user's own words.
          const projectId =
            tokenType === 'paired' && msg.action === 'send'
              ? projectOfChat(msg.agentId)
              : undefined;
          (projectId
            ? sendChatToProjectChat(projectId, msg.params.text)
            : runRemoteChatAction(opts.chats, msg)
          ).then(
            () => reply(true),
            (error: unknown) =>
              reply(false, error instanceof Error ? error.message : String(error)),
          );
          break;
        }

        case 'input': {
          const reply = (ok: boolean, error?: string) => {
            if (msg.requestId && ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: 'input-result',
                  requestId: msg.requestId,
                  ok,
                  error,
                } satisfies ServerMessage),
              );
            }
          };
          input.send(msg, reply);
          break;
        }

        case 'resize':
          try {
            resizeAgent(msg.agentId, msg.cols, msg.rows);
          } catch {
            /* agent gone */
          }
          break;

        case 'view-size': {
          const size =
            msg.cols !== undefined && msg.rows !== undefined
              ? { cols: msg.cols, rows: msg.rows }
              : null;
          // The last phone to size an agent owns it; only the owner hands it back.
          if (!size && viewSizeOwners.get(msg.agentId) !== ws) break;
          try {
            setAgentRemoteSize(msg.agentId, size);
            if (size) viewSizeOwners.set(msg.agentId, ws);
            else viewSizeOwners.delete(msg.agentId);
          } catch {
            viewSizeOwners.delete(msg.agentId);
          }
          break;
        }

        case 'scroll':
          scrollAgent(msg.agentId, msg.lines, msg.col, msg.row);
          break;

        case 'kill':
          try {
            killAgent(msg.agentId);
          } catch {
            /* agent gone */
          }
          break;

        case 'subscribe':
          streams.subscribe(ws, msg.agentId);
          break;

        case 'unsubscribe':
          streams.unsubscribe(ws, msg.agentId);
          break;
      }
    });

    ws.on('close', () => {
      for (const [agentId, owner] of viewSizeOwners) {
        if (owner !== ws) continue;
        viewSizeOwners.delete(agentId);
        try {
          setAgentRemoteSize(agentId, null);
        } catch {
          /* agent gone */
        }
      }
      authenticatedClients.delete(ws);
      clientTokenTypes.delete(ws);
      clientPairedHashes.delete(ws);
      const timer = authTimers.get(ws);
      if (timer) clearTimeout(timer);
      streams.close(ws);
      clientChats.get(ws)?.dispose();
    });
  });

  // ws forwards HTTP server errors to itself before the HTTP startup listener
  // runs. Handle that event so a port collision can reject startup and let the
  // caller try the next port, instead of throwing and leaving startup pending.
  wss.on('error', (err) => {
    console.error('[remote] Server error:', err.message);
  });

  return {
    connectedClients: () => authenticatedClients.size,
    /** Every agent a connected client shows, as a terminal or a chat. */
    shownAgentIds: () =>
      [...authenticatedClients].flatMap((ws) => [
        ...streams.wantedAgentIds(ws),
        ...(clientChats.get(ws)?.agentIds() ?? []),
      ]),
    terminateAll: (): void => {
      for (const client of wss.clients) client.terminate();
    },
    close: (): void => {
      input.stop();
      unsubSpawn();
      unsubExit();
      unsubListChanged();
      unsubChats();
      clearInterval(heartbeat);
      for (const client of wss.clients) client.close();
      wss.close();
    },
  };
}
