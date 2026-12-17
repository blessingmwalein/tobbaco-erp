import { Body, Controller, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import {
  allDetailsBodySchema,
  buyingBodySchema,
  classificationBodySchema,
  decideApprovalBodySchema,
  lookupBaleBodySchema,
  reasonBodySchema,
  requestApprovalBodySchema,
  setBatchPriceBodySchema,
  type AllDetailsBody,
  type BuyingBody,
  type ClassificationBody,
  type DecideApprovalBody,
  type LookupBaleBody,
  type ReasonBody,
  type RequestApprovalBody,
  type SetBatchPriceBody,
} from "@tobacco/validation";
import { z } from "zod";
import { CurrentStaff, ReqMeta, RequireStaffPermission, StaffOnly, type RequestMeta } from "../../common/decorators";
import type { StaffPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ErpBatchesService } from "./capture/erp-batches.service";
import { ErpCaptureService } from "./capture/erp-capture.service";
import { ErpApprovalsService } from "./sales/erp-approvals.service";
import { ErpSalesService } from "./sales/erp-sales.service";

const idParam = new ZodValidationPipe(z.string().trim().min(1).max(80));

/** Data capture (Manual 06): classification and e-Buying. Each save returns per-field results. */
@ApiTags("erp · data capture")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/data-capture")
export class ErpDataCaptureController {
  constructor(@Inject(ErpCaptureService) private readonly capture: ErpCaptureService) {}

  @Post("lookup")
  @HttpCode(200)
  @RequireStaffPermission("data-capture.view")
  lookup(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(lookupBaleBodySchema)) body: LookupBaleBody) {
    return this.capture.lookup(staff, body);
  }

  @Post("classification")
  @HttpCode(200)
  @RequireStaffPermission("data-capture.classify")
  classification(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(classificationBodySchema)) body: ClassificationBody, @ReqMeta() meta: RequestMeta) {
    return this.capture.saveClassification(staff, body, meta);
  }

  @Post("buying")
  @HttpCode(200)
  @RequireStaffPermission("data-capture.capture-buyer")
  buying(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(buyingBodySchema)) body: BuyingBody, @ReqMeta() meta: RequestMeta) {
    return this.capture.saveBuying(staff, body, meta);
  }

  /** The "All Details" station needs BOTH permissions. */
  @Post("all-details")
  @HttpCode(200)
  @RequireStaffPermission("data-capture.classify", "data-capture.capture-buyer")
  allDetails(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(allDetailsBodySchema)) body: AllDetailsBody, @ReqMeta() meta: RequestMeta) {
    return this.capture.saveAllDetails(staff, body, meta);
  }
}

/** Batch processing (Manual 06, Step 4): the second, blind price capture, then posting. */
@ApiTags("erp · price batches")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/batches")
export class ErpBatchesController {
  constructor(@Inject(ErpBatchesService) private readonly batches: ErpBatchesService) {}

  @Post(":id/price")
  @HttpCode(200)
  @RequireStaffPermission("batch.capture-price")
  setPrice(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(setBatchPriceBodySchema)) body: SetBatchPriceBody, @ReqMeta() meta: RequestMeta) {
    return this.batches.setPrice(staff, id, body, meta);
  }

  @Post(":id/post")
  @HttpCode(200)
  @RequireStaffPermission("batch.post")
  post(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @ReqMeta() meta: RequestMeta) {
    return this.batches.post(staff, id, meta);
  }
}

/** Sales and balancing (Manual 06, Step 5). The server decides whether a sale is balanced. */
@ApiTags("erp · sales")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/sales")
export class ErpSalesController {
  constructor(
    @Inject(ErpSalesService) private readonly sales: ErpSalesService,
    @Inject(ErpApprovalsService) private readonly approvals: ErpApprovalsService,
  ) {}

  @Get(":id/balance-preview")
  @RequireStaffPermission("sales.view")
  preview(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string) {
    return this.sales.preview(staff, id);
  }

  @Post(":id/balance")
  @HttpCode(200)
  @RequireStaffPermission("sales.balance")
  balance(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @ReqMeta() meta: RequestMeta) {
    return this.sales.balance(staff, id, meta);
  }

  @Post(":id/release")
  @HttpCode(200)
  @RequireStaffPermission("sales.release")
  release(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @ReqMeta() meta: RequestMeta) {
    return this.sales.release(staff, id, meta);
  }

  /** Raises an approval, or reverses at once when the settings do not require one. */
  @Post(":id/reverse")
  @HttpCode(200)
  @RequireStaffPermission("sales.reverse")
  reverse(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(reasonBodySchema)) body: ReasonBody, @ReqMeta() meta: RequestMeta) {
    return this.approvals.requestSaleReversal(staff, id, body.reason, meta);
  }
}

/** Approvals (brief Module 8). Nobody decides their own request. */
@ApiTags("erp · approvals")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/approvals")
export class ErpApprovalsController {
  constructor(@Inject(ErpApprovalsService) private readonly approvals: ErpApprovalsService) {}

  /** Never refuses a signed-in user: the content is filtered by permission inside the service. */
  @Get("snapshot")
  snapshot(@CurrentStaff() staff: StaffPrincipal) {
    return this.approvals.snapshot(staff);
  }

  @Post()
  @RequireStaffPermission("approvals.request")
  request(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(requestApprovalBodySchema)) body: RequestApprovalBody, @ReqMeta() meta: RequestMeta) {
    return this.approvals.request(staff, body, meta);
  }

  @Post(":id/decide")
  @HttpCode(200)
  @RequireStaffPermission("approvals.decide")
  decide(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(decideApprovalBodySchema)) body: DecideApprovalBody, @ReqMeta() meta: RequestMeta) {
    return this.approvals.decide(staff, id, body, meta);
  }

  /** The requester or an approver; the service checks which. */
  @Post(":id/cancel")
  @HttpCode(200)
  @RequireStaffPermission("approvals.view")
  cancel(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @ReqMeta() meta: RequestMeta) {
    return this.approvals.cancel(staff, id, meta);
  }
}
