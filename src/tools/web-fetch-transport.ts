import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

/** Maximum response body bytes read before truncating and parsing (512 KiB). */
export const MAX_FETCH_BYTES = 512 * 1024;
/** Default cumulative timeout across DNS, all redirects, and body streaming. */
export const DEFAULT_TIMEOUT_MS = 10_000;
/** Default maximum number of manual redirect hops allowed. */
export const MAX_REDIRECTS = 5;

const MAX_URL_LENGTH = 2048;
const USER_AGENT = 'takt-web-fetch';
const ACCEPT_HEADER =
  'text/html, application/xhtml+xml, text/plain, text/markdown, application/json, application/xml;q=0.9, */*;q=0.1';

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const ALLOWED_EXACT_MIMES = new Set([
  'application/json',
  'application/xml',
  'application/xhtml+xml',
]);

// Non-global regexes for boolean validation (never use /g or /y with .test()).
const HAS_CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/;
const HAS_IPV6_ZONE_IN_RAW_URL = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*\[[^\]]*%/;

/** A single resolved DNS IP address and address family. */
export interface DnsAddress {
  address: string;
  family: 4 | 6;
}

/** Injectable async DNS resolver returning all A/AAAA records for a hostname. */
export type DnsLookup = (hostname: string) => Promise<DnsAddress[]>;

/** Input parameters for a single SSRF-safe web fetch operation. */
export interface WebFetchTransportParams {
  url: string;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
}

/** Result returned by WebFetchTransport.fetch(). */
export interface WebFetchTransportResult {
  finalUrl: string;
  status: number;
  contentType: string;
  body: string;
  truncatedBytes: boolean;
}

/** Transport contract for fetching public HTTP/HTTPS resources safely. */
export interface WebFetchTransport {
  fetch(params: WebFetchTransportParams): Promise<WebFetchTransportResult>;
}

