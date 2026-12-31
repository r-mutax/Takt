import { EventEmitter } from 'node:events';
import type http from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import {
  createNodeWebFetchTransport,
  DEFAULT_TIMEOUT_MS,
  isBlockedIpAddress,
  MAX_FETCH_BYTES,
  MAX_REDIRECTS,
  validateFetchUrl,
  type DnsAddress,
  type TransportClientRequest,
  type TransportIncomingResponse,
  type TransportRequestFn,
  type TransportRequestOptions,
} from '../src/tools/web-fetch-transport.js';

class MockResponse extends EventEmitter implements TransportIncomingResponse {
  statusCode?: number;
  headers: http.IncomingHttpHeaders;
  destroyed = false;
  resumed = false;
  private readonly emitErrorOnDestroy: boolean;

  constructor(
    statusCode: number,
    headers: http.IncomingHttpHeaders,
    emitErrorOnDestroy = false,
  ) {
    super();
    this.statusCode = statusCode;
    this.headers = headers;
    this.emitErrorOnDestroy = emitErrorOnDestroy;
  }

  resume(): this {
    this.resumed = true;
    return this;
  }

  destroy(error?: Error): this {
    if (!this.destroyed) {
      this.destroyed = true;
      if (this.emitErrorOnDestroy) {
        this.emit('error', error ?? new Error('aborted'));
      }
      this.emit('close');
    }
    return this;
  }
}

class MockRequest extends EventEmitter implements TransportClientRequest {
  destroyed = false;
  ended = false;
  private readonly onEnd?: () => void;

  constructor(onEnd?: () => void) {
    super();
    this.onEnd = onEnd;
  }

  destroy(): this {
    this.destroyed = true;
    return this;
  }

  end(): this {
    this.ended = true;
    this.onEnd?.();
    return this;
  }
}

describe('isBlockedIpAddress', () => {
  it('blocks all specified private, loopback, link-local, CGNAT, special, multicast, and broadcast IPv4 ranges', () => {
    const blockedIpv4 = [
      '0.0.0.0',
      '0.255.255.255',
      '10.0.0.1',
      '10.255.255.254',
      '100.64.0.1',
      '100.127.255.254',
      '127.0.0.1',
      '127.255.255.254',
      '169.254.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.254',
      '192.0.0.1',
      '192.0.0.254',
      '192.168.0.1',
      '192.168.255.254',
      '198.18.0.1',
      '198.19.255.254',
      '224.0.0.1',
      '239.255.255.255',
      '240.0.0.1',
      '255.255.255.255',
    ];

    for (const ip of blockedIpv4) {
      expect(isBlockedIpAddress(ip), `expected ${ip} to be blocked`).toBe(true);
    }
  });

  it('blocks all specified IPv6 special, loopback, mapped, translated, NAT64, Teredo, 6to4, ULA, link/site-local, and multicast ranges', () => {
    const blockedIpv6 = [
      '::',
      '::1',
      '::127.0.0.1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:169.254.169.254',
      '::ffff:8.8.8.8',
      '::ffff:0:127.0.0.1',
      '::ffff:0:7f00:1',
      '64:ff9b::127.0.0.1',
      '64:ff9b::7f00:1',
      '64:ff9b:1::1',
      '100::1',
      '2001:0000:4136:e378:8000:63bf:3fff:fdd2',
      '2001:2::1',
      '2001:db8::1',
      '2002:7f00:0001::1',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      'febf::1',
      'fec0::1',
      'ff02::1',
    ];

    for (const ip of blockedIpv6) {
      expect(isBlockedIpAddress(ip), `expected ${ip} to be blocked`).toBe(true);
    }
  });

  it('fails closed for invalid IPs and IPv6 zone IDs', () => {
    const invalidOrZoned = [
      '',
      'not-an-ip',
      'localhost',
      '999.999.999.999',
      '[::1]',
      ' 93.184.216.34 ',
      'fe80::1%eth0',
      'fe80::1%25eth0',
      '2606:2800:220:1:248:1893:25c8:1946%eth0',
    ];

    for (const ip of invalidOrZoned) {
      expect(isBlockedIpAddress(ip), `expected "${ip}" to be blocked`).toBe(true);
    }
  });

  it('allows public IPv4 and IPv6 addresses', () => {
    const publicIps = [
      '1.1.1.1',
      '8.8.8.8',
      '93.184.216.34',
      '100.63.255.255',
      '100.128.0.0',
      '172.15.255.255',
      '172.32.0.1',
      '192.0.1.1',
      '198.17.255.255',
      '198.20.0.0',
      '2606:2800:220:1:248:1893:25c8:1946',
      '2001:4860:4860::8888',
      '2606:4700:4700::1111',
    ];

    for (const ip of publicIps) {
      expect(isBlockedIpAddress(ip), `expected ${ip} to be allowed`).toBe(false);
    }
  });
});

