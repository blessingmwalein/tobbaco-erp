import { Body, Controller, Get, HttpCode, Inject, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import {
  checkFloorSummaryQuerySchema,
  gdnBodySchema,
  interruptedTicketBodySchema,
  printTicketsBodySchema,
  reversePrintingBodySchema,
  scanTicketBodySchema,
  setStartBarcodeBodySchema,
  splitSaleNoteBodySchema,
  type CheckFloorSummaryQuery,
  type GdnBody,
  type InterruptedTicketBody,
  type PrintTicketsBody,
  type ReversePrintingBody,
  type ScanTicketBody,
  type SetStartBarcodeBody,
  type SplitSaleNoteBody,
} from "@tobacco/validation";
import { CurrentStaff, ReqMeta, RequireStaffPermission, StaffOnly, type RequestMeta } from "../../common/decorators";
import type { StaffPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ErpFloorSummaryService } from "./floor-summary/erp-floor-summary.service";
import { ErpTicketsService } from "./tickets/erp-tickets.service";

/** Ticket printing (Manual 04). Every route names its permission; the service enforces the selling-point scope. */
@ApiTags("erp · tickets")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/tickets")
export class ErpTicketsController {
  constructor(@Inject(ErpTicketsService) private readonly tickets: ErpTicketsService) {}

  /** Never refuses a signed-in user: the content is filtered by permission inside the service. */
  @Get("snapshot")
  snapshot(@CurrentStaff() staff: StaffPrincipal) {
    return this.tickets.snapshot(staff);
  }

  @Post("deliveries/start-barcode")
  @HttpCode(200)
  @RequireStaffPermission("tickets.allocate")
  setStart(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(setStartBarcodeBodySchema)) body: SetStartBarcodeBody, @ReqMeta() meta: RequestMeta) {
    return this.tickets.setStartBarcode(staff, body, meta);
  }

  @Post("deliveries/next-barcode")
  @HttpCode(200)
  @RequireStaffPermission("tickets.allocate")
  useNext(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(gdnBodySchema)) body: GdnBody, @ReqMeta() meta: RequestMeta) {
    return this.tickets.useNextBarcode(staff, body, meta);
  }

  @Post("deliveries/split-note")
  @HttpCode(200)
  @RequireStaffPermission("tickets.allocate")
  splitNote(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(splitSaleNoteBodySchema)) body: SplitSaleNoteBody, @ReqMeta() meta: RequestMeta) {
    return this.tickets.splitSaleNote(staff, body, meta);
  }

  @Post("deliveries/print")
  @HttpCode(200)
  @RequireStaffPermission("tickets.print")
  print(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(printTicketsBodySchema)) body: PrintTicketsBody, @ReqMeta() meta: RequestMeta) {
    return this.tickets.printTickets(staff, body, meta);
  }

  @Post("deliveries/confirm")
  @HttpCode(200)
  @RequireStaffPermission("tickets.confirm")
  confirm(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(gdnBodySchema)) body: GdnBody, @ReqMeta() meta: RequestMeta) {
    return this.tickets.confirm(staff, body, meta);
  }

  @Post("deliveries/reverse")
  @HttpCode(200)
  @RequireStaffPermission("tickets.reverse-printing")
  reverse(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(reversePrintingBodySchema)) body: ReversePrintingBody, @ReqMeta() meta: RequestMeta) {
    return this.tickets.reverse(staff, body, meta);
  }

  @Post("deliveries/interrupted")
  @HttpCode(200)
  @RequireStaffPermission("tickets.interrupt")
  interrupted(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(interruptedTicketBodySchema)) body: InterruptedTicketBody, @ReqMeta() meta: RequestMeta) {
    return this.tickets.interrupted(staff, body, meta);
  }
}

/** Floor summary (Manual 05): scan tickets into rows; the last scan of a delivery completes it. */
@ApiTags("erp · floor summary")
@ApiBearerAuth()
@StaffOnly()
@Controller("erp/floor-summary")
export class ErpFloorSummaryController {
  constructor(@Inject(ErpFloorSummaryService) private readonly floor: ErpFloorSummaryService) {}

  /** Never refuses a signed-in user: the content is filtered by permission inside the service. */
  @Get("snapshot")
  snapshot(@CurrentStaff() staff: StaffPrincipal) {
    return this.floor.snapshot(staff);
  }

  @Get("check")
  @RequireStaffPermission("floor-summary.view")
  check(@CurrentStaff() staff: StaffPrincipal, @Query(new ZodValidationPipe(checkFloorSummaryQuerySchema)) q: CheckFloorSummaryQuery) {
    return this.floor.check(staff, q);
  }

  @Post("scan")
  @HttpCode(200)
  @RequireStaffPermission("floor-summary.scan")
  scan(@CurrentStaff() staff: StaffPrincipal, @Body(new ZodValidationPipe(scanTicketBodySchema)) body: ScanTicketBody, @ReqMeta() meta: RequestMeta) {
    return this.floor.scan(staff, body, meta);
  }
}
