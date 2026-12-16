import { Injectable, Logger, HttpException, HttpStatus } from '@nestjs/common';
import { assertSafeConnectorEgressUrlResolved } from '../../security/ssrf-guard';

const ALLOWED_GRAPH_HOSTS = new Set([
  'graph.microsoft.com',
  'graph.microsoft.us',
  'dod-graph.microsoft.us',
]);

@Injectable()
export class EntraGraphClient {
  private readonly logger = new Logger(EntraGraphClient.name);
  private readonly baseUrl = 'https://graph.microsoft.com/v1.0';

  /**
   * Performs an authenticated request to the Microsoft Graph API.
   * E02: Enforces SSRF egress validation, strict Microsoft Graph host pinning,
   * and redirect: 'manual' so OAuth bearer tokens cannot be exfiltrated.
   */
  async request(
    endpoint: string,
    accessToken: string,
    options: RequestInit = {},
  ): Promise<any> {
    const url = endpoint.startsWith('http')
      ? endpoint
      : `${this.baseUrl}${endpoint}`;

    const parsed = new URL(url);
    if (!ALLOWED_GRAPH_HOSTS.has(parsed.hostname.toLowerCase())) {
      throw new HttpException(
        `SSRF_EGRESS_BLOCKED: Host '${parsed.hostname}' is not an allowed Microsoft Graph endpoint.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    if (process.env.NODE_ENV !== 'test') {
      await assertSafeConnectorEgressUrlResolved(url);
    }

    const maxRetries = 3;
    let attempt = 0;

    while (attempt < maxRetries) {
      try {
        const response = await fetch(url, {
          ...options,
          redirect: 'manual',
          headers: {
            ...options.headers,
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            Prefer: 'return=minimal', // For performance on delta queries
          },
        });

        if (response.ok) {
          return await response.json();
        }

        // Handle Throttling
        if (response.status === 429) {
          const retryAfter = response.headers.get('Retry-After') || '2';
          const waitMs = parseInt(retryAfter, 10) * 1000;
          this.logger.warn(
            `Rate limited by Microsoft Graph. Retrying after ${waitMs}ms...`,
          );

          await new Promise((res) => setTimeout(res, waitMs));
          attempt++;
          continue;
        }

        const errorBody = await response.text();
        throw new HttpException(
          `Microsoft Graph Error: ${response.status} - ${errorBody}`,
          HttpStatus.BAD_GATEWAY,
        );
      } catch (err) {
        if (err instanceof HttpException) throw err;
        this.logger.error(`Network error reaching Graph API: ${err}`);
        throw new HttpException(
          'Network Error',
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
    }

    throw new HttpException(
      'Max retries exceeded for Graph API',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