describe('validateFetchUrl', () => {
  it('accepts canonical public http/https URLs with standard ports and percent-encoded query strings', () => {
    expect(validateFetchUrl('https://example.com/docs?q=100%25').href).toBe(
      'https://example.com/docs?q=100%25',
    );
    expect(validateFetchUrl('http://example.com:80/page').href).toBe(
      'http://example.com/page',
    );
    expect(validateFetchUrl('https://example.com:443/page').href).toBe(
      'https://example.com/page',
    );
    expect(validateFetchUrl('https://93.184.216.34/').href).toBe(
      'https://93.184.216.34/',
    );
    expect(
      validateFetchUrl('https://[2606:2800:220:1:248:1893:25c8:1946]/').href,
    ).toBe('https://[2606:2800:220:1:248:1893:25c8:1946]/');

    // Exact 2048-char boundary succeeds
    const prefix = 'https://example.com/';
    const exactMax = prefix + 'a'.repeat(2048 - prefix.length);
    expect(validateFetchUrl(exactMax).href).toBe(exactMax);
  });

  it('rejects unsupported protocols, overlong URLs, control chars, credentials, zone IDs, non-standard ports, localhost, and blocked IP literals', () => {
    const prefix = 'https://example.com/';
    const overMax = prefix + 'a'.repeat(2049 - prefix.length);

    const invalidUrls = [
      '',
      '   ',
      'not a url',
      'file:///etc/passwd',
      'ftp://example.com/file',
      'javascript:alert(1)',
      'data:text/plain,hello',
      overMax,
      'https://example.com/a\r\nb',
      'https://example.com/a\tb',
      'https://example.com/a\u0000b',
      'https://example.com/a\u0085b',
      'https://user:pass@example.com/',
      'https://user@example.com/',
      'http://[fe80::1%eth0]/',
      'http://[fe80::1%25eth0]/',
      'http://[2606:2800:220:1:248:1893:25c8:1946%25eth0]/',
      'http://example.com:8080/',
      'http://example.com:443/',
      'https://example.com:80/',
      'https://example.com:8443/',
      'http://localhost/',
      'https://LOCALHOST/',
      'http://localhost./',
      'http://localhost../',
      'http://api.localhost/',
      'http://api.localhost./',
      'http://127.0.0.1/',
      'http://127.0.0.1./',
      'http://2130706433/',
      'http://0x7f000001/',
      'http://127.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'http://[::]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:7f00:1]/',
      'http://[64:ff9b::127.0.0.1]/',
      'http://[2002:7f00:1::1]/',
      'http://[fc00::1]/',
    ];

    for (const url of invalidUrls) {
      expect(() => validateFetchUrl(url), `expected "${url}" to fail`).toThrow();
    }
  });

  it('consistently rejects repeated control-character inputs without stateful regex drift', () => {
    for (let i = 0; i < 5; i++) {
      expect(() => validateFetchUrl('https://example.com/bad\nline')).toThrow(
        /control characters/i,
      );
    }
  });
});

