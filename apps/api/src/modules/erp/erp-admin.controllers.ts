import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import {
  erpAuditQuerySchema,
  saveBaleLocationSchema,
  saveRoleSchema,
  saveSeasonSchema,
  saveSellingPointSchema,
  saveSettingsSchema,
  saveTimbGradeSchema,
  saveUserSchema,
  saveWarehouseSchema,
  setUserActiveSchema,
  setWarehouseActiveSchema,
  type ErpAuditQuery,
  type SaveBaleLocationInput,
  type SaveRoleInput,
  type SaveSeasonInput,
  type SaveSellingPointInput,
  type SaveSettingsInput,
  type SaveTimbGradeInput,
  type SaveUserInput,
  type SaveWarehouseInput,
  type SetUserActiveInput,
} from "@tobacco/validation";
import { z } from "zod";
import { CurrentStaff, ReqMeta, RequireStaffPermission, StaffOnly, type RequestMeta } from "../../common/decorators";
import type { StaffPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ErpAuditService } from "./audit/erp-audit.service";
import { ErpRolesService } from "./identity/erp-roles.service";
import { ErpSnapshotService } from "./identity/erp-snapshot.service";
import { ErpUsersService } from "./identity/erp-users.service";
import { ErpReferenceService } from "./reference/erp-reference.service";
import { ErpSettingsService } from "./settings/erp-settings.service";

/**
 * Internal-ERP administration API — `/api/v1/erp/**`.
 * Every handler is STAFF-only (a buyer token is refused by the global guard). Reads that every floor screen needs (roles, settings,
 * reference data, the snapshot) need only a signed-in staff user; every WRITE names the permission it needs with
 * @RequireStaffPermission — a route-sweep test fails the build if one is missing.
 */
const userId = new ZodValidationPipe(z.string().uuid());
const slugParam = new ZodValidationPipe(z.string().min(1).max(80));
const codeParam = new ZodValidationPipe(z.string().trim().toUpperCase().min(1).max(20));
const yearOrId = new ZodValidationPipe(z.string().min(1).max(40));

@ApiTags("erp · me")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp")
export class ErpMeController {
  constructor(@Inject(ErpSnapshotService) private readonly snapshots: ErpSnapshotService) {}

  /** Who is signed in, what they may do, and today's operating context. */
  @Get("me")
  me(@CurrentStaff() staff: StaffPrincipal) {
    return this.snapshots.me(staff);
  }

  /** Everything the Administration module needs in one call (also the web's mock-bridge feed). */
  @Get("admin/snapshot")
  snapshot(@CurrentStaff() staff: StaffPrincipal) {
    return this.snapshots.snapshot(staff);
  }
}

@ApiTags("erp · users")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/users")
export class ErpUsersController {
  constructor(@Inject(ErpUsersService) private readonly users: ErpUsersService) {}

  @Get()
  @RequireStaffPermission("admin.users")
  list() {
    return this.users.list();
  }

  /** Invite a user. The response carries the one-time activation link — it is shown once and never stored in clear. */
  @Post()
  @RequireStaffPermission("admin.users")
  create(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(saveUserSchema)) body: SaveUserInput, @ReqMeta() meta: RequestMeta) {
    return this.users.save(staff, { ...body, id: undefined }, meta);
  }

  @Put(":id")
  @RequireStaffPermission("admin.users")
  update(@CurrentStaff() staff: StaffPrincipal, @Param("id", userId) id: string, @Body(new ZodValidationPipe(saveUserSchema)) body: SaveUserInput, @ReqMeta() meta: RequestMeta) {
    return this.users.save(staff, { ...body, id }, meta);
  }

  @Post(":id/active")
  @HttpCode(200)
  @RequireStaffPermission("admin.users")
  setActive(@CurrentStaff() staff: StaffPrincipal, @Param("id", userId) id: string, @Body(new ZodValidationPipe(setUserActiveSchema)) body: SetUserActiveInput, @ReqMeta() meta: RequestMeta) {
    return this.users.setActive(staff, id, body, meta);
  }

  @Post(":id/activation-link")
  @HttpCode(200)
  @RequireStaffPermission("admin.users")
  reissue(@CurrentStaff() staff: StaffPrincipal, @Param("id", userId) id: string, @ReqMeta() meta: RequestMeta) {
    return this.users.reissueActivation(staff, id, meta);
  }
}

@ApiTags("erp · roles")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/roles")
export class ErpRolesController {
  constructor(@Inject(ErpRolesService) private readonly roles: ErpRolesService) {}

  /** Role definitions are readable by every staff user (the UI explains "which roles hold this permission"). */
  @Get()
  list() {
    return this.roles.list();
  }

  @Post()
  @RequireStaffPermission("admin.roles")
  create(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(saveRoleSchema)) body: SaveRoleInput, @ReqMeta() meta: RequestMeta) {
    return this.roles.save(staff, { ...body, id: undefined }, meta);
  }

  @Put(":id")
  @RequireStaffPermission("admin.roles")
  update(@CurrentStaff() staff: StaffPrincipal, @Param("id", slugParam) id: string, @Body(new ZodValidationPipe(saveRoleSchema)) body: SaveRoleInput, @ReqMeta() meta: RequestMeta) {
    return this.roles.save(staff, { ...body, id }, meta);
  }

  @Delete(":id")
  @HttpCode(204)
  @RequireStaffPermission("admin.roles")
  async remove(@CurrentStaff() staff: StaffPrincipal, @Param("id", slugParam) id: string, @ReqMeta() meta: RequestMeta) {
    await this.roles.remove(staff, id, meta);
  }
}

