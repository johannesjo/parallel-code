import type { WebSocket } from 'ws';
import { existsSync, readFileSync, rmSync } from 'fs';
import { dirname, join } from 'path';
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'crypto';
import { atomicWriteFileSync } from '../mcp/atomic.js';
import { warn } from '../log.js';
import { createMobilePush } from './push.js';
import {
  type PairedDeviceInfo,
  parsePairedDevicesFile,
  type StoredPairedDevice,
} from './paired-devices.js';

// Device pairing: a mobile client proves it can see the desktop by entering a
// short-lived PIN, which elevates it to a "paired" token allowed to create tasks.
const PAIRING_PIN_TTL_MS = 5 * 60_000;
const PAIRING_MAX_ATTEMPTS = 5;

// Keep at most eight phones. Only hashes persist; bearer credentials stay on the phones.
// Eviction rejects future authentication; existing sockets stay open until reconnect.
const MAX_PAIRED_TOKENS = 8;
/** `id` is random per run, so the desktop UI never sees anything derived from a credential. */
type PairedDevice = Omit<StoredPairedDevice, 'hash'> & {
  id: string;
  hash: Buffer;
  remembered: boolean;
};

export type PhoneAccess = ReturnType<typeof createPhoneAccess>;

/**
 * What lets a phone in, and how each of these ends: the QR code's view-only
 * token, the paired phones' own tokens, and the PIN that pairs a phone.
 */
