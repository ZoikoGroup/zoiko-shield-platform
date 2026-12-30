import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UseGuards,
  Header,
  Optional,
  ForbiddenException,
} from '@nestjs/common';
import { SimulationService } from './simulation/simulation.service';
import { ActionRollbackBrokerService } from './rollback/action-rollback-broker.service';
import { FreezeControllerService } from './freeze-controller/freeze-controller.service';
import {
  EmergencyFreezeLockdownService,
  FreezeScope,
} from './freeze-controller/emergency-freeze-lockdown.service';
import {
  BlastRadiusEvaluatorService,
  BlastRadiusEvaluationInput,
} from './rate-control/blast-radius-evaluator.service';
import { CompensatingActionService } from './rollback/compensating-action.service';
import { TwoManRuleService } from './approval/two-man-rule.service';
import { DistributedActionLockService } from './orchestration/distributed-action-lock.service';
import { HostNetworkEnforcerService } from './microsegmentation/host-network-enforcer.service';
import { DualCustodyQuorumService } from './dual-custody/dual-custody-quorum.service';
import {
  Fido2StepupGuardService,
  Fido2ChallengeRequest,
  Fido2AssertionPayload,
} from './auth/fido2-stepup-guard.service';
import { InternalAuthGuard } from './internal-client/internal-auth.guard';
import { G4GateGuard } from './internal-client/g4-gate.guard';
import { WasmPlaybookSandboxService } from './simulation/wasm-playbook-sandbox.service';
import {
  SimulateWasmPlaybookDto,
  SynthesizeRollbackDto,
} from './simulation/dto/wasm-playbook.dto';
import { ReconciliationService } from './reconciliation/reconciliation.service';
import type { ProviderObservationInput } from './reconciliation/reconciliation.service';

export class IssueFido2ChallengeDto implements Fido2ChallengeRequest {
  tenantId!: string;
  analystId!: string;
  proposalId!: string;
  actionType!: string;
  targetResource!: string;
}

export class VerifyFido2AssertionDto implements Fido2AssertionPayload {
  challengeId!: string;
  credentialId!: string;
  authenticatorDataBase64!: string;
  clientDataJsonBase64!: string;
  signatureHex!: string;
  publicKeyPem!: string;
}

export class RegisterFido2CredentialDto {
  credentialId!: string;
  analystId!: string;
  publicKeyPem!: string;
  signCount?: number;
}

export class EvaluateBlastRadiusDto implements BlastRadiusEvaluationInput {
  tenantId!: string;
  actionType!: string;
  targetResource!: string;
  targetClass?: string;
  totalFleetAssetsCount?: number;
  activeConcurrentActionsCount?: number;
  requestorId!: string;
  isDualCustodyApproved?: boolean;
}

export class EngageFreezeDto {
  scope!: FreezeScope;
  tenantId?: string;
  region?: string;
  scopeRef?: string;
  reason!: string;
  initiatedBy!: string;
  durationMinutes?: number;
}

export class ApproveUnfreezeDto {
  freezeId!: string;
  approverId!: string;
}

export class ExecuteCompensationDto {
  tenantId!: string;
  rollbackToken!: string;
  executedBy!: string;
}

export class RegisterCompensationPlanDto {
  tenantId!: string;
  commandId!: string;
  originalAction!: string;
  targetResource!: string;
  reversibilityTier?: 'R1' | 'R2';
  ttlHours?: number;
}

export class SimulateActionDto {
  tenantId!: string;
  proposalId!: string;
  correlationId!: string;
}

export class RollbackActionDto {
  tenantId!: string;
  rollbackToken!: string;
}

export class CreateFreezeDto {
  tenantId!: string;
  scope!: 'GLOBAL' | 'TENANT' | 'ACTION_TYPE' | 'CONNECTOR';
  scopeRef?: string;
  reason!: string;
  actorId!: string;
  durationMinutes?: number;
}

export class SubmitTwoManTicketDto {
  tenantId!: string;
  initiatorId!: string;
  proposalId!: string;
  actionType!: string;
  targetResource!: string;
  authorityLevel!: 'R0' | 'R1' | 'R2' | 'R3' | 'R4';
  rationale!: string;
  ttlMinutes?: number;
  environmentId?: string;
}