describe('createNodeWebFetchTransport', () => {
  it('exports expected default constants', () => {
    expect(MAX_FETCH_BYTES).toBe(512 * 1024);
    expect(DEFAULT_TIMEOUT_MS).toBe(10_000);
    expect(MAX_REDIRECTS).toBe(5);
  });

  it('pins DNS with autoSelectFamily: false, preserves Host & SNI, sends minimal headers, and decodes response', async () => {
    const capturedOptions: TransportRequestOptions[] = [];
    const lookup = vi.fn(
      async (): Promise<DnsAddress[]> => [
        { address: '93.184.216.34', family: 4 },
      ],
    );

    const request: TransportRequestFn = (options, cb) => {
      capturedOptions.push(options);
      const res = new MockResponse(200, {
        'content-type': 'TEXT/HTML; charset=utf-8',
      });
      return new MockRequest(() => {
        cb(res);
        res.emit('data', Buffer.from('<h1>Hello</h1>', 'utf-8'));
        res.emit('end');
      });
    };

    const transport = createNodeWebFetchTransport({ lookup, request });
    const result = await transport.fetch({
      url: 'https://example.com/docs?v=1#frag',
    });

    expect(lookup).toHaveBeenCalledWith('example.com');
    expect(result).toEqual({
      finalUrl: 'https://example.com/docs?v=1#frag',
      status: 200,
      contentType: 'text/html',
      body: '<h1>Hello</h1>',
      truncatedBytes: false,
    });

    expect(capturedOptions).toHaveLength(1);
    const reqOpts = capturedOptions[0];
    expect(reqOpts.protocol).toBe('https:');
    expect(reqOpts.hostname).toBe('example.com');
    expect(reqOpts.port).toBe(443);
    expect(reqOpts.path).toBe('/docs?v=1');
    expect(reqOpts.method).toBe('GET');
    expect(reqOpts.autoSelectFamily).toBe(false);
    expect(reqOpts.servername).toBe('example.com');
    expect(reqOpts.headers).toMatchObject({
      Host: 'example.com',
      'User-Agent': 'takt-web-fetch',
      'Accept-Encoding': 'identity',
    });
    expect(reqOpts.headers.Cookie).toBeUndefined();
    expect(reqOpts.headers.Authorization).toBeUndefined();

    // Verify pinned lookup callback for both single-address and { all: true } modes
    let singleResult: { address: unknown; family: unknown } | undefined;
    reqOpts.lookup('rebound.attacker', {}, (_err, address, family) => {
      singleResult = { address, family };
    });
    expect(singleResult).toEqual({ address: '93.184.216.34', family: 4 });

    let allResult: unknown;
    reqOpts.lookup('rebound.attacker', { all: true }, (_err, addresses) => {
      allResult = addresses;
    });
    expect(allResult).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('skips DNS lookup and omits TLS SNI for direct public IP literals', async () => {
    const lookup = vi.fn(async (): Promise<DnsAddress[]> => []);
    const capturedOptions: TransportRequestOptions[] = [];

    const request: TransportRequestFn = (options, cb) => {
      capturedOptions.push(options);
      const res = new MockResponse(200, { 'content-type': 'application/json' });
      return new MockRequest(() => {
        cb(res);
        res.emit('data', Buffer.from('{"ok":true}'));
        res.emit('end');
      });
    };

    const transport = createNodeWebFetchTransport({ lookup, request });
    const result = await transport.fetch({
      url: 'https://[2606:2800:220:1:248:1893:25c8:1946]/api',
    });

    expect(lookup).not.toHaveBeenCalled();
    expect(result.body).toBe('{"ok":true}');
    expect(capturedOptions[0].hostname).toBe(
      '2606:2800:220:1:248:1893:25c8:1946',
    );
    expect(capturedOptions[0].headers.Host).toBe(
      '[2606:2800:220:1:248:1893:25c8:1946]',
    );
    expect(capturedOptions[0].servername).toBeUndefined();
    expect(capturedOptions[0].autoSelectFamily).toBe(false);
  });

  it('rejects DNS responses that are empty or contain any blocked IP among multiple records', async () => {
    const request = vi.fn<TransportRequestFn>();

    const emptyTransport = createNodeWebFetchTransport({
      lookup: async () => [],
      request,
    });
    await expect(
      emptyTransport.fetch({ url: 'https://example.com/' }),
    ).rejects.toThrow(/no addresses/i);

    const mixedTransport = createNodeWebFetchTransport({
      lookup: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ],
      request,
    });
    await expect(
      mixedTransport.fetch({ url: 'https://dual.example.com/' }),
    ).rejects.toThrow(/blocked IP/i);

    expect(request).not.toHaveBeenCalled();
  });

  it('follows valid redirects (including http->https upgrade) and re-validates every hop', async () => {
    const lookup = vi.fn(async (host: string): Promise<DnsAddress[]> => {
      if (host === 'start.example.com') {
        return [{ address: '93.184.216.34', family: 4 }];
      }
      return [{ address: '1.1.1.1', family: 4 }];
    });

    let hop = 0;
    const request: TransportRequestFn = (_options, cb) => {
      hop += 1;
      if (hop === 1) {
        const res = new MockResponse(301, {
          location: 'https://end.example.com/step2',
        });
        return new MockRequest(() => cb(res));
      }
      if (hop === 2) {
        const res = new MockResponse(307, {
          location: '/final',
        });
        return new MockRequest(() => cb(res));
      }
      const res = new MockResponse(200, { 'content-type': 'text/plain' });
      return new MockRequest(() => {
        cb(res);
        res.emit('data', Buffer.from('done'));
        res.emit('end');
      });
    };

    const transport = createNodeWebFetchTransport({ lookup, request });
    const result = await transport.fetch({ url: 'http://start.example.com/' });

    expect(result).toEqual({
      finalUrl: 'https://end.example.com/final',
      status: 200,
      contentType: 'text/plain',
      body: 'done',
      truncatedBytes: false,
    });
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  it('blocks https: -> http: redirect downgrades and redirects to blocked hosts/ports/IPs', async () => {
    const lookup = async (): Promise<DnsAddress[]> => [
      { address: '93.184.216.34', family: 4 },
    ];

    const makeRedirectTransport = (location: string) =>
      createNodeWebFetchTransport({
        lookup,
        request: (_options, cb) => {
          const res = new MockResponse(302, { location });
          return new MockRequest(() => cb(res));
        },
      });

    await expect(
      makeRedirectTransport('http://example.com/insecure').fetch({
        url: 'https://example.com/start',
      }),
    ).rejects.toThrow(/downgrade/i);

    await expect(
      makeRedirectTransport('https://127.0.0.1/secret').fetch({
        url: 'https://example.com/start',
      }),
    ).rejects.toThrow(/Blocked IP/i);

    await expect(
      makeRedirectTransport('https://localhost./secret').fetch({
        url: 'https://example.com/start',
      }),
    ).rejects.toThrow(/Blocked hostname/i);

    await expect(
      makeRedirectTransport('https://example.com:8443/secret').fetch({
        url: 'https://example.com/start',
      }),
    ).rejects.toThrow(/Port 8443/i);
  });

  it('enforces max redirect hops and rejects redirects missing Location', async () => {
    const lookup = async (): Promise<DnsAddress[]> => [
      { address: '93.184.216.34', family: 4 },
    ];

    const loopTransport = createNodeWebFetchTransport({
      lookup,
      request: (_options, cb) => {
        const res = new MockResponse(302, { location: '/next' });
        return new MockRequest(() => cb(res));
      },
    });

    await expect(
      loopTransport.fetch({ url: 'https://example.com/0', maxRedirects: 5 }),
    ).rejects.toThrow(/Too many redirects \(max 5\)/i);

    const missingLocationTransport = createNodeWebFetchTransport({
      lookup,
      request: (_options, cb) => {
        const res = new MockResponse(302, {});
        return new MockRequest(() => cb(res));
      },
    });

    await expect(
      missingLocationTransport.fetch({ url: 'https://example.com/' }),
    ).rejects.toThrow(/Location/i);
  });

  it('enforces a single cumulative timeout across DNS, redirect hops, and body streaming', async () => {
    let clock = 1000;
    const now = () => clock;

    const lookup = async (): Promise<DnsAddress[]> => {
      clock += 3000;
      return [{ address: '93.184.216.34', family: 4 }];
    };

    let hop = 0;
    const request: TransportRequestFn = (_options, cb) => {
      hop += 1;
      clock += 3000;
      const res = new MockResponse(302, { location: `/hop-${hop}` });
      return new MockRequest(() => cb(res));
    };

    const transport = createNodeWebFetchTransport({ lookup, now, request });
    // Hop 1 consumes 3000 (DNS) + 3000 (req) = 6000ms; hop 2 consumes +3000 (DNS) + 3000 (req) > 10_000ms
    await expect(
      transport.fetch({ url: 'https://example.com/', timeoutMs: 10_000 }),
    ).rejects.toThrow(/timed out after 10000ms/i);
  });

  it('times out a stalled async body stream cleanly', async () => {
    let createdReq: MockRequest | undefined;
    let createdRes: MockResponse | undefined;

    const transport = createNodeWebFetchTransport({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      request: (_options, cb) => {
        createdRes = new MockResponse(200, { 'content-type': 'text/plain' });
        createdReq = new MockRequest(() => {
          cb(createdRes!);
          // Never emit 'end'
        });
        return createdReq;
      },
    });

    await expect(
      transport.fetch({ url: 'https://example.com/slow', timeoutMs: 30 }),
    ).rejects.toThrow(/timed out after 30ms/i);
    expect(createdRes?.destroyed).toBe(true);
    expect(createdReq?.destroyed).toBe(true);
  });

  it('rejects non-2xx statuses, non-identity Content-Encoding, and disallowed Content-Type', async () => {
    const lookup = async (): Promise<DnsAddress[]> => [
      { address: '93.184.216.34', family: 4 },
    ];

    const makeTransport = (
      status: number,
      headers: http.IncomingHttpHeaders,
    ) =>
      createNodeWebFetchTransport({
        lookup,
        request: (_options, cb) => {
          const res = new MockResponse(status, headers);
          return new MockRequest(() => cb(res));
        },
      });

    await expect(
      makeTransport(404, { 'content-type': 'text/plain' }).fetch({
        url: 'https://example.com/missing',
      }),
    ).rejects.toThrow('HTTP 404');

    await expect(
      makeTransport(503, { 'content-type': 'text/plain' }).fetch({
        url: 'https://example.com/down',
      }),
    ).rejects.toThrow('HTTP 503');

    await expect(
      makeTransport(200, {
        'content-type': 'text/html',
        'content-encoding': 'gzip',
      }).fetch({ url: 'https://example.com/gz' }),
    ).rejects.toThrow(/Content-Encoding/i);

    await expect(
      makeTransport(200, {
        'content-type': 'text/html',
        'content-encoding': 'identity, br',
      }).fetch({ url: 'https://example.com/br' }),
    ).rejects.toThrow(/Content-Encoding/i);

    for (const badType of [
      'application/octet-stream',
      'image/png',
      'application/pdf',
      'text/',
      undefined,
    ]) {
      const headers: http.IncomingHttpHeaders =
        badType === undefined ? {} : { 'content-type': badType };
      await expect(
        makeTransport(200, headers).fetch({ url: 'https://example.com/bin' }),
      ).rejects.toThrow(/Content-Type/i);
    }

    // Verify allowlisted MIME types pass
    for (const okType of [
      'text/plain',
      'text/markdown; charset=utf-8',
      'application/json; charset=utf-8',
      'application/xml',
      'application/xhtml+xml',
    ]) {
      const transport = createNodeWebFetchTransport({
        lookup,
        request: (_options, cb) => {
          const res = new MockResponse(200, {
            'content-type': okType,
            'content-encoding': 'identity',
          });
          return new MockRequest(() => {
            cb(res);
            res.emit('data', Buffer.from('ok'));
            res.emit('end');
          });
        },
      });
      const out = await transport.fetch({ url: 'https://example.com/ok' });
      expect(out.body).toBe('ok');
    }
  });

  it('truncates cleanly at 512 KiB across multibyte UTF-8 boundaries without stream teardown errors', async () => {
    const lookup = async (): Promise<DnsAddress[]> => [
      { address: '93.184.216.34', family: 4 },
    ];

    // Place a 3-byte UTF-8 char ('あ' = E3 81 82) straddling the exact 512 KiB boundary
    // Bytes 0..524285 = 'a' (524,286 bytes), then 'あ' (3 bytes -> bytes 524,286..524,288)
    const prefix = Buffer.alloc(MAX_FETCH_BYTES - 2, 0x61); // 'a'
    const multibyte = Buffer.from('あextra', 'utf-8');
    let mockRes: MockResponse | undefined;
    let mockReq: MockRequest | undefined;

    const transport = createNodeWebFetchTransport({
      lookup,
      request: (_options, cb) => {
        // emitErrorOnDestroy = true simulates real Node stream abort noise on destroy()
        mockRes = new MockResponse(
          200,
          { 'content-type': 'text/html; charset=utf-8' },
          true,
        );
        mockReq = new MockRequest(() => {
          cb(mockRes!);
          mockRes!.emit('data', prefix);
          mockRes!.emit('data', multibyte);
          mockRes!.emit('end');
        });
        return mockReq;
      },
    });

    const result = await transport.fetch({ url: 'https://example.com/large' });

    expect(result.truncatedBytes).toBe(true);
    expect(mockRes?.destroyed).toBe(true);
    expect(mockReq?.destroyed).toBe(true);
    // Prefix intact + trailing partial UTF-8 sequence cleanly decoded as replacement char
    expect(result.body.startsWith('a'.repeat(100))).toBe(true);
    expect(result.body.length).toBe(MAX_FETCH_BYTES - 2 + 1);
    expect(result.body.endsWith('\uFFFD')).toBe(true);
  });

  it('decodes multibyte UTF-8 characters split across chunks intact when within maxBytes', async () => {
    const emoji = Buffer.from('Hello 🚀 World', 'utf-8');
    // Split right in the middle of the 4-byte 🚀 sequence
    const splitAt = 8;
    const chunk1 = emoji.subarray(0, splitAt);
    const chunk2 = emoji.subarray(splitAt);

    const transport = createNodeWebFetchTransport({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      request: (_options, cb) => {
        const res = new MockResponse(200, { 'content-type': 'text/plain' });
        return new MockRequest(() => {
          cb(res);
          res.emit('data', chunk1);
          res.emit('data', chunk2);
          res.emit('end');
        });
      },
    });

    const result = await transport.fetch({
      url: 'https://example.com/utf8',
      maxBytes: emoji.length,
    });
    expect(result.truncatedBytes).toBe(false);
    expect(result.body).toBe('Hello 🚀 World');
  });

  it('aborts immediately with AbortError before DNS or request when signal is pre-aborted', async () => {
    const lookup = vi.fn(async (): Promise<DnsAddress[]> => [
      { address: '93.184.216.34', family: 4 },
    ]);
    const request = vi.fn<TransportRequestFn>();
    const transport = createNodeWebFetchTransport({ lookup, request });

    const controller = new AbortController();
    controller.abort();

    await expect(
      transport.fetch({
        url: 'https://example.com/pre-aborted',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    await expect(
      transport.fetch({
        url: 'https://93.184.216.34/pre-aborted-ip',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(lookup).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('aborts immediately while DNS lookup is pending and cleans up the abort listener', async () => {
    let rejectLookup: ((err: Error) => void) | undefined;
    const lookup = vi.fn(
      () =>
        new Promise<DnsAddress[]>((_resolve, reject) => {
          rejectLookup = reject;
        }),
    );
    const request = vi.fn<TransportRequestFn>();
    const transport = createNodeWebFetchTransport({ lookup, request });

    const controller = new AbortController();
    const addSpy = vi.spyOn(controller.signal, 'addEventListener');
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

    const promise = transport.fetch({
      url: 'https://example.com/slow-dns',
      signal: controller.signal,
    });

    // Wait a microtask so lookup() has been invoked and listener registered
    await Promise.resolve();
    controller.abort(new Error('cancelled during dns'));

    await expect(promise).rejects.toMatchObject({
      name: 'AbortError',
      message: 'cancelled during dns',
    });
    expect(request).not.toHaveBeenCalled();
    expect(addSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy).toHaveBeenCalledTimes(1);

    // Ensure late rejection of underlying lookup causes no unhandled rejection
    rejectLookup?.(new Error('late dns failure'));
    await Promise.resolve();
  });

  it('aborts cleanly during a redirect hop before issuing the next request', async () => {
    const controller = new AbortController();
    let lookupCount = 0;
    const lookup = vi.fn(async (): Promise<DnsAddress[]> => {
      lookupCount += 1;
      if (lookupCount === 2) {
        controller.abort();
      }
      return [{ address: '93.184.216.34', family: 4 }];
    });

    let hop = 0;
    const request = vi.fn<TransportRequestFn>((_options, cb) => {
      hop += 1;
      const res = new MockResponse(302, { location: '/next' });
      return new MockRequest(() => cb(res));
    });

    const transport = createNodeWebFetchTransport({ lookup, request });
    await expect(
      transport.fetch({
        url: 'https://example.com/start',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(hop).toBe(1);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('aborts mid-stream, destroys req and res, and removes the abort listener', async () => {
    let mockReq: MockRequest | undefined;
    let mockRes: MockResponse | undefined;

    const controller = new AbortController();
    const addSpy = vi.spyOn(controller.signal, 'addEventListener');
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

    const transport = createNodeWebFetchTransport({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      request: (_options, cb) => {
        mockRes = new MockResponse(
          200,
          { 'content-type': 'text/plain' },
          true,
        );
        mockReq = new MockRequest(() => {
          cb(mockRes!);
          mockRes!.emit('data', Buffer.from('partial '));
          controller.abort();
        });
        return mockReq;
      },
    });

    await expect(
      transport.fetch({
        url: 'https://example.com/stream',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(mockReq?.destroyed).toBe(true);
    expect(mockRes?.destroyed).toBe(true);
    expect(removeSpy).toHaveBeenCalledTimes(addSpy.mock.calls.length);
  });

  it('destroys active request if aborted before response headers arrive and cleans up listener on success', async () => {
    let inFlightReq: MockRequest | undefined;
    const inflightController = new AbortController();
    const inflightAddSpy = vi.spyOn(
      inflightController.signal,
      'addEventListener',
    );
    const inflightRemoveSpy = vi.spyOn(
      inflightController.signal,
      'removeEventListener',
    );

    const pendingTransport = createNodeWebFetchTransport({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      request: () => {
        inFlightReq = new MockRequest();
        return inFlightReq;
      },
    });

    const pendingPromise = pendingTransport.fetch({
      url: 'https://example.com/pending',
      signal: inflightController.signal,
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    inflightController.abort();

    await expect(pendingPromise).rejects.toMatchObject({ name: 'AbortError' });
    expect(inFlightReq?.destroyed).toBe(true);
    expect(inflightRemoveSpy).toHaveBeenCalledTimes(
      inflightAddSpy.mock.calls.length,
    );

    // Also verify listener cleanup after a normal successful fetch
    const okController = new AbortController();
    const okAddSpy = vi.spyOn(okController.signal, 'addEventListener');
    const okRemoveSpy = vi.spyOn(okController.signal, 'removeEventListener');

    const okTransport = createNodeWebFetchTransport({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      request: (_options, cb) => {
        const res = new MockResponse(200, { 'content-type': 'text/plain' });
        return new MockRequest(() => {
          cb(res);
          res.emit('data', Buffer.from('done'));
          res.emit('end');
        });
      },
    });

    const okResult = await okTransport.fetch({
      url: 'https://example.com/ok',
      signal: okController.signal,
    });
    expect(okResult.body).toBe('done');
    expect(okAddSpy.mock.calls.length).toBeGreaterThan(0);
    expect(okRemoveSpy).toHaveBeenCalledTimes(okAddSpy.mock.calls.length);
  });
});
