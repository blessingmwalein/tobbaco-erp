import { Module } from "@nestjs/common";
import { ErpAuditService } from "./audit/erp-audit.service";
import { ErpAuditController, ErpMeController, ErpReferenceController, ErpRolesController, ErpSettingsController, ErpUsersController } from "./erp-admin.controllers";
import { ErpRolesService } from "./identity/erp-roles.service";
import { ErpSnapshotService } from "./identity/erp-snapshot.service";
import { ErpUsersService } from "./identity/erp-users.service";
import { ErpRegistersController, ErpSetupController } from "./erp-registers.controllers";
import { ErpReceivingController } from "./erp-receiving.controller";
import { ErpDeductionsController } from "./erp-deductions.controller";
import { ErpDispatchController } from "./erp-dispatch.controller";
import { ErpDispatchService } from "./dispatch/erp-dispatch.service";
import { ErpPaymentsController } from "./erp-payments.controller";
import { ErpPaymentsService } from "./payments/erp-payments.service";
import { ErpDeductionsService } from "./deductions/erp-deductions.service";
import { ErpApprovalsController, ErpBatchesController, ErpDataCaptureController, ErpSalesController } from "./erp-sales.controllers";
import { ErpFloorSummaryController, ErpTicketsController } from "./erp-tickets.controllers";
import { ErpBatchesService } from "./capture/erp-batches.service";
import { ErpCaptureService } from "./capture/erp-capture.service";
import { ErpApprovalsService } from "./sales/erp-approvals.service";
import { ErpSalesService } from "./sales/erp-sales.service";
import { ErpFloorSummaryService } from "./floor-summary/erp-floor-summary.service";
import { ErpTicketsService } from "./tickets/erp-tickets.service";
import { ErpTimbController } from "./erp-timb.controller";
import { ErpReceivingService } from "./receiving/erp-receiving.service";
import { ErpRegistersService } from "./registers/erp-registers.service";
import { ErpTimbService } from "./timb/erp-timb.service";
import { ErpSetupService } from "./setup/erp-setup.service";
import { ErpReferenceService } from "./reference/erp-reference.service";
import { ErpSettingsService } from "./settings/erp-settings.service";

/**
 * Internal ERP (the auction floor's own system, as opposed to the Buyer Portal): identity & RBAC, settings, reference data, audit.
 * Everything lives under /api/v1/erp/** and is reachable by ERP staff only. Later modules (setup, TIMB, receiving …) are added here.
 */
@Module({
  controllers: [ErpMeController, ErpUsersController, ErpRolesController, ErpSettingsController, ErpReferenceController, ErpAuditController, ErpRegistersController, ErpSetupController, ErpTimbController, ErpReceivingController, ErpTicketsController, ErpFloorSummaryController, ErpDataCaptureController, ErpBatchesController, ErpSalesController, ErpApprovalsController, ErpDeductionsController, ErpPaymentsController, ErpDispatchController],
  providers: [ErpUsersService, ErpRolesService, ErpSettingsService, ErpReferenceService, ErpAuditService, ErpSnapshotService, ErpRegistersService, ErpSetupService, ErpTimbService, ErpReceivingService, ErpTicketsService, ErpFloorSummaryService, ErpCaptureService, ErpBatchesService, ErpSalesService, ErpApprovalsService, ErpDeductionsService, ErpPaymentsService, ErpDispatchService],
  exports: [ErpSettingsService, ErpReferenceService, ErpRegistersService, ErpSetupService, ErpTimbService, ErpReceivingService, ErpTicketsService, ErpFloorSummaryService, ErpCaptureService, ErpBatchesService, ErpSalesService, ErpApprovalsService, ErpDeductionsService, ErpPaymentsService, ErpDispatchService],
})
export class ErpModule {}
