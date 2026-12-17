import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import {
  confirmPaymentBodySchema,
  generateScheduleBodySchema,
  recordFailureBodySchema,
  salesSheetsQuerySchema,
  type ConfirmPaymentBody,
  type GenerateScheduleBody,
  type RecordFailureBody,
  type SalesSheetsQuery,
} from "@tobacco/validation";
import { z } from "zod";
import { CurrentStaff, ReqMeta, RequireStaffPermission, StaffOnly, type RequestMeta } from "../../common/decorators";
import type { StaffPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ErpPaymentsService } from "./payments/erp-payments.service";
import { ErpSalesSheetsService } from "./payments/erp-sales-sheets.service";

const idParam = new ZodValidationPipe(z.string().trim().min(1).max(80));

/**
 * Grower payments (Manual 08). Downloading the bank file never marks anyone paid; only `confirm` does. Nothing here sends a payment to
 * a bank. See the service header for the safeguards.
 */
@ApiTags("erp · payments")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/payments")
export class ErpPaymentsController {
  constructor(
    @Inject(ErpPaymentsService) private readonly payments: ErpPaymentsService,
    @Inject(ErpSalesSheetsService) private readonly salesSheets: ErpSalesSheetsService,
  ) {}

  /** Never refuses a signed-in user: the content is filtered by permission inside the service. */
  @Get("snapshot")
  snapshot(@CurrentStaff() staff: StaffPrincipal) {
    return this.payments.snapshot(staff);
  }

  /** The grower sales sheets of one sale day (read-only; tickets, deductions, net and where the payment stands). */
  @Get("sales-sheets")
  @RequireStaffPermission("payments.view")
  salesSheetList(@CurrentStaff() staff: StaffPrincipal, @Query(new ZodValidationPipe(salesSheetsQuerySchema)) q: SalesSheetsQuery) {
    return this.salesSheets.list(staff, q);
  }

  @Post("schedules")
  @RequireStaffPermission("payments.generate-schedule")
  generate(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(generateScheduleBodySchema)) body: GenerateScheduleBody, @ReqMeta() meta: RequestMeta) {
    return this.payments.generate(staff, body, meta);
  }

  /** Returns the bank CSV and records the download (audited). */
  @Post("schedules/:id/csv")
  @HttpCode(200)
  @RequireStaffPermission("payments.export")
  csv(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @ReqMeta() meta: RequestMeta) {
    return this.payments.downloadCsv(staff, id, meta);
  }

  /** Development only: refused in production (no payment is ever sent). */
  @Post("schedules/:id/cloudpay-mock")
  @HttpCode(200)
  @RequireStaffPermission("payments.export")
  cloudPayMock(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @ReqMeta() meta: RequestMeta) {
    return this.payments.submitMock(staff, id, meta);
  }

  @Post("lines/:id/confirm")
  @HttpCode(200)
  @RequireStaffPermission("payments.confirm-payment")
  confirm(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(confirmPaymentBodySchema)) body: ConfirmPaymentBody, @ReqMeta() meta: RequestMeta) {
    return this.payments.confirm(staff, id, body, meta);
  }

  @Post("lines/:id/failure")
  @HttpCode(200)
  @RequireStaffPermission("payments.confirm-payment")
  failure(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(recordFailureBodySchema)) body: RecordFailureBody, @ReqMeta() meta: RequestMeta) {
    return this.payments.recordFailure(staff, id, body, meta);
  }
}
