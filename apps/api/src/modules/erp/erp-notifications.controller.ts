import { Body, Controller, Get, HttpCode, Inject, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { markNotificationsReadSchema, type MarkNotificationsReadBody } from "@tobacco/validation";
import { CurrentStaff, StaffOnly } from "../../common/decorators";
import type { StaffPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ErpNotificationsService } from "./notifications/erp-notifications.service";

/** The bell. Any signed-in staff user: what is IN the list depends on their permissions and selling points (see the service). */
@ApiTags("erp · notifications")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/notifications")
export class ErpNotificationsController {
  constructor(@Inject(ErpNotificationsService) private readonly notifications: ErpNotificationsService) {}

  @Get()
  list(@CurrentStaff() staff: StaffPrincipal) {
    return this.notifications.list(staff);
  }

  @Post("read")
  @HttpCode(200)
  markRead(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(markNotificationsReadSchema)) body: MarkNotificationsReadBody) {
    return this.notifications.markRead(staff, body);
  }
}
