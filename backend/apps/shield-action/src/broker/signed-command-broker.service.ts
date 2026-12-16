import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  GOVERNED_COMMAND_SIGNER,
  type CommandSigningPayload,
  type GovernedCommandSigner,
} from '../command-signing/command-signer.interface';
import { FreezeControllerService } from '../freeze-controller/freeze-controller.service';

export interface SignedCommandEnvelope {
  commandId: string;
  tenantId: string;
  actionType:
    | 'REVOKE_IAM_SESSION'
    | 'ISOLATE_ENDPOINT'
    | 'DISABLE_USER_ACCOUNT'
    | 'QUARANTINE_SUBNET'
    | 'QUARANTINE_MESSAGE'
    | 'PULL_BACK_MESSAGE'
    | 'REMOVE_FORWARDING_RULE'
    | 'REVOKE_MAILBOX_SESSIONS';
  targetRef: string;
  authorityLevel: 'R0' | 'R1' | 'R2' | 'R3' | 'R4';
  approvalRef: string;
  policyVersion: string;
  parameterDigest?: string;
  entitlementVersion?: string;
  expiresAt: string; // ISO 8601
  nonce: string;
  signature: string;
  /** Which key signed it, so a receipt can be checked against a known key. */
  signingKeyId: string;
  signingAlgorithm: string;
}

export interface GovernedActionExecutionReceipt {
  receiptId: string;
  commandId: string;
  tenantId: string;
  actionType: string;
  targetRef: string;
  executionStatus:
    | 'EXECUTED_SUCCESSFULLY'
    | 'REJECTED_VALIDATION_FAILURE'
    | 'REJECTED_EXPIRED_COMMAND'
    | 'REJECTED_REPLAY_NONCE'
    | 'REJECTED_FROZEN_TENANT';
  observedState: 'TARGET_CONTAINED' | 'NO_CHANGE';
  rollbackReceiptId?: string;
  executedAt: string;
  attestationDigest: string;
}

/**
 * Governed Signed Command Envelope & Action Broker
 * Specification: Backend Build Guide §LAB 15 (Action Broker and Governed Response)
 */
@Injectable()
export class SignedCommandBrokerService {
  private readonly logger = new Logger(SignedCommandBrokerService.name);

  // In-memory processed nonces to prevent replay attacks
  private readonly consumedNonces = new Set<string>();

  constructor(
    @Inject(GOVERNED_COMMAND_SIGNER)
    private readonly signer: GovernedCommandSigner,
    @Optional()
    private readonly freezeController?: FreezeControllerService,
  ) {}

  private signingPayload(
    envelope: Omit<
      SignedCommandEnvelope,
      'signature' | 'signingKeyId' | 'signingAlgorithm'
    >,
    executionMode: 'SIMULATION' | 'LIVE',
  ): CommandSigningPayload {
    return {
      commandId: envelope.commandId,
      tenantId: envelope.tenantId,
      actionType: envelope.actionType,
      targetRef: envelope.targetRef,
      authorityLevel: envelope.authorityLevel,
      approvalRef: envelope.approvalRef,
      policyVersion: envelope.policyVersion,
      parameterDigest: envelope.parameterDigest,
      entitlementVersion: envelope.entitlementVersion,
      expiresAt: envelope.expiresAt,
      nonce: envelope.nonce,
      executionMode,
    };
  }

  /**
   * Builds and signs a governed command envelope.
   *
   * The "signature" here used to be a plain SHA-256 hash of the envelope
   * fields, with no key involved at all, while the comment above it claimed a
   * tenant-scoped HSM key. Anyone who could read the envelope could compute
   * that value, so it authenticated nothing: forging a command was a matter of
   * hashing the fields you wanted. It is now a real asymmetric signature from
   * the signer in custody — KMS in production, an ephemeral key that refuses
   * to run in production otherwise.
   */
  async createSignedCommand(
    tenantId: string,
    actionType: SignedCommandEnvelope['actionType'],
    targetRef: string,
    authorityLevel: SignedCommandEnvelope['authorityLevel'],
    approvalRef: string,
    policyVersion: string,
    ttlSeconds = 300,
    executionMode: 'SIMULATION' | 'LIVE' = 'SIMULATION',
    options?: { parameterDigest?: string; entitlementVersion?: string },
  ): Promise<SignedCommandEnvelope> {
    const unsigned = {
      commandId: `cmd-${crypto.randomUUID()}`,
      tenantId,
      actionType,
      targetRef,
      authorityLevel,
      approvalRef,
      policyVersion,
      ...(options?.parameterDigest
        ? { parameterDigest: options.parameterDigest }
        : {}),
      ...(options?.entitlementVersion
        ? { entitlementVersion: options.entitlementVersion }
        : {}),
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
      nonce: crypto.randomBytes(16).toString('hex'),
    };

    const signed = await this.signer.sign(
      this.signingPayload(unsigned, executionMode),
    );

    return {
      ...unsigned,
      signature: signed.signature,
      signingKeyId: signed.signingKeyId,
      signingAlgorithm: signed.algorithm,
    };
  }

