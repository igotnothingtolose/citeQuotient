import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/**
 * The fetcher reads addresses taken from AI answers and from customers' own websites, so it must
 * never reach a private network: not the worker's own host, not Railway's private network (Redis
 * lives there), not a cloud metadata address. Every address a host name resolves to is checked
 * when the connection is made, so a name that later resolves elsewhere cannot slip through.
 */

const blocked = new BlockList();
const IPV4_RANGES: readonly [string, number][] = [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, including cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved and broadcast
];
const IPV6_RANGES: readonly [string, number][] = [
  ['::', 96], // unspecified, loopback (::1) and the deprecated IPv4-compatible addresses
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48], // local NAT64
  ['100::', 64], // discard
  ['2001::', 23], // IETF protocol assignments, Teredo
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4
  ['fc00::', 7], // unique local, such as Railway's private network
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
];
// Node's BlockList checks an IPv4-mapped IPv6 address (::ffff:10.0.0.1) against the IPv4 rules,
// so the mapped range needs no rule of its own (one would match every IPv4 address).
for (const [network, prefix] of IPV4_RANGES) blocked.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of IPV6_RANGES) blocked.addSubnet(network, prefix, 'ipv6');

/** True for an address on the public internet; false for private, local and reserved ones. */
export function isPublicAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, '');
  const family = isIP(bare);
  if (family === 4) return !blocked.check(bare, 'ipv4');
  if (family === 6) return !blocked.check(bare, 'ipv6');
  return false;
}

/** The connection was refused because the host is, or resolves to, a private address. */
export class PrivateAddressError extends Error {
  readonly code = 'ERR_PRIVATE_ADDRESS';
  constructor(host: string) {
    super(`${host} is not a public address`);
    this.name = 'PrivateAddressError';
  }
}

export type AddressPolicy = (address: string) => boolean;

/**
 * A DNS lookup for `http.request` that refuses a host when any address it resolves to fails the
 * policy (tests allow the loopback address their own server listens on).
 */
export function guardedLookup(allowed: AddressPolicy = isPublicAddress): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(
      hostname,
      { all: true, family: options.family ?? 0, hints: options.hints },
      (error, addresses) => {
        if (error) {
          callback(error, '', 0);
          return;
        }
        const list = addresses;
        const first = list[0];
        if (!first) {
          callback(Object.assign(new Error(`${hostname} has no address`), { code: 'ENOTFOUND' }), '', 0);
          return;
        }
        if (list.some((entry) => !allowed(entry.address))) {
          callback(new PrivateAddressError(hostname), '', 0);
          return;
        }
        if (options.all) {
          (callback as unknown as (error: null, addresses: LookupAddress[]) => void)(null, list);
        } else {
          callback(null, first.address, first.family);
        }
      },
    );
  };
}