/** Minimal response stream interface satisfied by http.IncomingMessage and offline mocks. */
export interface TransportIncomingResponse {
  statusCode?: number;
  headers: http.IncomingHttpHeaders;
  on(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  on(event: 'end', listener: () => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  resume(): unknown;
  destroy(error?: Error): unknown;
}

/** Minimal client request interface satisfied by http.ClientRequest and offline mocks. */
export interface TransportClientRequest {
  on(event: 'error', listener: (err: Error) => void): unknown;
  destroy(error?: Error): unknown;
  end(): unknown;
}

/** Options passed to the underlying HTTP/HTTPS request function. */
export interface TransportRequestOptions {
  protocol: 'http:' | 'https:';
  hostname: string;
  port: number;
  path: string;
  method: 'GET';
  headers: Record<string, string>;
  servername?: string;
  autoSelectFamily: false;
  lookup: net.LookupFunction;
}

/** Injectable low-level HTTP/HTTPS request dispatcher for offline testing. */
export type TransportRequestFn = (
  options: TransportRequestOptions,
  callback: (res: TransportIncomingResponse) => void,
) => TransportClientRequest;

/** Dependency injection options for createNodeWebFetchTransport. */
export interface NodeWebFetchTransportOptions {
  lookup?: DnsLookup;
  now?: () => number;
  request?: TransportRequestFn;
}

function createIpv4SsrfBlockList(): net.BlockList {
  const blockList = new net.BlockList();

  // IPv4 private, loopback, link-local, CGNAT, special-use, multicast, reserved, broadcast
  blockList.addSubnet('0.0.0.0', 8, 'ipv4');
  blockList.addSubnet('10.0.0.0', 8, 'ipv4');
  blockList.addSubnet('100.64.0.0', 10, 'ipv4');
  blockList.addSubnet('127.0.0.0', 8, 'ipv4');
  blockList.addSubnet('169.254.0.0', 16, 'ipv4');
  blockList.addSubnet('172.16.0.0', 12, 'ipv4');
  blockList.addSubnet('192.0.0.0', 24, 'ipv4');
  blockList.addSubnet('192.168.0.0', 16, 'ipv4');
  blockList.addSubnet('198.18.0.0', 15, 'ipv4');
  blockList.addSubnet('224.0.0.0', 4, 'ipv4');
  blockList.addSubnet('240.0.0.0', 4, 'ipv4');
  blockList.addAddress('255.255.255.255', 'ipv4');

  return blockList;
}

function createIpv6SsrfBlockList(): net.BlockList {
  const blockList = new net.BlockList();

  // IPv6 unspecified, loopback, IPv4-compatible/mapped/translated, NAT64, Teredo, 6to4,
  // discard, benchmarking, documentation, ULA, link-local, site-local, multicast.
  // Kept separate from IPV4_BLOCK_LIST because Node's net.BlockList matches IPv4 inputs
  // against IPv6 ::ffff:0:0/96 rules when combined in a single BlockList.
  blockList.addSubnet('::', 96, 'ipv6');
  blockList.addSubnet('::ffff:0:0', 96, 'ipv6');
  blockList.addSubnet('::ffff:0:0:0', 96, 'ipv6');
  blockList.addSubnet('64:ff9b::', 96, 'ipv6');
  blockList.addSubnet('64:ff9b:1::', 48, 'ipv6');
  blockList.addSubnet('100::', 64, 'ipv6');
  blockList.addSubnet('2001:0000::', 32, 'ipv6');
  blockList.addSubnet('2001:2::', 48, 'ipv6');
  blockList.addSubnet('2001:db8::', 32, 'ipv6');
  blockList.addSubnet('2002::', 16, 'ipv6');
  blockList.addSubnet('fc00::', 7, 'ipv6');
  blockList.addSubnet('fe80::', 10, 'ipv6');
  blockList.addSubnet('fec0::', 10, 'ipv6');
  blockList.addSubnet('ff00::', 8, 'ipv6');

  return blockList;
}

const IPV4_SSRF_BLOCK_LIST = createIpv4SsrfBlockList();
const IPV6_SSRF_BLOCK_LIST = createIpv6SsrfBlockList();

/**
 * Fail-closed check determining whether an IP literal is blocked for SSRF safety.
 * Rejects invalid IPs (net.isIP() === 0), zone IDs (%), and all non-public IPv4/IPv6 ranges.
 */
export function isBlockedIpAddress(ip: string): boolean {
  if (typeof ip !== 'string' || ip.length === 0 || ip.includes('%')) {
    return true;
  }
  const family = net.isIP(ip);
  if (family === 4) {
    return IPV4_SSRF_BLOCK_LIST.check(ip, 'ipv4');
  }
  if (family === 6) {
    return IPV6_SSRF_BLOCK_LIST.check(ip, 'ipv6');
  }
  return true;
}

function stripTrailingDots(hostname: string): string {
  return hostname.replace(/\.+$/, '');
}

/**
 * Validates and canonicalizes a URL for SSRF-safe fetching.
 * Throws an Error with a concise explanation if any validation check fails.
 */
export function validateFetchUrl(rawUrl: string): URL {
  if (typeof rawUrl !== 'string') {
    throw new Error('URL must be a non-empty string.');
  }
  if (HAS_CONTROL_CHARS.test(rawUrl)) {
    throw new Error('URL must not contain control characters.');
  }

  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw new Error('URL must be a non-empty string.');
  }
  if (trimmed.length > MAX_URL_LENGTH) {
    throw new Error(
      `URL exceeds maximum length of ${MAX_URL_LENGTH} characters.`,
    );
  }
  if (HAS_IPV6_ZONE_IN_RAW_URL.test(trimmed)) {
    throw new Error('IPv6 zone IDs are not allowed in URLs.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL syntax.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Unsupported protocol "${parsed.protocol}"; only http: and https: are allowed.`,
    );
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('URL must not contain embedded credentials.');
  }

  const expectedPort = parsed.protocol === 'https:' ? '443' : '80';
  if (parsed.port !== '' && parsed.port !== expectedPort) {
    throw new Error(
      `Port ${parsed.port} is not allowed; only standard ports 80 (http) and 443 (https) are permitted.`,
    );
  }

  const rawHostname = parsed.hostname.toLowerCase();
  if (rawHostname.length === 0) {
    throw new Error('URL must include a hostname.');
  }
  if (rawHostname.includes('%')) {
    throw new Error('Invalid hostname: zone IDs or percent-encoding are not allowed.');
  }

  // IPv6 literal hostnames are bracketed by WHATWG URL (e.g. "[::1]").
  if (rawHostname.startsWith('[') && rawHostname.endsWith(']')) {
    const literalIpv6 = rawHostname.slice(1, -1);
    if (isBlockedIpAddress(literalIpv6)) {
      throw new Error(`Blocked IP address: ${literalIpv6}`);
    }
    return parsed;
  }

  const normalizedHost = stripTrailingDots(rawHostname);
  if (normalizedHost.length === 0) {
    throw new Error('URL must include a valid hostname.');
  }

  if (
    normalizedHost === 'localhost' ||
    normalizedHost.endsWith('.localhost')
  ) {
    throw new Error(`Blocked hostname: ${normalizedHost}`);
  }

  // Validate IPv4 literals directly before DNS (WHATWG URL already canonicalizes
  // decimal/octal/hex/short IPv4 forms into dotted-quad notation).
  if (net.isIP(normalizedHost) !== 0) {
    if (isBlockedIpAddress(normalizedHost)) {
      throw new Error(`Blocked IP address: ${normalizedHost}`);
    }
    return parsed;
  }

  return parsed;
}

async function defaultDnsLookup(hostname: string): Promise<DnsAddress[]> {
  const records = await dnsPromises.lookup(hostname, { all: true });
  return records.map((record) => ({
    address: record.address,
    family: record.family === 6 ? 6 : 4,
  }));
}

type PinnedHttpsRequestOptions = https.RequestOptions & {
  autoSelectFamily?: boolean;
};

type PinnedHttpRequestOptions = http.RequestOptions & {
  autoSelectFamily?: boolean;
};

function defaultHttpRequest(
  options: TransportRequestOptions,
  callback: (res: TransportIncomingResponse) => void,
): TransportClientRequest {
  if (options.protocol === 'https:') {
    const reqOptions: PinnedHttpsRequestOptions = {
      hostname: options.hostname,
      port: options.port,
      path: options.path,
      method: options.method,
      headers: options.headers,
      servername: options.servername,
      autoSelectFamily: options.autoSelectFamily,
      lookup: options.lookup,
    };
    return https.request(reqOptions, callback);
  }

  const reqOptions: PinnedHttpRequestOptions = {
    hostname: options.hostname,
    port: options.port,
    path: options.path,
    method: options.method,
    headers: options.headers,
    autoSelectFamily: options.autoSelectFamily,
    lookup: options.lookup,
  };
  return http.request(reqOptions, callback);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function createAbortError(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error && reason.name === 'AbortError') {
    return reason;
  }
  if (isRecord(reason) && reason.name === 'AbortError') {
    const message =
      typeof reason.message === 'string' && reason.message.length > 0
        ? reason.message
        : 'Operation aborted.';
    const error = new Error(message);
    error.name = 'AbortError';
    return error;
  }
  const message =
    reason instanceof Error && reason.message.length > 0
      ? reason.message
      : typeof reason === 'string' && reason.length > 0
        ? reason
        : 'Operation aborted.';
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError(signal);
  }
}