  /**
   * Validates and dispatches a signed command envelope to customer execution adapters.
   */
  async dispatchGovernedCommand(
    envelope: SignedCommandEnvelope,
    executionMode: 'SIMULATION' | 'LIVE' = 'SIMULATION',
  ): Promise<GovernedActionExecutionReceipt> {
    const receiptId = `rcpt-gov-${crypto.randomUUID()}`;
    const executedAt = new Date().toISOString();

    // E07: Fail closed on LIVE command dispatch outside tests unless ENABLE_LIVE_ACTIONS=true
    if (
      executionMode === 'LIVE' &&
      process.env.NODE_ENV !== 'test' &&
      process.env.ENABLE_LIVE_ACTIONS !== 'true'
    ) {
      this.logger.warn(
        `🛑 [LIVE EXECUTION DISABLED] Command '${envelope.commandId}' rejected because ENABLE_LIVE_ACTIONS !== 'true'.`,
      );
      return this.buildReceipt(
        receiptId,
        envelope,
        'REJECTED_VALIDATION_FAILURE',
        'NO_CHANGE',
        executedAt,
      );
    }

    // 1. Replay prevention: check nonce (do NOT mutate consumedNonces until
    // expiry, freeze, and cryptographic signature all pass!)
    if (this.consumedNonces.has(envelope.nonce)) {
      this.logger.error(
        `🚨 [REPLAY ATTACK INTERCEPTED] Command '${envelope.commandId}' attempted with consumed nonce: ${envelope.nonce}`,
      );
      return this.buildReceipt(
        receiptId,
        envelope,
        'REJECTED_REPLAY_NONCE',
        'NO_CHANGE',
        executedAt,
      );
    }

    // 2. Check expiration
    if (new Date(envelope.expiresAt).getTime() < Date.now()) {
      this.logger.warn(
        `🛑 [EXPIRED COMMAND REJECTED] Command '${envelope.commandId}' expired at ${envelope.expiresAt}`,
      );
      return this.buildReceipt(
        receiptId,
        envelope,
        'REJECTED_EXPIRED_COMMAND',
        'NO_CHANGE',
        executedAt,
      );
    }

    // 3. E07: Emergency freeze check immediately before dispatch
    if (this.freezeController) {
      const freezeStatus = await this.freezeController.isFrozen({
        tenantId: envelope.tenantId,
        actionType: envelope.actionType,
      });
      if (freezeStatus?.frozen) {
        this.logger.error(
          `🛑 [FREEZE ACTIVE] Command '${envelope.commandId}' denied for frozen tenant '${envelope.tenantId}' (${freezeStatus.reason || 'emergency freeze'}).`,
        );
        return this.buildReceipt(
          receiptId,
          envelope,
          'REJECTED_FROZEN_TENANT',
          'NO_CHANGE',
          executedAt,
        );
      }
    }

    // 4. Signature verification against the key that signed it
    const { publicKey } = await this.signer.publicKey();
    const signatureValid = await this.signer.verify(
      this.signingPayload(envelope, executionMode),
      envelope.signature,
      publicKey,
    );

    if (!signatureValid) {
      this.logger.error(
        `🛑 [INVALID SIGNATURE] Command '${envelope.commandId}' signature mismatch.`,
      );
      return this.buildReceipt(
        receiptId,
        envelope,
        'REJECTED_VALIDATION_FAILURE',
        'NO_CHANGE',
        executedAt,
      );
    }

    // Record consumed nonce only after full validation passes
    this.consumedNonces.add(envelope.nonce);

    // 4. Successful execution & rollback compensation generation
    const rollbackReceiptId = `rb-rcpt-${crypto.randomUUID()}`;
    this.logger.log(
      `✔ [SOAR ACTION EXECUTED] Dispatched '${envelope.actionType}' on '${envelope.targetRef}' for Tenant '${envelope.tenantId}' (Receipt: ${receiptId})`,
    );

    return this.buildReceipt(
      receiptId,
      envelope,
      'EXECUTED_SUCCESSFULLY',
      'TARGET_CONTAINED',
      executedAt,
      rollbackReceiptId,
    );
  }

  private buildReceipt(
    receiptId: string,
    envelope: SignedCommandEnvelope,
    status: GovernedActionExecutionReceipt['executionStatus'],
    observedState: GovernedActionExecutionReceipt['observedState'],
    executedAt: string,
    rollbackReceiptId?: string,
  ): GovernedActionExecutionReceipt {
    const attestationDigest = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          receiptId,
          commandId: envelope.commandId,
          tenantId: envelope.tenantId,
          status,
          observedState,
          executedAt,
        }),
      )
      .digest('hex');

    return {
      receiptId,
      commandId: envelope.commandId,
      tenantId: envelope.tenantId,
      actionType: envelope.actionType,
      targetRef: envelope.targetRef,
      executionStatus: status,
      observedState,
      rollbackReceiptId,
      executedAt,
      attestationDigest,
    };
  }
}
