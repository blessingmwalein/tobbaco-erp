import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import {
  createSaleDateSchema,
  postStartOfDaySchema,
  removeBankAccountSchema,
  saveBankAccountSchema,
  saveBuyerSchema,
  setFloorScanningSchema,
  setSaleDateActiveSchema,
  type CreateSaleDateInput,
  type PostStartOfDayApiInput,
  type RemoveBankAccountInput,
  type SaveBankAccountInput,
  type SaveBuyerInput,
  type SetFloorScanningInput,
} from "@tobacco/validation";
import { z } from "zod";
import { CurrentStaff, ReqMeta, RequireStaffPermission, StaffOnly, type RequestMeta } from "../../common/decorators";
import type { StaffPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ErpRegistersService } from "./registers/erp-registers.service";
import { ErpSetupService } from "./setup/erp-setup.service";

const growerQuery = z.object({
  q: z.string().trim().max(100).optional(),
  active: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
const growerNo = new ZodValidationPipe(z.string().trim().toUpperCase().min(1).max(20));
const idParam = new ZodValidationPipe(z.string().trim().min(1).max(80));

/**
 * Registers: growers, bank accounts, creditors, buyers. Reads that every floor screen needs (the snapshot) need only a signed-in staff
 * user — the service withholds phone numbers and bank accounts from staff who may not open the grower register. Every write names its
 * permission. See ADR-0010.
 */
@ApiTags("erp · registers")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/registers")
export class ErpRegistersController {
  constructor(@Inject(ErpRegistersService) private readonly registers: ErpRegistersService) {}

  @Get("snapshot")
  snapshot(@CurrentStaff() staff: StaffPrincipal) {
    return this.registers.snapshot(staff);
  }

  @Get("growers")
  @RequireStaffPermission("growers.view")
  growers(@Query(new ZodValidationPipe(growerQuery)) q: z.infer<typeof growerQuery>) {
    return this.registers.listGrowers(q);
  }

  @Get("growers/:no")
  @RequireStaffPermission("growers.view")
  grower(@CurrentStaff() staff: StaffPrincipal, @Param("no", growerNo) no: string) {
    return this.registers.getGrower(staff, no);
  }

  @Post("bank-accounts")
  @RequireStaffPermission("growers.edit-bank")
  addBank(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(saveBankAccountSchema)) body: SaveBankAccountInput, @ReqMeta() meta: RequestMeta) {
    return this.registers.saveBankAccount(staff, body, undefined, meta);
  }

  @Put("bank-accounts/:id")
  @RequireStaffPermission("growers.edit-bank")
  editBank(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(saveBankAccountSchema)) body: SaveBankAccountInput, @ReqMeta() meta: RequestMeta) {
    return this.registers.saveBankAccount(staff, body, id, meta);
  }

  @Post("bank-accounts/:id/remove")
  @HttpCode(204)
  @RequireStaffPermission("growers.edit-bank")
  async removeBank(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(removeBankAccountSchema)) body: RemoveBankAccountInput, @ReqMeta() meta: RequestMeta) {
    await this.registers.removeBankAccount(staff, id, body, meta);
  }

  @Put("buyers")
  @RequireStaffPermission("admin.reference-data")
  saveBuyer(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(saveBuyerSchema)) body: SaveBuyerInput, @ReqMeta() meta: RequestMeta) {
    return this.registers.saveBuyer(staff, body, meta);
  }
}

/** Daily setup: the receiving sale date and Start of Day (Manual 01). */
@ApiTags("erp · daily setup")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/setup")
export class ErpSetupController {
  constructor(@Inject(ErpSetupService) private readonly setup: ErpSetupService) {}

  @Get("snapshot")
  snapshot(@CurrentStaff() staff: StaffPrincipal) {
    return this.setup.snapshot(staff);
  }

  @Post("sale-dates")
  @RequireStaffPermission("sale-day.create")
  createSaleDate(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(createSaleDateSchema)) body: CreateSaleDateInput, @ReqMeta() meta: RequestMeta) {
    return this.setup.createSaleDate(staff, body, meta);
  }

  @Post("sale-dates/:id/active")
  @HttpCode(200)
  @RequireStaffPermission("sale-day.activate")
  setActive(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(setSaleDateActiveSchema)) body: { isActive: boolean }, @ReqMeta() meta: RequestMeta) {
    return this.setup.setSaleDateActive(staff, id, body.isActive, meta);
  }

  @Post("floor-scanning")
  @HttpCode(200)
  @RequireStaffPermission("floor-summary.toggle-scanning")
  floorScanning(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(setFloorScanningSchema)) body: SetFloorScanningInput, @ReqMeta() meta: RequestMeta) {
    return this.setup.setFloorScanning(staff, body, meta);
  }

  @Post("start-of-day")
  @RequireStaffPermission("sale-day.post")
  postStartOfDay(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(postStartOfDaySchema)) body: PostStartOfDayApiInput, @ReqMeta() meta: RequestMeta) {
    return this.setup.postStartOfDay(staff, body, meta);
  }
}