function raceWithDeadline<T>(
  promise: Promise<T>,
  remainingMs: number,
  timeoutMessage: string,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    promise.catch(() => {});
    return Promise.reject(createAbortError(signal));
  }

  if (remainingMs <= 0) {
    promise.catch(() => {});
    return Promise.reject(new Error(timeoutMessage));
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = (): void => {
      if (!settled) {
        settled = true;
        cleanup();
        promise.catch(() => {});
        reject(createAbortError(signal));
      }
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        promise.catch(() => {});
        reject(new Error(timeoutMessage));
      }
    }, remainingMs);

    signal?.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        if (!settled) {
          settled = true;
          cleanup();
          resolve(value);
        }
      },
      (err: unknown) => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(err);
        }
      },
    );
  });
}

function createPinnedLookup(pinned: DnsAddress): net.LookupFunction {
  return (
    _hostname: string,
    options: dns.LookupOptions,
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | dns.LookupAddress[],
      family?: number,
    ) => void,
  ): void => {
    if (typeof options === 'object' && options !== null && options.all) {
      callback(null, [{ address: pinned.address, family: pinned.family }]);
      return;
    }
    callback(null, pinned.address, pinned.family);
  };
}

function parseMimeType(rawHeader: string | string[] | undefined): string {
  const value = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (typeof value !== 'string') {
    return '';
  }
  const semiIndex = value.indexOf(';');
  return (semiIndex === -1 ? value : value.slice(0, semiIndex))
    .trim()
    .toLowerCase();
}

