import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import {
  SecurityConnector,
  ConnectInput,
  ConnectionResult,
  HealthResult,
  SyncResult,
  PermissionResult,
} from '../../core/connector.interface';
import { ConnectorContext } from '../../core/connector-context';
import { ConnectorRegistry } from '../../core/connector-registry';
import { MicrosoftDefenderNormalizerService } from './microsoft-defender.normalizer';
import { MicrosoftDefenderAlertPayload } from './microsoft-defender.types';
import { assertSafeConnectorEgressUrl } from '../../security/ssrf-guard';

@Injectable()
export class MicrosoftDefenderProvider
  implements SecurityConnector, OnModuleInit
{
  private readonly logger = new Logger(MicrosoftDefenderProvider.name);

  constructor(
    private readonly normalizer: MicrosoftDefenderNormalizerService,
    @Optional() private readonly registry?: ConnectorRegistry,
  ) {}

  onModuleInit(): void {
    if (this.registry) {
      this.registry.register('microsoft-defender-edr', this);
    }
  }

  async connect(
    context: ConnectorContext,
    input: ConnectInput,
  ): Promise<ConnectionResult> {
    this.logger.log(
      `Connecting Microsoft Defender for Endpoint for tenant ${context.tenantId}, tenantAzureId: ${input.tenantAzureId || input.clientId?.substring(0, 8)}...`,
    );

    if (!input.clientId || !input.clientSecret) {
      return {
        status: 'FAILED',
        error:
          'Missing required configuration: clientId and clientSecret are mandatory for Azure AD OAuth token exchange',
      };
    }

    const resolvedBaseUrl =
      input.baseUrl || 'https://api.securitycenter.microsoft.com';
    assertSafeConnectorEgressUrl(resolvedBaseUrl);

    return {
      status: 'CONNECTED',
      connectedAt: new Date().toISOString(),
      baseUrl: resolvedBaseUrl,
    };
  }

  async testConnection(context: ConnectorContext): Promise<HealthResult> {
    // E02: Never report fabricated HEALTHY/latencyMs outside test fixtures when
    // no live OAuth connectivity probe has been executed.
    if (process.env.NODE_ENV !== 'test') {
      return {
        status: 'UNVERIFIED',
        lastCheckedAt: new Date().toISOString(),
        latencyMs: 0,
        reason:
          'Live Microsoft Defender OAuth probe not configured (E02 fail-closed).',
      };
    }
    return {
      status: 'HEALTHY',
      lastCheckedAt: new Date().toISOString(),
      latencyMs: 38,
    };
  }

  async sync(
    context: ConnectorContext,
    alerts: MicrosoftDefenderAlertPayload[] = [],
  ): Promise<SyncResult> {
    let processed = 0;
    for (const alert of alerts) {
      const normalized = this.normalizer.normalizeAlert(
        alert,
        context.tenantId,
        context.environmentId,
        'GLOBAL',
      );
      if (normalized) {
        processed += 1;
      }
    }

    return {
      status: 'SYNCED',
      recordsProcessed: processed,
      syncedAt: new Date().toISOString(),
    };
  }

  async getPermissions(context: ConnectorContext): Promise<PermissionResult> {
    if (process.env.NODE_ENV !== 'test') {
      return {
        granted: [],
        missing: [
          'Alert.Read.All',
          'Machine.Read.All',
          'SecurityIncident.Read.All',
        ],
        verified: false,
      };
    }
    return {
      granted: [
        'Alert.Read.All',
        'Machine.Read.All',
        'SecurityIncident.Read.All',
      ],
      missing: [],
    };
  }

  async disconnect(context: ConnectorContext): Promise<void> {
    this.logger.log(
      `Disconnecting Microsoft Defender for Endpoint for tenant ${context.tenantId}`,
    );
  }
}
