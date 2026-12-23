import test from 'node:test';
import assert from 'node:assert/strict';
import { findInterfaces, isClientAllowed, isHostAllowed, isOriginAllowed } from '../server/network.js';

const v4 = (address, netmask = '255.255.255.0', internal = false) => ({ family: 'IPv4', address, netmask, internal });
const home = [{ name: 'wlan0', address: '192.168.1.20', netmask: '255.255.255.0' }];

test('uses private IPv4 addresses of physical interfaces only', () => {
  const found = findInterfaces({
    lo: [v4('127.0.0.1', '255.0.0.0', true)],
    eth0: [v4('192.168.1.10'), { family: 'IPv6', address: 'fd00::1', internal: false }],
    wlan0: [v4('192.168.1.20')],
    wwan0: [v4('81.2.3.4')],
    vpn0: [v4('10.8.0.2', '255.255.255.255')],
  }, (name) => name !== 'vpn0');
  assert.deepEqual(found.map((i) => i.address), ['192.168.1.10', '192.168.1.20']);
});

test('accepts only loopback and the same subnet', () => {
  for (const ip of ['127.0.0.1', '192.168.1.99', '::ffff:192.168.1.99']) assert.ok(isClientAllowed(ip, home), ip);
  for (const ip of ['192.168.2.1', '10.0.0.1', '8.8.8.8', '::1', '', undefined, '192.168.1.999']) {
    assert.equal(isClientAllowed(ip, home), false, ip);
  }
});

test('accepts only its own names in Host', () => {
  for (const host of ['192.168.1.20:8000', 'localhost:8000', '127.0.0.1:8000']) assert.ok(isHostAllowed(host, home, 8000), host);
  for (const host of ['evil.com:8000', '192.168.1.21:8000', '192.168.1.20', '192.168.1.20:80', 'localhost:8000.evil.com', '[::1]:8000', '', undefined]) {
    assert.equal(isHostAllowed(host, home, 8000), false, host);
  }
  assert.ok(isHostAllowed('192.168.1.20', home, 80));
});

test('Origin must match the page\'s own server', () => {
  assert.ok(isOriginAllowed('http://192.168.1.20:8000', '192.168.1.20:8000'));
  for (const origin of ['http://evil.com', 'https://192.168.1.20:8000', 'http://192.168.1.20:8001', 'null', undefined]) {
    assert.equal(isOriginAllowed(origin, '192.168.1.20:8000'), false, origin);
  }
});