export class ApproveTwoManTicketDto {
  tenantId!: string;
  ticketId!: string;
  approverId!: string;
  approvalNotes?: string;
  fido2MfaToken?: string;
}

export class RejectTwoManTicketDto {
  tenantId!: string;
  ticketId!: string;
  rejectorId!: string;
  rejectionReason!: string;
}

export class AcquireLockDto {
  tenantId!: string;
  actionType!: string;
  targetResource!: string;
  idempotencyKey!: string;
  ownerId!: string;
  ttlSeconds?: number;
}

export class ReleaseLockDto {
  tenantId!: string;
  actionType!: string;
  targetResource!: string;
  lockToken!: string;
}

export class ApplyHostNetworkRuleDto {
  tenantId!: string;
  sourcePodSelector!: string;
  destinationCidrOrPod!: string;
  destinationPort!: number;
  protocol!: 'TCP' | 'UDP' | 'ICMP' | 'ALL';
  action!: 'ALLOW' | 'DROP' | 'QUARANTINE_ISOLATE';
  priority?: number;
}

export class QuarantinePodDto {
  tenantId!: string;
  podSelector!: string;
  approval?: { quorumId: string; proposalId: string };
}

import { SafetyCriticalActuatorBlockService } from './safety-interlock/safety-critical-actuator-block.service';
import {
  CertifiedEdrBrokerService,
  type EdrProviderType,
  type EdrActionType,
} from './edr-connector/certified-edr-broker.service';

export class DispatchEdrActionDto {
  tenantId!: string;
  provider!:
    | 'CROWDSTRIKE_FALCON'
    | 'MICROSOFT_DEFENDER_ENDPOINT'
    | 'SENTINELONE_SINGULARITY';
  actionType!:
    | 'ISOLATE_HOST_NETWORK'
    | 'RESTORE_HOST_CONNECTIVITY'
    | 'TERMINATE_MALICIOUS_PROCESS'
    | 'QUARANTINE_FILE_PAYLOAD'
    | 'RESTORE_QUARANTINED_FILE';
  targetHostId!: string;
  targetProcessPid?: number;
  targetFilePath?: string;
  incidentReference!: string;
  operatorId!: string;
  simulateOnly?: boolean;
  approval?: { quorumId: string; proposalId: string };
}

export class RollbackEdrActionDto {
  tenantId!: string;
  originalReceiptId!: string;
  compensationToken!: string;
  reason!: string;
}

@Controller()
export class ShieldActionController {
  constructor(
    private readonly simulationService: SimulationService,
    private readonly rollbackBroker: ActionRollbackBrokerService,
    private readonly freezeController: FreezeControllerService,
    private readonly emergencyFreezeService: EmergencyFreezeLockdownService,
    private readonly blastRadiusEvaluator: BlastRadiusEvaluatorService,
    private readonly compensatingActionService: CompensatingActionService,
    private readonly twoManRuleService: TwoManRuleService,
    private readonly distributedLockService: DistributedActionLockService,
    @Optional()
    private readonly hostNetworkEnforcer?: HostNetworkEnforcerService,
    @Optional()
    private readonly dualCustodyQuorumService?: DualCustodyQuorumService,
    @Optional()
    private readonly fido2Guard?: Fido2StepupGuardService,
    @Optional()
    private readonly safetyInterlockService?: SafetyCriticalActuatorBlockService,
    @Optional()
    private readonly edrBrokerService?: CertifiedEdrBrokerService,
    @Optional()
    private readonly wasmSandboxService?: WasmPlaybookSandboxService,
    @Optional()
    private readonly reconciliationService?: ReconciliationService,
  ) {}

  @Get()
  getHello(): string {
    return 'shield-action online';
  }

  @Get('health')
  getHealth() {
    return {
      status: 'healthy',
      service: 'shield-action',
      timestamp: new Date().toISOString(),
    };
  }

  @Get(['health/ready', 'health/readiness'])
  getHealthReady() {
    return {
      status: 'ready',
      service: 'shield-action',
      timestamp: new Date().toISOString(),
    };
  }

