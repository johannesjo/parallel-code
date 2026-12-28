import { type NetworkInterfaceInfo, networkInterfaces } from 'os';

/**
 * Map a server `listen` error to a friendlier one for the UI, turning the
 * cryptic "listen EADDRINUSE 0.0.0.0:7777" into actionable text. Preserves
 * `.code` so the MCP free-port scan can still detect EADDRINUSE and retry.
 */
export function toFriendlyListenError(
  err: NodeJS.ErrnoException,
  port: number,
): NodeJS.ErrnoException {
  if (err.code === 'EADDRINUSE') {
    const friendly = new Error(
      `Port ${port} is already in use — another Parallel Code instance may be running. ` +
        `Close it or free the port, then try again.`,
    ) as NodeJS.ErrnoException;
    friendly.code = 'EADDRINUSE';
    return friendly;
  }
  return err;
}

/** Strip the token query param before logging or displaying a server URL. */
export function redactServerUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.searchParams.delete('token');
    return u.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * Host-only bridges for containers and VMs, which a phone can never reach. Case
 * matters: Windows' "vEthernet" adapters can carry the real LAN.
 */
const VIRTUAL_INTERFACE =
  /^(docker\d|br-|veth|virbr|vmnet|vboxnet|podman|cni|flannel|cali|lxcbr|lxdbr)/;
/** 172.16.0.0/12: Docker's default pool, but also many office networks. */
const PRIVATE_172 = /^172\.(1[6-9]|2\d|3[01])\./;

/**
 * Pick the phone-reachable IPs (WiFi and Tailscale). `lan` lists every local
 * address: a desktop on Wi-Fi and Ethernet has one per interface, and the phone
 * needs the others when the one it saved goes away.
 */
export function pickNetworkIps(nets: NodeJS.Dict<NetworkInterfaceInfo[]>): {
  wifi: string | null;
  tailscale: string | null;
  lan: string[];
} {
  let tailscale: string | null = null;
  const lan: string[] = [];
  // Container networks can also sit on interfaces named otherwise (WSL's vEthernet,
  // for one), so a 172.16/12 address comes last rather than first.
  const lastResort: string[] = [];

  for (const [name, addrs] of Object.entries(nets)) {
    if (VIRTUAL_INTERFACE.test(name)) continue;
    for (const addr of addrs ?? []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('100.')) tailscale ??= addr.address;
      else if (PRIVATE_172.test(addr.address)) lastResort.push(addr.address);
      else lan.push(addr.address);
    }
  }
  lan.push(...lastResort);

  return { wifi: lan[0] ?? null, tailscale, lan };
}

export function getNetworkIps(): { wifi: string | null; tailscale: string | null; lan: string[] } {
  return pickNetworkIps(networkInterfaces());
}
