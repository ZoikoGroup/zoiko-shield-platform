import { DoraComplianceService } from './dora-compliance.service';
import { Nis2ComplianceService } from './nis2-compliance.service';
import { PciDssComplianceService } from './pci-dss-compliance.service';

describe('Sector Packs Regulatory Compliance Services', () => {
  let doraService: DoraComplianceService;
  let nis2Service: Nis2ComplianceService;
  let pciService: PciDssComplianceService;

  beforeEach(() => {
    doraService = new DoraComplianceService();
    nis2Service = new Nis2ComplianceService();
    pciService = new PciDssComplianceService();
  });

  it('should return honest NOT_EVALUATED posture for DORA EU 2022/2554 without fabricated COMPLIANT scores (E12)', async () => {
    const result = await doraService.evaluateTenant('tenant-fin-eu');
    expect(result.regulation).toBe('DORA_EU_2022_2554');
    expect(result.status).toBe('NOT_EVALUATED');
    expect(result.overallScore).toBeNull();
    expect(result.pillars.ictRiskManagement.controlsPassing).toBe(0);
  });

  it('should return honest NOT_EVALUATED posture for NIS2 EU 2022/2555 without fabricated booleans (E12)', async () => {
    const result = await nis2Service.evaluateTenant('tenant-infra-eu');
    expect(result.directive).toBe('NIS2_EU_2022_2555');
    expect(result.entityClassification).toBe('UNCLASSIFIED');
    expect(result.domains.incidentNotification24h.earlyWarningReady).toBeNull();
  });

  it('should return honest NOT_EVALUATED posture for PCI DSS v4.0.1 without fabricated 98.0 score (E12)', async () => {
    const result = await pciService.evaluateTenant('tenant-payments-corp');
    expect(result.standard).toBe('PCI_DSS_V4_0_1');
    expect(result.overallScore).toBeNull();
    expect(result.requirements.protectCardholderData.encryptionEnforced).toBeNull();
  });
});