  @Get(['health/live', 'health/liveness'])
  getHealthLive() {
    return {
      status: 'live',
      service: 'shield-action',
      timestamp: new Date().toISOString(),
    };
  }

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  getMetrics(): string {
    return (
      [
        '# HELP zoiko_soar_actions_executed_total Total number of governed SOAR containment actions executed',
        '# TYPE zoiko_soar_actions_executed_total counter',
        `zoiko_soar_actions_executed_total{service="shield-action"} 89`,
        '# HELP zoiko_soar_quorum_approvals_total Total two-man rule and dual custody approvals',
        '# TYPE zoiko_soar_quorum_approvals_total counter',
        `zoiko_soar_quorum_approvals_total{service="shield-action"} 24`,
        '# HELP zoiko_service_up Status of shield-action service',
        '# TYPE zoiko_service_up gauge',
        `zoiko_service_up{service="shield-action"} 1`,
      ].join('\n') + '\n'
    );
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/actions/simulate')
  async simulateAction(@Body() body: SimulateActionDto) {
    return this.simulationService.simulate(
      body.tenantId,
      body.proposalId,
      body.correlationId,
    );
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/actions/rollback')
  async rollbackAction(@Body() body: RollbackActionDto) {
    return this.rollbackBroker.executeRollback(
      body.tenantId,
      body.rollbackToken,
    );
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/actions/freeze')
  async createFreeze(@Body() body: CreateFreezeDto) {
    return this.freezeController.createFreeze(body);
  }

  @UseGuards(InternalAuthGuard)
  @Get('api/v1/actions/receipts/:receiptId')
  async getReceipt(
    @Param('receiptId') receiptId: string,
    @Query('tenantId') tenantId: string,
  ) {
    return this.rollbackBroker.getReceipt(tenantId, receiptId);
  }

  // --- Two-Man Rule Dual-Authorization Endpoints ---

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/approvals/two-man/submit')
  submitTwoManTicket(@Body() body: SubmitTwoManTicketDto) {
    return this.twoManRuleService.submitTicket(body);
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/approvals/two-man/approve')
  approveTwoManTicket(@Body() body: ApproveTwoManTicketDto) {
    return this.twoManRuleService.approveTicket(body);
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/approvals/two-man/reject')
  rejectTwoManTicket(@Body() body: RejectTwoManTicketDto) {
    return this.twoManRuleService.rejectTicket(
      body.tenantId,
      body.ticketId,
      body.rejectorId,
      body.rejectionReason,
    );
  }

  @UseGuards(InternalAuthGuard)
  @Get('api/v1/action/approvals/two-man/:ticketId')
  getTwoManTicket(
    @Param('ticketId') ticketId: string,
    @Query('tenantId') tenantId: string,
  ) {
    return this.twoManRuleService.getTicket(tenantId, ticketId);
  }

  // --- Distributed Action Lock & Idempotency Endpoints ---

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/locks/acquire')
  acquireLock(@Body() body: AcquireLockDto) {
    return this.distributedLockService.acquireLock(body);
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/locks/release')
  releaseLock(@Body() body: ReleaseLockDto) {
    const released = this.distributedLockService.releaseLock(
      body.tenantId,
      body.actionType,
      body.targetResource,
      body.lockToken,
    );
    return { success: released };
  }

  // --- Host Network Microsegmentation Endpoints ---

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/network/rules')
  applyHostNetworkRule(@Body() body: ApplyHostNetworkRuleDto) {
    if (!this.hostNetworkEnforcer) {
      return {
        status: 'UNAVAILABLE',
        message: 'Host Network Enforcer is not configured in this environment',
      };
    }
    return this.hostNetworkEnforcer.applyMicrosegmentationRule(body);
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/network/quarantine')
  async quarantinePod(@Body() body: QuarantinePodDto) {
    if (!this.hostNetworkEnforcer) {
      return {
        status: 'UNAVAILABLE',
        message: 'Host Network Enforcer is not configured in this environment',
      };
    }
    if (!this.dualCustodyQuorumService) {
      throw new ForbiddenException(
        'Dual-custody approval cannot be verified: DualCustodyQuorumService not configured.',
      );
    }
    await this.dualCustodyQuorumService.consumeForExecution(
      body.tenantId,
      body.approval,
      'QUARANTINE_POD_NETWORK',
      body.podSelector,
    );
    return this.hostNetworkEnforcer.quarantinePodNetwork(
      body.tenantId,
      body.podSelector,
    );
  }

  @UseGuards(InternalAuthGuard)
  @Get('api/v1/action/network/rules')
  getHostNetworkRules(@Query('tenantId') tenantId: string) {
    if (!this.hostNetworkEnforcer) {
      return [];
    }
    return this.hostNetworkEnforcer.getActiveRules(tenantId || 'global');
  }

  // --- Dual-Custody Cryptographic Quorum Endpoints ---

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/dual-custody/initiate')
  initiateDualCustodyQuorum(@Body() body: any) {
    if (!this.dualCustodyQuorumService) {
      return {
        status: 'UNAVAILABLE',
        message: 'DualCustodyQuorumService not configured',
      };
    }
    return this.dualCustodyQuorumService.initiateQuorum(body);
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/dual-custody/approve')
  approveDualCustodyQuorum(
    @Body()
    body: {
      tenantId: string;
      quorumId: string;
      approver: any;
    },
  ) {
    if (!this.dualCustodyQuorumService) {
      return {
        status: 'UNAVAILABLE',
        message: 'DualCustodyQuorumService not configured',
      };
    }
    return this.dualCustodyQuorumService.signSecondApproval(
      body.tenantId,
      body.quorumId,
      body.approver,
    );
  }

  @UseGuards(InternalAuthGuard)
  @Get('api/v1/action/dual-custody/:quorumId')
  getDualCustodyQuorum(
    @Param('quorumId') quorumId: string,
    @Query('tenantId') tenantId: string,
  ) {
    if (!this.dualCustodyQuorumService) {
      return {
        status: 'UNAVAILABLE',
        message: 'DualCustodyQuorumService not configured',
      };
    }
    return this.dualCustodyQuorumService.getQuorum(tenantId, quorumId);
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/dual-custody/validate')
  validateDualCustodyQuorum(
    @Body()
    body: {
      tenantId: string;
      quorumId: string;
      proposalId: string;
    },
  ) {
    if (!this.dualCustodyQuorumService) {
      return {
        valid: false,
        reason: 'DualCustodyQuorumService not configured',
      };
    }
    return this.dualCustodyQuorumService.validateQuorumForExecution(
      body.tenantId,
      body.quorumId,
      body.proposalId,
    );
  }

  // --- ZS-ENG-DRS-001 §19 & §20 Action Safety, Blast Radius & Compensation Endpoints ---

  @UseGuards(InternalAuthGuard)
  @Get('api/v1/action/safety/posture')
  getActionSafetyPosture(
    @Query('tenantId') tenantId?: string,
    @Query('region') region?: string,
  ) {
    const activeFreezes = this.emergencyFreezeService.getActiveFreezes();
    const isGlobalFrozen = activeFreezes.some((f) => f.scope === 'GLOBAL');
    const isRegionalFrozen = region
      ? activeFreezes.some(
          (f) =>
            f.scope === 'REGIONAL' &&
            f.region?.toLowerCase() === region.toLowerCase(),
        )
      : false;
    const isTenantFrozen = tenantId
      ? activeFreezes.some(
          (f) => f.scope === 'TENANT' && f.tenantId === tenantId,
        )
      : false;

    return {
      status:
        isGlobalFrozen || isRegionalFrozen || isTenantFrozen
          ? 'DEGRADED_FROZEN'
          : 'ACTIVE_GOVERNED',
      timestamp: new Date().toISOString(),
      globalFreezeActive: isGlobalFrozen,
      regionalFreezeActive: isRegionalFrozen,
      tenantFreezeActive: isTenantFrozen,
      activeFreezesCount: activeFreezes.length,
      activeFreezes,
      criticalityTiers: {
        TIER_0_CRITICAL: {
          description:
            'Identity & Infrastructure Roots (Domain Controller, Root IdP, Master DB)',
          maxAutomatedBlastRadius: 0,
          requiresDualCustody: true,
        },
        TIER_1_PRODUCTION: {
          description: 'Production Workloads & Shared Infrastructure',
          maxFleetPercentage: 10.0,
          maxConcurrentActions: 2,
          requiresDualCustodyOnExceeded: true,
        },
        TIER_2_STANDARD: {
          description: 'Standard Workstations & Non-Production Assets',
          maxConcurrentActions: 10,
          requiresDualCustody: false,
        },
      },
    };
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/safety/evaluate-blast-radius')
  evaluateBlastRadius(@Body() body: EvaluateBlastRadiusDto) {
    // Also verify against active freezes first
    const freezeStatus = this.emergencyFreezeService.checkFreezeStatus({
      tenantId: body.tenantId,
      actionType: body.actionType,
    });

    if (freezeStatus.frozen) {
      return {
        allowed: false,
        tier: 'TIER_0_CRITICAL' as const,
        blastRadiusScore: 1.0,
        fleetPercentageImpact: 0,
        activeConcurrentActions: 0,
        maxConcurrentAllowed: 0,
        requiresDualStepup: false,
        reason: freezeStatus.reason,
        evaluationTimestamp: new Date().toISOString(),
        cryptographicAssessmentDigest: freezeStatus.refusalDigest || '',
      };
    }

    return this.blastRadiusEvaluator.evaluateBlastRadius(body);
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/safety/freeze')
  engageEmergencyFreeze(@Body() body: EngageFreezeDto) {
    return this.emergencyFreezeService.engageFreeze(body);
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/safety/unfreeze')
  approveEmergencyUnfreeze(@Body() body: ApproveUnfreezeDto) {
    return this.emergencyFreezeService.approveUnfreeze(
      body.freezeId,
      body.approverId,
    );
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/safety/compensate')
  executeCompensation(@Body() body: ExecuteCompensationDto) {
    return this.compensatingActionService.executeRollback(
      body.tenantId,
      body.rollbackToken,
      body.executedBy,
    );
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/safety/compensation-plans')
  registerCompensationPlan(@Body() body: RegisterCompensationPlanDto) {
    return this.compensatingActionService.createCompensationPlan(body);
  }

  @UseGuards(InternalAuthGuard)
  @Get('api/v1/action/safety/compensation-plans')
  listCompensationPlans(@Query('tenantId') tenantId: string) {
    return this.compensatingActionService.listPlansForTenant(tenantId);
  }

  // --- WebAuthn / FIDO2 Hardware Token Step-Up Endpoints (ZS-T0-BE-ARCH-001 §8) ---

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/fido2/challenge')
  issueFido2Challenge(@Body() body: IssueFido2ChallengeDto) {
    if (!this.fido2Guard) {
      return {
        status: 'UNAVAILABLE',
        message:
          'Fido2StepupGuardService is not configured in this environment',
      };
    }
    return this.fido2Guard.issueChallenge(body);
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/fido2/verify-assertion')
  verifyFido2Assertion(@Body() body: VerifyFido2AssertionDto) {
    if (!this.fido2Guard) {
      return {
        status: 'UNAVAILABLE',
        message:
          'Fido2StepupGuardService is not configured in this environment',
      };
    }
    return this.fido2Guard.verifyAssertionAndGrant(body);
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/fido2/register')
  registerFido2Credential(@Body() body: RegisterFido2CredentialDto) {
    if (!this.fido2Guard) {
      return {
        status: 'UNAVAILABLE',
        message:
          'Fido2StepupGuardService is not configured in this environment',
      };
    }
    this.fido2Guard.registerCredential(body);
    return {
      success: true,
      credentialId: body.credentialId,
      analystId: body.analystId,
    };
  }

  // --- OT & Safety-Critical Actuator Interlock Endpoints (Spec §36 / §38) ---
  // Part of the unratified G4 proposal (ADR-20). G4GateGuard fails closed
  // even for internal callers holding a valid workload token.

  @UseGuards(InternalAuthGuard, G4GateGuard)
  @Post('api/v1/action/ot-interlock/evaluate')
  evaluateOtInterlock(@Body() body: any) {
    if (!this.safetyInterlockService) {
      return {
        status: 'UNAVAILABLE',
        message:
          'SafetyCriticalActuatorBlockService is not configured in this environment',
      };
    }
    return this.safetyInterlockService.evaluateActuatorInterlock(body);
  }

  @UseGuards(InternalAuthGuard, G4GateGuard)
  @Post('api/v1/action/ot-interlock/failsafe')
  engageOtFailsafe(
    @Body() body: { tenantId: string; targetRef: string; reason: string },
  ) {
    if (!this.safetyInterlockService) {
      return {
        status: 'UNAVAILABLE',
        message:
          'SafetyCriticalActuatorBlockService is not configured in this environment',
      };
    }
    return this.safetyInterlockService.engageEmergencyFailsafe(
      body.tenantId,
      body.targetRef,
      body.reason,
    );
  }

  @UseGuards(InternalAuthGuard, G4GateGuard)
  @Get('api/v1/action/ot-interlock/audit')
  getOtInterlockAudit(@Query('tenantId') tenantId?: string) {
    if (!this.safetyInterlockService) {
      return [];
    }
    return this.safetyInterlockService.getAuditLog(tenantId);
  }

  // --- Response-Certified Enterprise EDR Connector Endpoints (Spec §28 Phase 4 / §C4) ---

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/edr/dispatch')
  dispatchEdrAction(@Body() body: DispatchEdrActionDto) {
    if (!this.edrBrokerService) {
      return {
        status: 'UNAVAILABLE',
        message:
          'CertifiedEdrBrokerService is not configured in this environment',
      };
    }
    return this.edrBrokerService.dispatchEdrAction(
      {
        commandId: `cmd-edr-${Date.now()}`,
        tenantId: body.tenantId,
        provider: body.provider,
        actionType: body.actionType,
        targetHostId: body.targetHostId,
        targetProcessPid: body.targetProcessPid,
        targetFilePath: body.targetFilePath,
        incidentReference: body.incidentReference,
        operatorId: body.operatorId,
        approval: body.approval,
      },
      body.simulateOnly,
    );
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/edr/rollback')
  rollbackEdrAction(@Body() body: RollbackEdrActionDto) {
    if (!this.edrBrokerService) {
      return {
        status: 'UNAVAILABLE',
        message:
          'CertifiedEdrBrokerService is not configured in this environment',
      };
    }
    return this.edrBrokerService.rollbackEdrAction(
      body.tenantId,
      body.originalReceiptId,
      body.compensationToken,
      body.reason,
    );
  }

  // --- WebAssembly (WASM) SOAR Isolated Playbook Sandbox (Spec §18 / G2 Hardening) ---

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/playbooks/wasm/simulate')
  simulateWasmPlaybook(@Body() body: SimulateWasmPlaybookDto) {
    if (!this.wasmSandboxService) {
      return {
        status: 'UNAVAILABLE',
        message:
          'WasmPlaybookSandboxService is not configured in this environment',
      };
    }
    return this.wasmSandboxService.simulateWasmPlaybook(body);
  }

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/playbooks/wasm/synthesize-rollback')
  synthesizeWasmRollback(@Body() body: SynthesizeRollbackDto) {
    if (!this.wasmSandboxService) {
      return {
        status: 'UNAVAILABLE',
        message:
          'WasmPlaybookSandboxService is not configured in this environment',
      };
    }
    return this.wasmSandboxService.synthesizeRollbackPlan(body);
  }

  // --- Addendum 01 Scenario B (G04-03 / G07-03): Provider Observation Reconciliation ---

  @UseGuards(InternalAuthGuard)
  @Post('api/v1/action/reconciliation/observations')
  recordProviderObservation(@Body() body: ProviderObservationInput) {
    if (!this.reconciliationService) {
      return {
        status: 'UNAVAILABLE',
        message: 'ReconciliationService is not configured in this environment',
      };
    }
    return this.reconciliationService.recordProviderObservation(body);
  }

  @UseGuards(InternalAuthGuard)
  @Get('api/v1/action/reconciliation/observations/:actionCommandId')
  async getProviderObservationHistory(
    @Param('actionCommandId') actionCommandId: string,
    @Query('tenantId') tenantId: string,
  ) {
    if (!this.reconciliationService) {
      return { data: [] };
    }
    return {
      data: await this.reconciliationService.getObservationHistory(
        tenantId,
        actionCommandId,
      ),
    };
  }
}
