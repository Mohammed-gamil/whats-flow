import {
  OpenWaClient,
  sanitizeGatewayUrl,
  buildGatewayHeaders,
  parseNestJsError,
} from '@/lib/openwa-client';

describe('OpenWA Client & Helper Utilities', () => {
  it('should sanitize gateway base URL cleanly', () => {
    expect(sanitizeGatewayUrl('http://localhost:2785')).toBe('http://localhost:2785/api');
    expect(sanitizeGatewayUrl('http://localhost:2785/')).toBe('http://localhost:2785/api');

    const prevAllowlist = process.env.ALLOWED_GATEWAY_HOSTS;
    process.env.ALLOWED_GATEWAY_HOSTS = '192.168.1.50';
    try {
      expect(sanitizeGatewayUrl('http://192.168.1.50:2785/api')).toBe('http://192.168.1.50:2785/api');
    } finally {
      if (prevAllowlist === undefined) {
        delete process.env.ALLOWED_GATEWAY_HOSTS;
      } else {
        process.env.ALLOWED_GATEWAY_HOSTS = prevAllowlist;
      }
    }
  });

  it('should reject non-allowlisted, metadata, and non-http(s) gateway URLs', () => {
    expect(() => sanitizeGatewayUrl('http://169.254.169.254/latest/meta-data')).toThrow();
    expect(() => sanitizeGatewayUrl('http://evil.example.com:2785')).toThrow();
    expect(() => sanitizeGatewayUrl('file:///etc/passwd')).toThrow();
    expect(() => sanitizeGatewayUrl('javascript:alert(1)')).toThrow();
  });

  it('should attach X-API-Key header and NEVER use query parameters', () => {
    const headers = buildGatewayHeaders('secret_test_key_123');
    expect(headers['X-API-Key']).toBe('secret_test_key_123');
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('should format NestJS error response shapes properly', () => {
    const singleMsgErr = {
      response: {
        status: 400,
        data: {
          statusCode: 400,
          message: 'phoneNumber must be digits only in international format',
          error: 'Bad Request',
        },
      },
    };
    expect(parseNestJsError(singleMsgErr)).toBe(
      'phoneNumber must be digits only in international format'
    );

    const arrayMsgErr = {
      response: {
        status: 400,
        data: {
          statusCode: 400,
          message: [
            'name can only contain letters, numbers, and hyphens',
            'name must be longer than 3 characters',
          ],
          error: 'Bad Request',
        },
      },
    };
    expect(parseNestJsError(arrayMsgErr)).toContain(
      'name can only contain letters, numbers, and hyphens'
    );
    expect(parseNestJsError(arrayMsgErr)).toContain('name must be longer than 3 characters');
  });

  it('should forward AbortSignal in fetchQrCode and rethrow AbortError without wrapping', async () => {
    const originalFetch = global.fetch;
    const controller = new AbortController();
    const abortError = new Error('The user aborted a request.');
    abortError.name = 'AbortError';

    const mockFetch = jest.fn((_url: unknown, init?: RequestInit) => {
      expect(init?.signal).toBe(controller.signal);
      return Promise.reject(abortError);
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    try {
      const client = new OpenWaClient();
      controller.abort();

      let caught: unknown;
      try {
        await client.fetchQrCode('session-123', controller.signal);
      } catch (err) {
        caught = err;
      }

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(caught).toBe(abortError);
      expect((caught as Error).name).toBe('AbortError');
    } finally {
      global.fetch = originalFetch;
    }
  });
});