@ApiTags("erp · settings")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/settings")
export class ErpSettingsController {
  constructor(@Inject(ErpSettingsService) private readonly settings: ErpSettingsService) {}

  @Get()
  async get(@CurrentStaff() staff: StaffPrincipal) {
    const [values, items, context] = await Promise.all([this.settings.forPrincipal(staff), this.settings.listWithMeta(staff), this.settings.context(staff)]);
    return { values, items, context };
  }

  @Put()
  @RequireStaffPermission("admin.settings")
  save(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(saveSettingsSchema)) body: SaveSettingsInput, @ReqMeta() meta: RequestMeta) {
    return this.settings.save(staff, body, meta);
  }

  @Post("reset")
  @HttpCode(200)
  @RequireStaffPermission("admin.settings")
  reset(@CurrentStaff() staff: StaffPrincipal, @ReqMeta() meta: RequestMeta) {
    return this.settings.reset(staff, meta);
  }
}

@ApiTags("erp · reference data")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/reference")
export class ErpReferenceController {
  constructor(@Inject(ErpReferenceService) private readonly ref: ErpReferenceService) {}

  @Get("seasons") seasons() { return this.ref.seasons(); }
  @Get("selling-points") sellingPoints() { return this.ref.sellingPoints(); }
  @Get("bale-locations") baleLocations() { return this.ref.baleLocations(); }
  @Get("timb-grades") timbGrades() { return this.ref.timbGrades(); }
  @Get("warehouses") warehouses() { return this.ref.warehouses(); }
  @Get("buyers") buyers() { return this.ref.buyers(); }

  @Post("seasons")
  @RequireStaffPermission("admin.reference-data")
  saveSeason(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(saveSeasonSchema)) body: SaveSeasonInput, @ReqMeta() meta: RequestMeta) {
    return this.ref.saveSeason(staff, body, meta);
  }

  @Post("seasons/:id/activate")
  @HttpCode(200)
  @RequireStaffPermission("admin.reference-data")
  activateSeason(@CurrentStaff() staff: StaffPrincipal, @Param("id", yearOrId) id: string, @ReqMeta() meta: RequestMeta) {
    return this.ref.activateSeason(staff, id, meta);
  }

  /** Create or update (the code is the key and cannot change). */
  @Put("selling-points")
  @RequireStaffPermission("admin.reference-data")
  saveSellingPoint(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(saveSellingPointSchema)) body: SaveSellingPointInput, @ReqMeta() meta: RequestMeta) {
    return this.ref.saveSellingPoint(staff, body, meta);
  }

  @Put("bale-locations")
  @RequireStaffPermission("admin.reference-data")
  saveBaleLocation(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(saveBaleLocationSchema)) body: SaveBaleLocationInput, @ReqMeta() meta: RequestMeta) {
    return this.ref.saveBaleLocation(staff, body, meta);
  }

  @Delete("bale-locations/:code")
  @HttpCode(204)
  @RequireStaffPermission("admin.reference-data")
  async deleteBaleLocation(@CurrentStaff() staff: StaffPrincipal, @Param("code", codeParam) code: string, @ReqMeta() meta: RequestMeta) {
    await this.ref.deleteBaleLocation(staff, code, meta);
  }

  @Put("timb-grades")
  @RequireStaffPermission("admin.reference-data")
  saveTimbGrade(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(saveTimbGradeSchema)) body: SaveTimbGradeInput, @ReqMeta() meta: RequestMeta) {
    return this.ref.saveTimbGrade(staff, body, meta);
  }

  @Delete("timb-grades/:code")
  @HttpCode(204)
  @RequireStaffPermission("admin.reference-data")
  async deleteTimbGrade(@CurrentStaff() staff: StaffPrincipal, @Param("code", codeParam) code: string, @ReqMeta() meta: RequestMeta) {
    await this.ref.deleteTimbGrade(staff, code, meta);
  }

  @Put("warehouses")
  @RequireStaffPermission("admin.reference-data")
  saveWarehouse(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(saveWarehouseSchema)) body: SaveWarehouseInput, @ReqMeta() meta: RequestMeta) {
    return this.ref.saveWarehouse(staff, body, meta);
  }

  @Post("warehouses/:code/active")
  @HttpCode(200)
  @RequireStaffPermission("admin.reference-data")
  setWarehouseActive(@CurrentStaff() staff: StaffPrincipal, @Param("code", codeParam) code: string, @Body(new ZodValidationPipe(setWarehouseActiveSchema)) body: { active: boolean }, @ReqMeta() meta: RequestMeta) {
    return this.ref.setWarehouseActive(staff, code, body.active, meta);
  }
}

@ApiTags("erp · audit")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/audit")
export class ErpAuditController {
  constructor(@Inject(ErpAuditService) private readonly audit: ErpAuditService) {}

  @Get()
  @RequireStaffPermission("audit.view")
  list(@Query(new ZodValidationPipe(erpAuditQuerySchema)) q: ErpAuditQuery) {
    return this.audit.list(q);
  }

  @Get("facets")
  @RequireStaffPermission("audit.view")
  facets() {
    return this.audit.facets();
  }
}
