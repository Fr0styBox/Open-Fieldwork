import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clientAddress,
  isTrustedProxy,
  normalizeAddress,
  refreshTrustedHosts,
  resetTrustedProxies,
  trustedProxies,
  trustedProxiesConfig,
} from './client-address';

// Behind Docker the API's peer is the web container, not loopback.
const request = (ip: string, forwarded?: string) => ({
  ip,
  headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded },
});

test('client address: loopback still forwards (local development); other peers are themselves unless trusted', () => {
  resetTrustedProxies();
  trustedProxies({});
  assert.equal(clientAddress(request('127.0.0.1', '203.0.113.9')), '203.0.113.9');
  assert.equal(
    clientAddress(request('::ffff:127.0.0.1', '203.0.113.9, 172.20.0.1')),
    '172.20.0.1',
    'the right-most untrusted entry: 172.20.0.1 is not a trusted proxy here',
  );
  assert.equal(
    clientAddress(request('127.0.0.1', '198.51.100.66, 203.0.113.9')),
    '203.0.113.9',
    'a value the client sent ahead of the appended address is never used',
  );
  assert.equal(
    clientAddress(request('127.0.0.1', ['198.51.100.66', '203.0.113.9'] as unknown as string)),
    '203.0.113.9',
    'repeated headers read as one list',
  );
  assert.equal(clientAddress(request('::1', '2001:db8::7')), '2001:db8::7');
  assert.equal(
    clientAddress(request('172.20.0.3', '203.0.113.9')),
    '172.20.0.3',
    'an untrusted peer cannot choose its address',
  );
  assert.equal(
    clientAddress(request('127.0.0.1', 'not-an-address')),
    '127.0.0.1',
    'a forwarded value that is not an IP address is ignored',
  );
  assert.equal(clientAddress(request('127.0.0.1')), '127.0.0.1');
  assert.equal(
    clientAddress({ ip: undefined as unknown as string, headers: {}, socket: { remoteAddress: '::ffff:10.1.2.3' } }),
    '10.1.2.3',
  );
  assert.equal(normalizeAddress(' ::FFFF:10.0.0.5 '), '10.0.0.5');
});

test('client address: TRUSTED_PROXIES addresses and ranges', () => {
  const trusted = trustedProxiesConfig({ TRUSTED_PROXIES: '172.20.0.3, 10.8.0.0/16, 2001:db8::1' });
  assert.equal(isTrustedProxy('::ffff:172.20.0.3', trusted), true);
  assert.equal(isTrustedProxy('10.8.255.4', trusted), true);
  assert.equal(isTrustedProxy('10.9.0.1', trusted), false);
  assert.equal(isTrustedProxy('2001:db8::1', trusted), true);
  assert.equal(isTrustedProxy('127.0.0.1', trusted), true, 'loopback is always the local web server');
  assert.deepEqual(trustedProxiesConfig({ TRUSTED_PROXIES: '0.0.0.0/0' }).ranges, [{ base: 0, mask: 0 }]);
  // A chain of trusted proxies hands over hop by hop to the first untrusted address.
  assert.equal(clientAddress(request('127.0.0.1', '198.51.100.66, 198.51.100.7, 10.8.0.2'), trusted), '198.51.100.7');
  assert.equal(
    clientAddress(request('127.0.0.1', '10.8.0.9, 10.8.0.2'), trusted),
    '10.8.0.9',
    'every hop trusted: the left-most',
  );
  assert.equal(
    clientAddress(request('127.0.0.1', '198.51.100.7, junk, 10.8.0.2'), trusted),
    '10.8.0.2',
    'a malformed hop stops at the proxy that forwarded it',
  );
  for (const wrong of ['web container', '10.0.0.0/33', 'http://web', '10.0.0.0/8/1'])
    assert.throws(() => trustedProxiesConfig({ TRUSTED_PROXIES: wrong }), /TRUSTED_PROXIES must be/, wrong);
});

test('client address: a host name is trusted once it resolves (the compose service name web)', async () => {
  resetTrustedProxies();
  let answer: string[] | Error = new Error('not yet');
  const config = trustedProxies({ TRUSTED_PROXIES: 'web' }, async (host) => {
    assert.equal(host, 'web');
    if (answer instanceof Error) throw answer;
    return answer;
  });
  assert.deepEqual(config.hosts, ['web']);
  await refreshTrustedHosts();
  assert.equal(
    clientAddress(request('172.20.0.3', '203.0.113.9')),
    '172.20.0.3',
    'not trusted before the name resolves',
  );
  answer = ['::ffff:172.20.0.3'];
  await refreshTrustedHosts();
  assert.equal(
    clientAddress(request('172.20.0.3', '203.0.113.9')),
    '203.0.113.9',
    'the web container forwards the client address',
  );
  assert.equal(clientAddress(request('172.20.0.4', '203.0.113.9')), '172.20.0.4', 'another container does not');
  answer = new Error('temporarily unresolvable');
  await refreshTrustedHosts();
  assert.equal(
    clientAddress(request('172.20.0.3', '203.0.113.9')),
    '203.0.113.9',
    'a failed lookup keeps the last answer',
  );
  resetTrustedProxies();
});
