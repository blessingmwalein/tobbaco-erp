import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import {
  dispatchInitiateFormSchema,
  dispatchReasonBodySchema,
  postDispatchBodySchema,
  removeDispatchBaleBodySchema,
  scanDispatchBodySchema,
  type DispatchInitiateForm,
  type DispatchReasonBody,
  type PostDispatchBody,
  type RemoveDispatchBaleBody,
  type ScanDispatchBody,
} from "@tobacco/validation";
import { z } from "zod";
import { CurrentStaff, ReqMeta, RequireStaffPermission, StaffOnly, type RequestMeta } from "../../common/decorators";
import type { StaffPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ErpDispatchReadsService } from "./dispatch/erp-dispatch-reads.service";
import { ErpDispatchService } from "./dispatch/erp-dispatch.service";

const idParam = new ZodValidationPipe(z.string().trim().min(1).max(80));

/** Floor dispatch (Manual 09): initiate, scan bales onto the load, mark it loaded, post, cancel, reset, generate the shipment file. */
@ApiTags("erp · dispatch")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/dispatch")
export class ErpDispatchController {
  constructor(
    @Inject(ErpDispatchService) private readonly dispatch: ErpDispatchService,
    @Inject(ErpDispatchReadsService) private readonly reads: ErpDispatchReadsService,
  ) {}

  /** Never refuses a signed-in user: the content is filtered by permission inside the service. */
  @Get("snapshot")
  snapshot(@CurrentStaff() staff: StaffPrincipal) {
    return this.dispatch.snapshot(staff);
  }

  /** Per-warehouse ready / dispatched counts and the bales still waiting on a sale release. */
  @Get("hub")
  @RequireStaffPermission("dispatch.view")
  hub(@CurrentStaff() staff: StaffPrincipal) {
    return this.reads.hub(staff);
  }

  /** One note with its bales, audit, shipment files and the ready tally for its destination. */
  @Get("notes/:id/detail")
  @RequireStaffPermission("dispatch.view")
  detail(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string) {
    return this.reads.detail(staff, id);
  }

  @Post("notes")
  @RequireStaffPermission("dispatch.create")
  initiate(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(dispatchInitiateFormSchema)) body: DispatchInitiateForm, @ReqMeta() meta: RequestMeta) {
    return this.dispatch.initiate(staff, body, meta);
  }

  @Post("notes/:id/scan")
  @HttpCode(200)
  @RequireStaffPermission("dispatch.scan")
  scan(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(scanDispatchBodySchema)) body: ScanDispatchBody, @ReqMeta() meta: RequestMeta) {
    return this.dispatch.scan(staff, id, body, meta);
  }

  @Post("notes/:id/remove-bale")
  @HttpCode(200)
  @RequireStaffPermission("dispatch.scan")
  removeBale(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(removeDispatchBaleBodySchema)) body: RemoveDispatchBaleBody, @ReqMeta() meta: RequestMeta) {
    return this.dispatch.removeBale(staff, id, body, meta);
  }

  @Post("notes/:id/loading-done")
  @HttpCode(200)
  @RequireStaffPermission("dispatch.scan")
  finishLoading(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @ReqMeta() meta: RequestMeta) {
    return this.dispatch.finishLoading(staff, id, meta);
  }

  @Post("notes/:id/post")
  @HttpCode(200)
  @RequireStaffPermission("dispatch.post")
  post(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(postDispatchBodySchema)) body: PostDispatchBody, @ReqMeta() meta: RequestMeta) {
    return this.dispatch.post(staff, id, body, meta);
  }

  @Post("notes/:id/cancel")
  @HttpCode(200)
  @RequireStaffPermission("dispatch.cancel")
  cancel(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(dispatchReasonBodySchema)) body: DispatchReasonBody, @ReqMeta() meta: RequestMeta) {
    return this.dispatch.cancel(staff, id, body, meta);
  }

  @Post("notes/:id/reset")
  @HttpCode(200)
  @RequireStaffPermission("dispatch.reset")
  reset(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(dispatchReasonBodySchema)) body: DispatchReasonBody, @ReqMeta() meta: RequestMeta) {
    return this.dispatch.reset(staff, id, body, meta);
  }

  @Post("notes/:id/shipment-file")
  @RequireStaffPermission("dispatch.generate-shipment-file")
  shipmentFile(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @ReqMeta() meta: RequestMeta) {
    return this.dispatch.generateShipmentFile(staff, id, meta);
  }

  /** Always refused, with the documented message: cancel instead. */
  @Delete("notes/:id")
  @RequireStaffPermission("dispatch.view")
  remove(@Param("id", idParam) _id: string) {
    return this.dispatch.delete();
  }
}
