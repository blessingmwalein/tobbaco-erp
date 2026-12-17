import { Body, Controller, Get, HttpCode, Inject, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { flowDiskQuerySchema, generateFlowDiskSchema, type FlowDiskQuery, type GenerateFlowDiskBody } from "@tobacco/validation";
import { CurrentStaff, ReqMeta, RequireStaffPermission, StaffOnly, type RequestMeta } from "../../common/decorators";
import type { StaffPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ErpFlowDiskService } from "./flow-disk/erp-flow-disk.service";

/** The Flow Disk the ERP generates for a buyer after the sale (the file the Buyer Portal imports). */
@ApiTags("erp · flow disk")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/flow-disk")
export class ErpFlowDiskController {
  constructor(@Inject(ErpFlowDiskService) private readonly flowDisk: ErpFlowDiskService) {}

  /** One line per buyer who bought on the day: what would go in the file and what stops it. */
  @Get()
  @RequireStaffPermission("sales.flow-disk")
  list(@CurrentStaff() staff: StaffPrincipal, @Query(new ZodValidationPipe(flowDiskQuerySchema)) q: FlowDiskQuery) {
    return this.flowDisk.list(staff, q);
  }

  @Post("generate")
  @HttpCode(200)
  @RequireStaffPermission("sales.flow-disk")
  generate(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(generateFlowDiskSchema)) body: GenerateFlowDiskBody, @ReqMeta() meta: RequestMeta) {
    return this.flowDisk.generate(staff, body, meta);
  }
}
