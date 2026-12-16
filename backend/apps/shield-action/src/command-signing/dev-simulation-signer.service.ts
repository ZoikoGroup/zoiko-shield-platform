import { Injectable } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import {
  CommandSigner,
  SignableCommand,
  SignedCommand,
} from './command-signer.interface';

const EPHEMERAL_TEST_SIGNING_KEY = randomBytes(32).toString('hex');

function resolveSimulationSigningKey(): string {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('DevSimulationSigner is prohibited in production');
  }
  const configured = process.env.DEV_SIMULATION_SIGNING_KEY?.trim();
  if (configured) {
    return configured;
  }
  if (process.env.NODE_ENV === 'test') {
    return EPHEMERAL_TEST_SIGNING_KEY;
  }
  throw new Error(
    'DEV_SIMULATION_SIGNING_KEY must be explicitly configured outside test environments (R13).',
  );
}

/**
 * Explicitly named to signal it is never production signing authority.
 * HMAC over the command payload with an explicitly configured dev key or
 * ephemeral test key — never a hardcoded default secret (R13).
 */
@Injectable()
export class DevSimulationSigner implements CommandSigner {
  private material(command: SignableCommand): string {
    return JSON.stringify({
      tenantId: command.tenantId,
      actionCommandId: command.actionCommandId,
      nonce: command.nonce,
      payload: command.payload,
    });
  }

  verify(command: SignableCommand, signature: string): boolean {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('DevSimulationSigner is prohibited in production');
    }
    if (!signature?.startsWith('dev-sim:')) return false;
    const key = resolveSimulationSigningKey();
    const expected = createHmac('sha256', key)
      .update(this.material(command))
      .digest('hex');
    const provided = signature.slice('dev-sim:'.length);
    const expectedBuffer = Buffer.from(expected, 'utf8');
    const providedBuffer = Buffer.from(provided, 'utf8');
    if (expectedBuffer.length !== providedBuffer.length) return false;
    return timingSafeEqual(expectedBuffer, providedBuffer);
  }

  sign(
    command: SignableCommand,
    executionMode: 'SIMULATION' | 'LIVE',
  ): SignedCommand {
    if (executionMode !== 'SIMULATION') {
      throw new Error('DevSimulationSigner cannot sign live commands');
    }
    const key = resolveSimulationSigningKey();
    const signature = createHmac('sha256', key)
      .update(this.material(command))
      .digest('hex');

    return {
      signature: `dev-sim:${signature}`,
      signedBy: 'DevSimulationSigner',
      signedAt: new Date().toISOString(),
    };
  }
}
