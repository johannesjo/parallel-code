import { WebSocket } from 'ws';
import {
  getAgentCols,
  getAgentRows,
  getAgentScrollback,
  subscribeToAgent,
  subscribeToAgentRendered,
  unsubscribeFromAgent,
} from '../ipc/pty.js';
import type { ServerMessage } from './protocol.js';

// A phone on a slow link cannot drain a full conversation every frame interval;
// past this backlog, chat frames wait rather than pile up in the send buffer.
export const SOCKET_BACKLOG_BYTES = 1024 * 1024;
const MAX_AGENT_SUBSCRIPTIONS = 256;

/** Which terminals each phone socket streams. */
export function createTerminalStreams() {
  const clientSubs = new WeakMap<WebSocket, Map<string, (data: string) => void>>();
  // The agents each client asked to stream; unlike clientSubs, this outlives the PTY.
  const clientWants = new WeakMap<WebSocket, Set<string>>();

  /**
   * Stream an agent's terminal to a phone, starting from its rendered snapshot.
   * Also runs again when the agent's PTY respawns under the same ID (switching
   * a task back from chat to terminal), since the old PTY's subscribers die with it.
   */
  function streamAgent(ws: WebSocket, agentId: string): void {
    const subs = clientSubs.get(ws);
    const sendScrollback = (data: string, cols: number, rows: number) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(
        JSON.stringify({
          type: 'scrollback',
          agentId,
          data,
          cols,
          rows,
        } satisfies ServerMessage),
      );
    };
    const sendRawScrollback = () => {
      const scrollback = getAgentScrollback(agentId);
      if (scrollback) sendScrollback(scrollback, getAgentCols(agentId), getAgentRows(agentId));
    };
    const cb = (encoded: string) => {
      if (ws.readyState === WebSocket.OPEN) {
        if (ws.bufferedAmount > SOCKET_BACKLOG_BYTES) {
          // Terminal chunks cannot be skipped safely. Release the queued bytes;
          // the phone reconnects and resets its terminal from scrollback replay.
          ws.terminate();
          return;
        }
        ws.send(
          JSON.stringify({
            type: 'output',
            agentId,
            data: encoded,
          } satisfies ServerMessage),
        );
      }
    };
    // Phones get the rendered screen and history; a live agent's raw
    // replay can be nothing but repaints of its last screen.
    const subscriber = subscribeToAgentRendered(
      agentId,
      (snapshot) => {
        if (snapshot) sendScrollback(snapshot.data, snapshot.cols, snapshot.rows);
        else sendRawScrollback();
      },
      {
        onOutput: cb,
        onResize: (cols, rows) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          ws.send(
            JSON.stringify({ type: 'terminal-size', agentId, cols, rows } satisfies ServerMessage),
          );
        },
      },
    );
    if (subscriber) {
      subs?.set(agentId, subscriber);
    } else {
      // Not a live PTY session: replay what is left, as before.
      sendRawScrollback();
      if (subscribeToAgent(agentId, cb)) subs?.set(agentId, cb);
    }
  }

  function subscribe(ws: WebSocket, agentId: string): void {
    const wants = clientWants.get(ws);
    // Wants outlive their agents, so cap them: a phone streams a handful of agents, and
    // any string is accepted as an id.
    if (!wants || (wants.size >= MAX_AGENT_SUBSCRIPTIONS && !wants.has(agentId))) return;
    wants.add(agentId);
    if (clientSubs.get(ws)?.has(agentId)) return;
    streamAgent(ws, agentId);
  }

  function unsubscribe(ws: WebSocket, agentId: string): void {
    clientWants.get(ws)?.delete(agentId);
    const subs = clientSubs.get(ws);
    const cb = subs?.get(agentId);
    if (cb) {
      unsubscribeFromAgent(agentId, cb);
      subs?.delete(agentId);
    }
  }

  /** Stream a respawned agent again to a client that asked for it. */
  function restart(ws: WebSocket, agentId: string): void {
    if (!clientWants.get(ws)?.has(agentId)) return;
    const stale = clientSubs.get(ws)?.get(agentId);
    if (stale) unsubscribeFromAgent(agentId, stale);
    clientSubs.get(ws)?.delete(agentId);
    streamAgent(ws, agentId);
  }

  return {
    open: (ws: WebSocket): void => {
      clientSubs.set(ws, new Map());
      clientWants.set(ws, new Set());
    },
    subscribe,
    unsubscribe,
    restart,
    /** Drop an exited agent's subscription; the client's wish to stream it stays. */
    forget: (ws: WebSocket, agentId: string): void => {
      clientSubs.get(ws)?.delete(agentId);
    },
    wantedAgentIds: (ws: WebSocket): string[] => [...(clientWants.get(ws) ?? [])],
    close: (ws: WebSocket): void => {
      const subs = clientSubs.get(ws);
      if (subs) {
        for (const [agentId, cb] of subs) {
          unsubscribeFromAgent(agentId, cb);
        }
      }
    },
  };
}
