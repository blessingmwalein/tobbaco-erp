import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import {
  addInternalInvoiceBodySchema,
  addMerchantLoanBodySchema,
  runProcessingBodySchema,
  saveGrowerChargeBodySchema,
  type AddInternalInvoiceBody,
  type AddMerchantLoanBody,
  type RunProcessingBody,
  type SaveGrowerChargeBody,
} from "@tobacco/validation";
import { z } from "zod";
import { CurrentStaff, ReqMeta, RequireStaffPermission, StaffOnly, type RequestMeta } from "../../common/decorators";
import type { StaffPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ErpDeductionsService } from "./deductions/erp-deductions.service";

const checklistQuery = new ZodValidationPipe(z.object({ sellingPointId: z.string().trim().min(1).max(20) }));
const codeParam = new ZodValidationPipe(z.string().trim().min(1).max(20));

/**
 * Stop orders and deductions (Manual 07). Running the processing moves money: it needs `deductions.process`, which is also what the
 * supporting records (internal invoices, merchant loans, floor charges) need — as in the mock.
 */
@ApiTags("erp · deductions")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/deductions")
export class ErpDeductionsController {
  constructor(@Inject(ErpDeductionsService) private readonly deductions: ErpDeductionsService) {}

  /** Never refuses a signed-in user: the content is filtered by permission inside the service. */
  @Get("snapshot")
  snapshot(@CurrentStaff() staff: StaffPrincipal) {
    return this.deductions.snapshot(staff);
  }

  /** What a run WOULD do for a selling point, and what blocks it. Writes nothing. */
  @Get("checklist")
  @RequireStaffPermission("deductions.view")
  checklist(@CurrentStaff() staff: StaffPrincipal, @Query(checklistQuery) q: { sellingPointId: string }) {
    return this.deductions.checklist(staff, q.sellingPointId);
  }

  @Post("process")
  @HttpCode(200)
  @RequireStaffPermission("deductions.process")
  process(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(runProcessingBodySchema)) body: RunProcessingBody, @ReqMeta() meta: RequestMeta) {
    return this.deductions.run(staff, body, meta);
  }

  @Post("internal-invoices")
  @RequireStaffPermission("deductions.process")
  addInvoice(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(addInternalInvoiceBodySchema)) body: AddInternalInvoiceBody, @ReqMeta() meta: RequestMeta) {
    return this.deductions.addInternalInvoice(staff, body, meta);
  }

  @Post("merchant-loans")
  @RequireStaffPermission("deductions.process")
  addLoan(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(addMerchantLoanBodySchema)) body: AddMerchantLoanBody, @ReqMeta() meta: RequestMeta) {
    return this.deductions.addMerchantLoan(staff, body, meta);
  }

  @Put("grower-charges/:code")
  @RequireStaffPermission("deductions.process")
  saveCharge(@CurrentStaff() staff: StaffPrincipal, @Param("code", codeParam) code: string, @Body(new ZodValidationPipe(saveGrowerChargeBodySchema)) body: SaveGrowerChargeBody, @ReqMeta() meta: RequestMeta) {
    return this.deductions.saveGrowerCharge(staff, code, body, meta);
  }
}
