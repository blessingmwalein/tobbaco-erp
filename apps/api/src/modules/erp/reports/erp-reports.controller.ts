import { Controller, Get, Inject, Param, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { erpReportFiltersSchema, type ErpReportFiltersInput } from "@tobacco/validation";
import { z } from "zod";
import { CurrentStaff, ReqMeta, RequireStaffPermission, StaffOnly, type RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { ZodValidationPipe } from "../../../common/zod-validation.pipe";
import { ErpReportsService } from "./erp-reports.service";

const slugParam = new ZodValidationPipe(z.string().trim().regex(/^[a-z][a-z0-9-]{1,60}$/, "Not a report name."));
const filters = new ZodValidationPipe(erpReportFiltersSchema);

/** Internal ERP reports: the catalogue, one report for a date window, and its CSV. The service adds the per-report permission and scope. */
@ApiTags("erp · reports")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/reports")
export class ErpReportsController {
  constructor(@Inject(ErpReportsService) private readonly reports: ErpReportsService) {}

  @Get()
  @RequireStaffPermission("reports.view")
  catalogue(@CurrentStaff() staff: StaffPrincipal) {
    return this.reports.catalogue(staff);
  }

  @Get(":slug")
  @RequireStaffPermission("reports.view")
  run(@CurrentStaff() staff: StaffPrincipal, @Param("slug", slugParam) slug: string, @Query(filters) q: ErpReportFiltersInput) {
    return this.reports.run(staff, slug, q);
  }

  @Get(":slug/csv")
  @RequireStaffPermission("reports.view", "reports.export")
  csv(@CurrentStaff() staff: StaffPrincipal, @Param("slug", slugParam) slug: string, @Query(filters) q: ErpReportFiltersInput, @ReqMeta() meta: RequestMeta) {
    return this.reports.csv(staff, slug, q, meta);
  }
}
