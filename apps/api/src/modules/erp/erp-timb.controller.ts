import { Body, Controller, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { importFileSchema, type ImportFileInput } from "@tobacco/validation";
import { z } from "zod";
import { CurrentStaff, ReqMeta, RequireStaffPermission, StaffOnly, type RequestMeta } from "../../common/decorators";
import type { StaffPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ErpTimbService } from "./timb/erp-timb.service";

const jobId = new ZodValidationPipe(z.string().uuid("Not a valid import id."));
const fileBody = new ZodValidationPipe(importFileSchema);

/**
 * TIMB imports (Manual 02 / 07): preview a file, import it, read the history. Every route needs `timb.view`; the service then
 * requires the import permission of the file's TYPE (grower register, creditor register, bookings, stop orders).
 * DEV SAMPLE adapter — see ADR-0009 and UQ-13.
 */
@ApiTags("erp · TIMB imports")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/timb")
export class ErpTimbController {
  constructor(@Inject(ErpTimbService) private readonly timb: ErpTimbService) {}

  /** Any signed-in staff user: the web's hydration bridge needs it for everyone. What is IN it depends on the user's permissions (see the service). */
  @Get("snapshot")
  snapshot(@CurrentStaff() staff: StaffPrincipal) {
    return this.timb.snapshot(staff);
  }

  @Get("jobs/:id")
  @RequireStaffPermission("timb.view")
  job(@Param("id", jobId) id: string) {
    return this.timb.getJob(id);
  }

  /** Validate and analyse a file without writing anything. */
  @Post("preview")
  @HttpCode(200)
  @RequireStaffPermission("timb.view")
  preview(@CurrentStaff() staff: StaffPrincipal, @Body(fileBody) body: ImportFileInput) {
    return this.timb.preview(staff, body);
  }

  @Post("import")
  @RequireStaffPermission("timb.view")
  importFile(@CurrentStaff() staff: StaffPrincipal, @Body(fileBody) body: ImportFileInput, @ReqMeta() meta: RequestMeta) {
    return this.timb.importFile(staff, body, meta);
  }
}
