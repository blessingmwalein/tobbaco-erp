import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import {
  addGrowerBodySchema,
  captureBaleBodySchema,
  completeDeliveryBodySchema,
  ejectBaleBodySchema,
  removeGrowerBodySchema,
  transporterNoteBodySchema,
  weighBodySchema,
  type AddGrowerBody,
  type CaptureBaleBody,
  type CompleteDeliveryBody,
  type EjectBaleBody,
  type TransporterNoteBody,
  type WeighBody,
} from "@tobacco/validation";
import { z } from "zod";
import { CurrentStaff, ReqMeta, RequireStaffPermission, StaffOnly, type RequestMeta } from "../../common/decorators";
import type { StaffPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ErpReceivingService } from "./receiving/erp-receiving.service";

const idParam = new ZodValidationPipe(z.string().trim().min(1).max(60));

/**
 * Receiving (Manual 03): transporter delivery notes, grower delivery notes, bale capture, completing and ejecting.
 * Every route names its permission; the service enforces the selling-point scope and runs each change in one transaction.
 */
@ApiTags("erp · receiving")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/receiving")
export class ErpReceivingController {
  constructor(@Inject(ErpReceivingService) private readonly receiving: ErpReceivingService) {}

  /** Never refuses a signed-in user: the content is filtered by permission inside the service. */
  @Get("snapshot")
  snapshot(@CurrentStaff() staff: StaffPrincipal) {
    return this.receiving.snapshot(staff);
  }

  @Post("transporter-notes")
  @RequireStaffPermission("receiving.create-delivery")
  createNote(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(transporterNoteBodySchema)) body: TransporterNoteBody, @ReqMeta() meta: RequestMeta) {
    return this.receiving.createNote(staff, body, meta);
  }

  @Put("transporter-notes/:id")
  @RequireStaffPermission("receiving.create-delivery")
  updateNote(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(transporterNoteBodySchema)) body: TransporterNoteBody, @ReqMeta() meta: RequestMeta) {
    return this.receiving.updateNote(staff, id, body, meta);
  }

  @Post("transporter-notes/:id/growers")
  @RequireStaffPermission("receiving.add-grower")
  addGrower(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(addGrowerBodySchema)) body: AddGrowerBody, @ReqMeta() meta: RequestMeta) {
    return this.receiving.addGrower(staff, id, body, meta);
  }

  @Post("transporter-notes/:id/growers/remove")
  @HttpCode(200)
  @RequireStaffPermission("receiving.add-grower")
  removeGrower(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @Body(new ZodValidationPipe(removeGrowerBodySchema)) body: { index: number }, @ReqMeta() meta: RequestMeta) {
    return this.receiving.removeGrower(staff, id, body.index, meta);
  }

  @Post("transporter-notes/:id/complete")
  @HttpCode(200)
  @RequireStaffPermission("receiving.complete-delivery")
  completeNote(@CurrentStaff() staff: StaffPrincipal, @Param("id", idParam) id: string, @ReqMeta() meta: RequestMeta) {
    return this.receiving.completeNote(staff, id, meta);
  }

  @Post("bales")
  @RequireStaffPermission("receiving.capture-bale")
  captureBale(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(captureBaleBodySchema)) body: CaptureBaleBody, @ReqMeta() meta: RequestMeta) {
    return this.receiving.captureBale(staff, body, meta);
  }

  @Post("deliveries/complete")
  @HttpCode(200)
  @RequireStaffPermission("receiving.complete-delivery")
  completeDelivery(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(completeDeliveryBodySchema)) body: CompleteDeliveryBody, @ReqMeta() meta: RequestMeta) {
    return this.receiving.completeDelivery(staff, body, meta);
  }

  @Post("bales/eject")
  @HttpCode(200)
  @RequireStaffPermission("receiving.eject-bale")
  ejectBale(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(ejectBaleBodySchema)) body: EjectBaleBody, @ReqMeta() meta: RequestMeta) {
    return this.receiving.ejectBale(staff, body, meta);
  }

  /** Development scale simulator (refused in production). */
  @Post("scale/weigh")
  @RequireStaffPermission("receiving.capture-bale")
  weigh(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(weighBodySchema)) body: WeighBody) {
    return this.receiving.weigh(staff, body);
  }
}
