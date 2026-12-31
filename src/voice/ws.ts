import type { IncomingMessage } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { WebSocketServer, type WebSocket } from 'ws';
import { websocketSignatureUrls, type SignatureValidator } from '../adapters/twilio/signature.js';
import type { ConsentService } from '../consent/service.js';
import type { HandoffController } from '../handoffs/controller.js';
import type { DialogueService } from '../simulation/dialogue-service.js';
import { RelayConnection } from '../simulation/relay-connection.js';
import type { Metrics } from '../observability/metrics.js';
import type { Clock, SessionService, Timers } from '../simulation/session-service.js';
import type { TenantContext } from '../store/types.js';
import { RELAY_WS_PATH } from './webhook.js';

const MAX_PAYLOAD_BYTES = 64 * 1024;

export interface RelayWsDeps {
  wssUrl: string;
  /** G10: finds the call's tenant from the CallSid in the `setup` message. */
  tenant: TenantContext | ((callSid: string) => Promise<TenantContext | undefined>);
  validator: SignatureValidator;
  sessions: SessionService;
  dialogue: DialogueService;
  logger: Logger;
  timers: Timers;
  applicationReconnect: boolean;
  safetyEndDelayMs: number;
  silenceTimeoutMs: number;
  silenceMaxPrompts: number;
  handoffs: HandoffController;
  handoffEndDelayMs: number;
  consent: ConsentService;
  metrics: Metrics;
  maxCallDurationMs: number;
  clock: Clock;
}

function reject(socket: Duplex, status: 403 | 404): void {
  const text = status === 403 ? 'Forbidden' : 'Not Found';
  socket.write(`HTTP/1.1 ${String(status)} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

/**
 * Accepts Conversation Relay WebSocket connections on RELAY_WS_PATH.
 * The X-Twilio-Signature header is validated before the upgrade completes.
 */
export function attachRelayWebSocket(app: FastifyInstance, deps: RelayWsDeps): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  const signatureUrls = websocketSignatureUrls(deps.wssUrl);

  app.server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (req.url ?? '').split('?')[0];
    if (path !== RELAY_WS_PATH) {
      reject(socket, 404);
      return;
    }
    const sig = req.headers['x-twilio-signature'];
    const signature = typeof sig === 'string' ? sig : undefined;
    const matched = signatureUrls.findIndex((u) => deps.validator.isValid(signature, u, {}));
    const upgradeLog = deps.logger.child({ correlationId: `upgrade-${randomUUID()}` });
    if (matched === -1) {
      upgradeLog.warn('relay websocket rejected: invalid or missing signature');
      reject(socket, 403);
      return;
    }
    // Record which URL form Twilio signed, to close open question in integration-evidence.md.
    upgradeLog.info({ signatureUrlForm: matched === 0 ? 'wss' : 'https' }, 'relay websocket signature valid');
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws: WebSocket) => {
    // Until `setup` names the session, the connection logs under its own correlation ID.
    const connectionId = `ws-${randomUUID()}`;
    const connLog = deps.logger.child({ correlationId: connectionId });
    const connection = new RelayConnection({
      tenant: deps.tenant,
      sessions: deps.sessions,
      dialogue: deps.dialogue,
      logger: deps.logger,
      connectionId,
      metrics: deps.metrics,
      maxCallDurationMs: deps.maxCallDurationMs,
      clock: deps.clock,
      timers: deps.timers,
      applicationReconnect: deps.applicationReconnect,
      safetyEndDelayMs: deps.safetyEndDelayMs,
      silenceTimeoutMs: deps.silenceTimeoutMs,
      silenceMaxPrompts: deps.silenceMaxPrompts,
      handoffs: deps.handoffs,
      handoffEndDelayMs: deps.handoffEndDelayMs,
      consent: deps.consent,
      transport: {
        send: (data) => {
          ws.send(data);
        },
        close: (code, reason) => {
          ws.close(code, reason);
        },
      },
    });
    // Process messages in order: each waits for the previous one.
    let chain = Promise.resolve();
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        connLog.warn('binary relay message ignored');
        return;
      }
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data as ArrayBuffer).toString('utf8');
      // An interrupt must reach a streaming turn now, not after it (decision 0016).
      connection.preview(text);
      chain = chain
        .then(() => connection.handleRaw(text))
        .catch((err: unknown) => {
          connLog.error({ err }, 'relay message handling failed');
        });
    });
    ws.on('close', (code) => {
      chain = chain
        .then(() => connection.onClose(code))
        .catch((err: unknown) => {
          connLog.error({ err }, 'relay close handling failed');
        });
    });
    ws.on('error', (err) => {
      connLog.warn({ err }, 'relay websocket error');
    });
  });

  app.addHook('onClose', (_instance, done) => {
    for (const client of wss.clients) client.terminate();
    wss.close(() => {
      done();
    });
  });

  return wss;
}
