import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ConnectorAuthenticationError } from '../core/connector-errors';

/**
 * Resolves a stored vault-reference string to the actual secret value.
 * `ConnectorCredentialReference.vaultReferenceId` never holds the secret
 * itself — only a reference. This MVP resolves that reference against
 * environment variables (same honest, non-fake-placeholder pattern used
 * for MailService's SMTP credentials); swap for a real vault/KMS client
 * without changing any caller.
 */
const ALLOWED_CREDENTIAL_ENV_PREFIXES = [
  'CONNECTOR_SECRET_',
  'SHIELD_CONNECTOR_',
  'ENTRA_',
  'CROWDSTRIKE_',
  'OKTA_',
  'AWS_CONNECTOR_',
  'GCP_CONNECTOR_',
  'AZURE_CONNECTOR_',
  'GITHUB_CONNECTOR_',
  'VAULT_',
];

const FORBIDDEN_PLATFORM_ENV_KEYS = new Set([
  'DATABASE_URL',
  'DIRECT_URL',
  'JWT_SECRET',
  'JWT_REFRESH_SECRET',
  'DUAL_CUSTODY_SECRET_KEY',
  'TWO_MAN_SIGNING_KEY',
  'METERING_SECRET',
  'WEBHOOK_HMAC_SECRET',
  'NOTIFICATION_WEBHOOK_SECRET',
  'ANCHOR_SIGNING_PRIVATE_KEY_PEM',
  'ANCHOR_PQC_SEED_HEX',
  'REDIS_URL',
  'STRIPE_SECRET_KEY',
  'SMTP_PASS',
]);

@Injectable()
export class CredentialService {
  private readonly logger = new Logger(CredentialService.name);

  constructor(private readonly prisma: PrismaService) {}

  resolveSecret(vaultReferenceId: string): string {
    const normalizedRef = (vaultReferenceId || '').trim();
    if (
      !normalizedRef ||
      FORBIDDEN_PLATFORM_ENV_KEYS.has(normalizedRef) ||
      !ALLOWED_CREDENTIAL_ENV_PREFIXES.some((prefix) =>
        normalizedRef.startsWith(prefix),
      )
    ) {
      throw new ConnectorAuthenticationError(
        `Vault reference '${vaultReferenceId}' is rejected by connector secret allowlist policy (E02)`,
      );
    }

    const value = process.env[normalizedRef];
    if (!value) {
      throw new ConnectorAuthenticationError(
        `Vault reference '${vaultReferenceId}' is not resolvable — no environment value set`,
      );
    }
    return value;
  }

  async getActiveCredential(instanceId: string) {
    const credential = await this.prisma.connectorCredentialReference.findFirst(
      {
        where: { instanceId, status: 'ACTIVE' },
        orderBy: { createdAt: 'desc' },
      },
    );
    if (!credential) {
      throw new ConnectorAuthenticationError(
        `No active credential reference for connector instance '${instanceId}'`,
      );
    }
    return credential;
  }

  async resolveClientSecret(instanceId: string): Promise<string> {
    const credential = await this.getActiveCredential(instanceId);
    return this.resolveSecret(credential.vaultReferenceId);
  }

  async storeCredentialReference(
    tenantId: string,
    instanceId: string,
    vaultReferenceId: string,
    credentialType = 'CLIENT_SECRET',
  ) {
    this.logger.log(
      `Storing credential reference for instance ${instanceId} (${credentialType})`,
    );
    return this.prisma.connectorCredentialReference.create({
      data: {
        tenant_id: tenantId,
        instanceId,
        vaultReferenceId,
        credentialType,
        status: 'ACTIVE',
      },
    });
  }

  async rotateCredential(instanceId: string, newVaultReferenceId: string) {
    const current = await this.prisma.connectorCredentialReference.findFirst({
      where: { instanceId, status: 'ACTIVE' },
    });
    if (current) {
      await this.prisma.connectorCredentialReference.update({
        where: { id: current.id },
        data: { status: 'ROTATED', rotatedAt: new Date() },
      });
    }
    return this.storeCredentialReference(
      current?.tenant_id ?? '',
      instanceId,
      newVaultReferenceId,
      current?.credentialType ?? 'CLIENT_SECRET',
    );
  }
}
