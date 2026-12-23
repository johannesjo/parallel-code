/** One remembered phone as stored on disk. Only the token's hash persists; the token stays on the phone. */
export interface StoredPairedDevice {
  hash: string;
  name?: string;
  pairedAt?: number;
}

/** A paired phone as the desktop UI sees it: no hash, no token, only an opaque per-run ID. */
export interface PairedDeviceInfo {
  id: string;
  /** Null for phones paired before names were recorded. */
  name: string | null;
  pairedAt: number | null;
  /** False for "this session only" phones, which are forgotten on restart. */
  remembered: boolean;
  connected: boolean;
}

const MAX_NAME_LENGTH = 60;
const HASH_PATTERN = /^[a-f0-9]{64}$/;

// eslint-disable-next-line no-control-regex -- the name comes from a request header
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g;
const cleanName = (value: string) =>
  value.replace(CONTROL_CHARACTERS, '').trim().slice(0, MAX_NAME_LENGTH);

function parseEntry(entry: unknown): StoredPairedDevice {
  // Files written before names were recorded hold bare hashes.
  if (typeof entry === 'string' && HASH_PATTERN.test(entry)) return { hash: entry };
  if (!entry || typeof entry !== 'object') throw new Error('Invalid remembered phone');
  const { hash, name, pairedAt } = entry as Record<string, unknown>;
  if (typeof hash !== 'string' || !HASH_PATTERN.test(hash))
    throw new Error('Invalid remembered phone');
  const device: StoredPairedDevice = { hash };
  // A damaged label must not cost the phone its access.
  const cleaned = typeof name === 'string' ? cleanName(name) : '';
  if (cleaned) device.name = cleaned;
  if (typeof pairedAt === 'number' && Number.isFinite(pairedAt) && pairedAt > 0)
    device.pairedAt = pairedAt;
  return device;
}

/** Parse the remembered-phones file, old (bare hashes) and current format alike; throws when damaged. */
export function parsePairedDevicesFile(stored: unknown): StoredPairedDevice[] {
  if (!Array.isArray(stored)) throw new Error('Invalid remembered phone credentials');
  return stored.map(parseEntry);
}

function platformName(ua: string): string | null {
  if (/\biPhone\b/.test(ua)) return 'iPhone';
  if (/\biPad\b/.test(ua)) return 'iPad';
  const android = /Android [\d.]+; (?:Mobile; )?([^;)]+?)(?: Build\/[^;)]*)?\)/.exec(ua);
  // Chrome's reduced user agent replaces the model with "K"; Firefox names no model.
  if (android && android[1] !== 'K' && !/^rv:/.test(android[1])) return android[1];
  if (/Android/.test(ua)) return 'Android';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Linux/.test(ua)) return 'Linux';
  return null;
}

function browserName(ua: string): string | null {
  if (/EdgA?\//.test(ua)) return 'Edge';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox';
  if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return null;
}

/** A label for the phone that paired, such as "iPhone · Safari", from its User-Agent header. */
export function deviceNameFromUserAgent(userAgent: unknown): string {
  if (typeof userAgent !== 'string' || !userAgent) return 'Phone';
  // The native Android app talks to the desktop through OkHttp.
  if (/^okhttp\//i.test(userAgent)) return 'Android app';
  const parts = [platformName(userAgent), browserName(userAgent)].filter(Boolean);
  return cleanName(parts.join(' · ')) || 'Phone';
}