function isAllowedMimeType(mime: string): boolean {
  if (mime.startsWith('text/')) {
    return mime.length > 'text/'.length;
  }
  return ALLOWED_EXACT_MIMES.has(mime);
}

function validateContentEncoding(
  rawHeader: string | string[] | undefined,
): void {
  if (rawHeader === undefined) {
    return;
  }
  const joined = Array.isArray(rawHeader) ? rawHeader.join(',') : rawHeader;
  const tokens = joined
    .split(',')
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0);

  for (const token of tokens) {
    if (token !== 'identity') {
      throw new Error(
        `Unsupported Content-Encoding "${joined.trim()}"; only identity is supported.`,
      );
    }
  }
}

interface SingleHopRedirect {
  kind: 'redirect';
  status: number;
  location: string;
}

interface SingleHopSuccess {
  kind: 'ok';
  status: number;
  contentType: string;
  body: string;
  truncatedBytes: boolean;
}

type SingleHopOutcome = SingleHopRedirect | SingleHopSuccess;

async function resolvePinnedAddress(
  url: URL,
  lookup: DnsLookup,
  deadline: number,
  now: () => number,
  timeoutMessage: string,
  signal?: AbortSignal,
): Promise<{
  pinned: DnsAddress;
  requestHostname: string;
  servername?: string;
}> {
  throwIfAborted(signal);

  const rawHostname = url.hostname.toLowerCase();

  // Direct IPv6 literal
  if (rawHostname.startsWith('[') && rawHostname.endsWith(']')) {
    const literal = rawHostname.slice(1, -1);
    if (isBlockedIpAddress(literal)) {
      throw new Error(`Blocked IP address: ${literal}`);
    }
    return {
      pinned: { address: literal, family: 6 },
      requestHostname: literal,
    };
  }

  const normalizedHost = stripTrailingDots(rawHostname);

  // Direct IPv4 literal
  if (net.isIP(normalizedHost) === 4) {
    if (isBlockedIpAddress(normalizedHost)) {
      throw new Error(`Blocked IP address: ${normalizedHost}`);
    }
    return {
      pinned: { address: normalizedHost, family: 4 },
      requestHostname: normalizedHost,
    };
  }

  throwIfAborted(signal);

  const remainingMs = deadline - now();
  const addresses = await raceWithDeadline(
    lookup(normalizedHost),
    remainingMs,
    timeoutMessage,
    signal,
  );

  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new Error(`DNS lookup for "${normalizedHost}" returned no addresses.`);
  }

  for (const entry of addresses) {
    if (
      (entry.family !== 4 && entry.family !== 6) ||
      net.isIP(entry.address) !== entry.family ||
      isBlockedIpAddress(entry.address)
    ) {
      throw new Error(
        `DNS lookup for "${normalizedHost}" resolved to blocked IP address: ${entry.address}`,
      );
    }
  }

  return {
    pinned: addresses[0],
    requestHostname: normalizedHost,
    servername: url.protocol === 'https:' ? normalizedHost : undefined,
  };
}

