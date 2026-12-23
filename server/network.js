// Which addresses to listen on, and which clients, Host and Origin headers to accept.
import fs from 'node:fs';
import os from 'node:os';

export function ipToInt(ip) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip ?? '');
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (parts.some((n) => n > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

export function inSubnet(ip, address, netmask) {
  const [a, b, mask] = [ipToInt(ip), ipToInt(address), ipToInt(netmask)];
  if (a === null || b === null || mask === null) return false;
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}

export function isPrivate(ip) {
  return inSubnet(ip, '10.0.0.0', '255.0.0.0')
    || inSubnet(ip, '172.16.0.0', '255.240.0.0')
    || inSubnet(ip, '192.168.0.0', '255.255.0.0');
}

export function isLoopback(ip) {
  return inSubnet(ip, '127.0.0.0', '255.0.0.0');
}

/** VPNs, containers and bridges have no "device" entry; real network cards do. */
function isPhysical(name) {
  return process.platform !== 'linux' || fs.existsSync(`/sys/class/net/${name}/device`);
}

/** Private IPv4 addresses of physical interfaces: [{ name, address, netmask }]. */
export function findInterfaces(all = os.networkInterfaces(), physical = isPhysical) {
  return Object.entries(all).flatMap(([name, addresses]) => (addresses ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal && isPrivate(a.address) && physical(name))
    .map(({ address, netmask }) => ({ name, address, netmask })));
}

export function isClientAllowed(remoteAddress, interfaces) {
  const ip = (remoteAddress ?? '').replace(/^::ffff:/, '');
  return isLoopback(ip) || interfaces.some((i) => inSubnet(ip, i.address, i.netmask));
}

export function isHostAllowed(host, interfaces, port) {
  const match = /^([a-z0-9.]+)(?::(\d{1,5}))?$/i.exec(host ?? '');
  if (!match) return false;
  if (Number(match[2] ?? 80) !== port) return false;
  const name = match[1].toLowerCase();
  return name === 'localhost' || name === '127.0.0.1' || interfaces.some((i) => i.address === name);
}

/** Pages only ever talk to the server they came from. Call after checking Host. */
export function isOriginAllowed(origin, host) {
  return typeof origin === 'string' && origin === `http://${host}`;
}