export function createPhoneAccess() {
  // Rotated when phones are disconnected while canvas agents keep the server running.
  let mobileToken = randomBytes(24).toString('base64url');
  let mobileTokenBuf = Buffer.from(mobileToken);
  // Filled by the sockets module; kept here so that ending a phone's access also closes its sockets.
  const clientTokenTypes = new Map<WebSocket, 'coordinator' | 'mobile' | 'paired'>();
  /** Credential hash of each paired phone's socket, so revoking one phone closes only its sockets. */
  const clientPairedHashes = new Map<WebSocket, Buffer>();

  let pairedDevices: PairedDevice[] = [];
  let pairedDevicesPath: string | undefined;
  const push = createMobilePush((hash) => isPairedToken(Buffer.from(hash, 'hex')));
  const rememberedHexes = () =>
    pairedDevices.filter((d) => d.remembered).map((d) => d.hash.toString('hex'));

  function enableRememberedDevices(filePath: string): void {
    if (pairedDevicesPath === filePath) return;
    let stored: StoredPairedDevice[] = [];
    try {
      if (existsSync(filePath)) {
        stored = parsePairedDevicesFile(JSON.parse(readFileSync(filePath, 'utf8'))).slice(
          -MAX_PAIRED_TOKENS,
        );
      }
    } catch {
      // A damaged/unreadable credential file must not strand a running server.
      // Reject old credentials, but allow fresh PIN pairing to recover access.
      warn(
        'Remote',
        'Could not restore remembered phones. Pair this phone again to restore access.',
      );
    }
    pairedDevicesPath = filePath;
    const restored = stored.map((device) => ({
      ...device,
      id: randomUUID(),
      hash: Buffer.from(device.hash, 'hex'),
      remembered: true,
    }));
    pairedDevices = [...restored, ...pairedDevices].slice(-MAX_PAIRED_TOKENS);
    push.enable(join(dirname(filePath), 'phone-push.json'), rememberedHexes());
  }

  function saveRememberedDevices(devices: readonly PairedDevice[]): void {
    if (!pairedDevicesPath) throw new Error('Remembering devices is unavailable');
    const stored: StoredPairedDevice[] = devices
      .filter((d) => d.remembered)
      .map(({ hash, name, pairedAt }) => ({ hash: hash.toString('hex'), name, pairedAt }));
    atomicWriteFileSync(pairedDevicesPath, JSON.stringify(stored), { mode: 0o600 });
  }

  const describe = (e: unknown) => (e instanceof Error ? e.message : String(e));

  /** Persist a revocation already applied in memory. A file that cannot be rewritten is deleted
   *  instead: a stale file the next run reads back would revive the revoked phone, and an absent
   *  one only means pairing again. Deleting needs a writable directory, which a full disk still
   *  has even when the atomic write's temp file does not. */
  function persistRevocation(): void {
    if (!pairedDevicesPath) return;
    try {
      saveRememberedDevices(pairedDevices);
    } catch (error) {
      try {
        rmSync(pairedDevicesPath, { force: true });
        warn(
          'remote',
          `Could not update the remembered devices file, so it was removed; remembered phones must pair again after a restart: ${describe(error)}`,
        );
      } catch (removeError) {
        warn(
          'remote',
          `Could not update the remembered devices file; revoked phones are refused for this run but the next start will accept them again: ${describe(error)}; ${describe(removeError)}`,
        );
      }
    }
  }

  /** Disconnect every paired phone, session-only ones included. Clearing the credential file
   *  alone would not revoke anything: `isPairedToken` authenticates against `pairedDevices`,
   *  and re-enabling the same file is a no-op, so the file is never re-read. Sockets authenticate
   *  once on connect, so an open one keeps reading output and sending input until it is closed. */
  function revokePairedDevices(): void {
    // Revoke before persisting. A credential file that cannot be written — read-only directory,
    // full disk — must not leave every paired phone holding a working token.
    pairedDevices = [];
    push.revoke();
    for (const [client, type] of clientTokenTypes) if (type === 'paired') client.terminate();
    persistRevocation();
  }

  /** Revoke one phone: its token, its open sockets and its notifications. Others stay paired. */
  function revokePairedDevice(id: string): boolean {
    const device = pairedDevices.find((d) => d.id === id);
    if (!device) return false;
    pairedDevices = pairedDevices.filter((d) => d !== device);
    push.retainOwners();
    for (const [client, hash] of clientPairedHashes) {
      if (hash.equals(device.hash)) client.terminate();
    }
    if (device.remembered) persistRevocation();
    // A phone whose paired token is refused falls back to the QR link's view-only token, so
    // that token goes too. Other paired phones keep their own tokens; phones that only watch
    // through the QR link scan the new code.
    rotateMobileToken();
    return true;
  }

  function listPairedDevices(): PairedDeviceInfo[] {
    const connected = [...clientPairedHashes.values()];
    return pairedDevices.map((d) => ({
      id: d.id,
      name: d.name ?? null,
      pairedAt: d.pairedAt ?? null,
      remembered: d.remembered,
      connected: connected.some((hash) => hash.equals(d.hash)),
    }));
  }

  /** Replace the QR code's view-only token and close the sockets that used it. */
  function rotateMobileToken(): void {
    mobileToken = randomBytes(24).toString('base64url');
    mobileTokenBuf = Buffer.from(mobileToken);
    for (const [client, type] of clientTokenTypes) if (type === 'mobile') client.terminate();
  }

  /** End every phone's access while the server keeps running for canvas agents. */
  function disconnectPhones(): void {
    revokePairedDevices();
    // The QR code's view-only token too: enabling remote access again must not revive
    // a link shared before the disconnect.
    rotateMobileToken();
  }

  // At most one pending PIN at a time — a fresh mint replaces any prior one.
  let pairing: { pinBuf: Buffer; expiresAt: number; attemptsLeft: number } | null = null;
  let stopping = false;

  function isPairedToken(buf: Buffer): boolean {
    // Timing-safe membership check; length guard avoids timingSafeEqual throwing.
    return pairedDevices.some(
      ({ hash }) => hash.length === buf.length && timingSafeEqual(buf, hash),
    );
  }

  function isMobileToken(buf: Buffer): boolean {
    return buf.length === mobileTokenBuf.length && timingSafeEqual(buf, mobileTokenBuf);
  }

  function generatePairingPin(): { pin: string; expiresAt: number } {
    if (stopping) throw new Error('Remote server is stopping');
    // 6-digit zero-padded PIN; single active PIN, short TTL, capped attempts.
    const pin = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = Date.now() + PAIRING_PIN_TTL_MS;
    pairing = { pinBuf: Buffer.from(pin), expiresAt, attemptsLeft: PAIRING_MAX_ATTEMPTS };
    return { pin, expiresAt };
  }

  /** Verify a submitted PIN; on success mints and returns a paired token. */
  function verifyPairingPin(
    submitted: string,
    remember: boolean,
    name: string,
  ): { ok: true; token: string } | { ok: false } {
    if (stopping || !pairing || Date.now() > pairing.expiresAt) {
      pairing = null;
      return { ok: false };
    }
    if (pairing.attemptsLeft <= 0) return { ok: false };
    const submittedBuf = Buffer.from(submitted);
    const match =
      submittedBuf.length === pairing.pinBuf.length &&
      timingSafeEqual(submittedBuf, pairing.pinBuf);
    if (!match) {
      pairing.attemptsLeft -= 1;
      if (pairing.attemptsLeft <= 0) pairing = null;
      return { ok: false };
    }
    pairing = null; // single-use
    const pairedToken = randomBytes(24).toString('base64url');
    const hash = createHash('sha256').update(pairedToken).digest();
    const device = { id: randomUUID(), hash, name, pairedAt: Date.now(), remembered: remember };
    const next = [...pairedDevices, device].slice(-MAX_PAIRED_TOKENS);
    const rememberedCount = (list: PairedDevice[]) => list.filter((d) => d.remembered).length;
    // Saved when this phone is remembered or the cap evicted a remembered one.
    if (remember || rememberedCount(next) !== rememberedCount(pairedDevices)) {
      saveRememberedDevices(next);
    }
    pairedDevices = next;
    push.retainOwners();
    return { ok: true, token: pairedToken };
  }

  function stop(): void {
    // server.close() drains pending HTTP bodies. They must not mint new
    // credentials after explicit disconnect has revoked remembered phones.
    stopping = true;
    push.stop();
    pairing = null;
  }

  return {
    clientTokenTypes,
    clientPairedHashes,
    push,
    mobileToken: () => mobileToken,
    isMobileToken,
    isPairedToken,
    generatePairingPin,
    verifyPairingPin,
    enableRememberedDevices,
    listPairedDevices,
    revokePairedDevice,
    revokePairedDevices,
    disconnectPhones,
    isStopping: () => stopping,
    stop,
  };
}