function executeSingleHop(
  url: URL,
  pinned: DnsAddress,
  requestHostname: string,
  servername: string | undefined,
  maxBytes: number,
  deadline: number,
  now: () => number,
  timeoutMessage: string,
  requestFn: TransportRequestFn,
  signal?: AbortSignal,
): Promise<SingleHopOutcome> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal));
  }

  const remainingMs = deadline - now();
  if (remainingMs <= 0) {
    return Promise.reject(new Error(timeoutMessage));
  }

  return new Promise<SingleHopOutcome>((resolve, reject) => {
    let settled = false;
    let req: TransportClientRequest | undefined;
    let activeRes: TransportIncomingResponse | undefined;

    const onAbort = (): void => {
      fail(createAbortError(signal));
    };

    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    const fail = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      activeRes?.destroy();
      req?.destroy();
      reject(err);
    };

    const succeed = (outcome: SingleHopOutcome): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(outcome);
    };

    const timer = setTimeout(() => {
      fail(new Error(timeoutMessage));
    }, remainingMs);

    signal?.addEventListener('abort', onAbort, { once: true });

    const protocol = url.protocol === 'https:' ? 'https:' : 'http:';
    const port = protocol === 'https:' ? 443 : 80;
    const path = `${url.pathname}${url.search}`;

    try {
      req = requestFn(
        {
          protocol,
          hostname: requestHostname,
          port,
          path,
          method: 'GET',
          headers: {
            Host: url.host,
            'User-Agent': USER_AGENT,
            Accept: ACCEPT_HEADER,
            'Accept-Encoding': 'identity',
          },
          servername,
          autoSelectFamily: false,
          lookup: createPinnedLookup(pinned),
        },
        (res) => {
          if (settled) {
            res.destroy();
            return;
          }
          activeRes = res;
          res.on('error', (err: Error) => {
            fail(err);
          });

          if (signal?.aborted) {
            fail(createAbortError(signal));
            return;
          }

          if (now() >= deadline) {
            fail(new Error(timeoutMessage));
            return;
          }

          const status = res.statusCode ?? 0;

          if (REDIRECT_STATUS_CODES.has(status)) {
            const rawLocation = res.headers.location;
            const location = Array.isArray(rawLocation)
              ? rawLocation[0]
              : rawLocation;
            res.resume();
            res.destroy();
            if (typeof location !== 'string' || location.trim().length === 0) {
              fail(
                new Error(
                  `Redirect response (HTTP ${status}) is missing a Location header.`,
                ),
              );
              return;
            }
            succeed({ kind: 'redirect', status, location });
            return;
          }

          if (status < 200 || status >= 300) {
            res.resume();
            res.destroy();
            fail(new Error(`HTTP ${status}`));
            return;
          }

          try {
            validateContentEncoding(res.headers['content-encoding']);
          } catch (err: unknown) {
            res.resume();
            res.destroy();
            fail(err instanceof Error ? err : new Error(String(err)));
            return;
          }

          const mime = parseMimeType(res.headers['content-type']);
          if (!isAllowedMimeType(mime)) {
            res.resume();
            res.destroy();
            fail(
              new Error(
                mime.length > 0
                  ? `Unsupported Content-Type "${mime}".`
                  : 'Missing Content-Type header.',
              ),
            );
            return;
          }

          const chunks: Buffer[] = [];
          let totalBytes = 0;

          const finishWithBody = (truncatedBytes: boolean): void => {
            const combined = Buffer.concat(chunks, totalBytes);
            const body = new TextDecoder('utf-8').decode(combined);
            succeed({
              kind: 'ok',
              status,
              contentType: mime,
              body,
              truncatedBytes,
            });
          };

          res.on('data', (chunk: Buffer | string) => {
            if (settled) {
              return;
            }
            if (signal?.aborted) {
              fail(createAbortError(signal));
              return;
            }
            if (now() >= deadline) {
              fail(new Error(timeoutMessage));
              return;
            }

            const buf = Buffer.isBuffer(chunk)
              ? chunk
              : Buffer.from(chunk, 'utf-8');
            if (buf.length === 0) {
              return;
            }

            if (totalBytes + buf.length > maxBytes) {
              const remainingBytes = maxBytes - totalBytes;
              if (remainingBytes > 0) {
                chunks.push(buf.subarray(0, remainingBytes));
                totalBytes = maxBytes;
              }
              // Settle cleanly before destroying the stream so teardown events are ignored.
              finishWithBody(true);
              res.destroy();
              req?.destroy();
              return;
            }

            chunks.push(buf);
            totalBytes += buf.length;
          });

          res.on('end', () => {
            if (settled) {
              return;
            }
            finishWithBody(false);
          });

          res.on('close', () => {
            if (!settled) {
              fail(new Error('Response stream closed prematurely.'));
            }
          });
        },
      );

      req.on('error', (err: Error) => {
        fail(err);
      });

      if (settled) {
        req.destroy();
        return;
      }

      req.end();
    } catch (err: unknown) {
      fail(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/**
 * Creates an SSRF-hardened Node.js HTTP/HTTPS WebFetchTransport with DNS IP pinning,
 * manual redirect validation, cumulative timeout enforcement, and 512 KiB truncate-and-parse.
 */
export function createNodeWebFetchTransport(
  options: NodeWebFetchTransportOptions = {},
): WebFetchTransport {
  const lookup = options.lookup ?? defaultDnsLookup;
  const now = options.now ?? (() => Date.now());
  const requestFn = options.request ?? defaultHttpRequest;

  return {
    async fetch(
      params: WebFetchTransportParams,
    ): Promise<WebFetchTransportResult> {
      const { signal } = params;
      throwIfAborted(signal);

      const timeoutMs = params.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const maxBytes = params.maxBytes ?? MAX_FETCH_BYTES;
      const maxRedirects = params.maxRedirects ?? MAX_REDIRECTS;

      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error('timeoutMs must be a positive finite number.');
      }
      if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
        throw new Error('maxBytes must be a positive integer.');
      }
      if (!Number.isInteger(maxRedirects) || maxRedirects < 0) {
        throw new Error('maxRedirects must be a non-negative integer.');
      }

      const timeoutMessage = `Request timed out after ${timeoutMs}ms.`;
      const deadline = now() + timeoutMs;

      let currentUrl = validateFetchUrl(params.url);
      let redirectsFollowed = 0;

      for (;;) {
        throwIfAborted(signal);

        if (now() >= deadline) {
          throw new Error(timeoutMessage);
        }

        const { pinned, requestHostname, servername } =
          await resolvePinnedAddress(
            currentUrl,
            lookup,
            deadline,
            now,
            timeoutMessage,
            signal,
          );

        throwIfAborted(signal);

        const outcome = await executeSingleHop(
          currentUrl,
          pinned,
          requestHostname,
          servername,
          maxBytes,
          deadline,
          now,
          timeoutMessage,
          requestFn,
          signal,
        );

        if (outcome.kind === 'ok') {
          return {
            finalUrl: currentUrl.href,
            status: outcome.status,
            contentType: outcome.contentType,
            body: outcome.body,
            truncatedBytes: outcome.truncatedBytes,
          };
        }

        throwIfAborted(signal);

        if (redirectsFollowed >= maxRedirects) {
          throw new Error(`Too many redirects (max ${maxRedirects}).`);
        }

        if (HAS_CONTROL_CHARS.test(outcome.location)) {
          throw new Error('Redirect Location header contains control characters.');
        }

        const trimmedLocation = outcome.location.trim();
        if (HAS_IPV6_ZONE_IN_RAW_URL.test(trimmedLocation)) {
          throw new Error('Redirect Location contains a disallowed IPv6 zone ID.');
        }

        let resolvedRedirect: URL;
        try {
          resolvedRedirect = new URL(trimmedLocation, currentUrl);
        } catch {
          throw new Error('Redirect Location header is not a valid URL.');
        }

        if (
          currentUrl.protocol === 'https:' &&
          resolvedRedirect.protocol === 'http:'
        ) {
          throw new Error(
            'Blocked insecure redirect downgrade from https: to http:.',
          );
        }

        currentUrl = validateFetchUrl(resolvedRedirect.href);
        redirectsFollowed += 1;
      }
    },
  };
}
