import { Body, Controller, Get, Inject, Param, Patch, Post, Query, Res } from "@nestjs/common";
import {
  buyerShipmentArrivalSchema,
  buyerShipmentImportSchema,
  createBuyerShipmentSchema,
  shipmentCancelSchema,
  shipmentDispatchSchema,
  shipmentExportQuerySchema,
  shipmentRemoveBaleSchema,
  shipmentScanBodySchema,
  updateBuyerShipmentSchema,
  type CreateBuyerShipmentInput,
  type ShipmentScanBody,
  type UpdateBuyerShipmentInput,
} from "@tobacco/validation";
import type { Response } from "express";
import { BuyerOnly, CurrentBuyer, RequireBuyerPermission, ReqMeta, type RequestMeta } from "../../common/decorators";
import type { BuyerPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ShipmentLoadingService } from "./shipments.loading.service";
import { ShipmentsService } from "./shipments.service";

@BuyerOnly()
@Controller("buyer/shipments")
export class ShipmentsController {
  constructor(
    @Inject(ShipmentsService) private readonly service: ShipmentsService,
    @Inject(ShipmentLoadingService) private readonly loading: ShipmentLoadingService,
  ) {}

  @Get()
  @RequireBuyerPermission("buyer.receiving.view")
  list(@CurrentBuyer() actor: BuyerPrincipal, @Query() query: { status?: string; search?: string; purchaseId?: string }) { return this.service.list(actor, query); }

  /** Trucks on the road with the summary tiles. Declared before `:id` so "in-transit" is not read as an id. */
  @Get("in-transit")
  @RequireBuyerPermission("buyer.receiving.view")
  inTransit(@CurrentBuyer() actor: BuyerPrincipal) { return this.service.inTransit(actor); }

  @Get("imports/:id")
  @RequireBuyerPermission("buyer.receiving.view")
  preview(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string) { return this.service.preview(actor, id); }

  // ── created in the system by the dispatch clerk ───────────────────────
  /** Start a shipment: purchase, destination, truck, driver and the truck's capacity in bales. It is a DRAFT until dispatched. */
  @Post()
  @RequireBuyerPermission("buyer.shipments.manage")
  create(@CurrentBuyer() actor: BuyerPrincipal, @Body(new ZodValidationPipe(createBuyerShipmentSchema)) body: CreateBuyerShipmentInput, @ReqMeta() meta: RequestMeta) { return this.loading.create(actor, body, meta); }

  /** The loading workspace / shipment detail: loaded bales, capacity, what is left on the purchase. */
  @Get(":id/loading")
  @RequireBuyerPermission("buyer.receiving.view")
  loadingView(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string) { return this.loading.get(actor, id); }

  @Patch(":id")
  @RequireBuyerPermission("buyer.shipments.manage")
  update(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string, @Body(new ZodValidationPipe(updateBuyerShipmentSchema)) body: UpdateBuyerShipmentInput, @ReqMeta() meta: RequestMeta) { return this.loading.update(actor, id, body, meta); }

  @Post(":id/scan")
  @RequireBuyerPermission("buyer.shipments.scan")
  scan(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string, @Body(new ZodValidationPipe(shipmentScanBodySchema)) body: ShipmentScanBody, @ReqMeta() meta: RequestMeta) { return this.loading.scan(actor, id, body, meta); }

  @Post(":id/remove-bale")
  @RequireBuyerPermission("buyer.shipments.scan")
  removeBale(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string, @Body(new ZodValidationPipe(shipmentRemoveBaleSchema)) body: { baleId: string }, @ReqMeta() meta: RequestMeta) { return this.loading.removeBale(actor, id, body.baleId, meta); }

  @Post(":id/dispatch")
  @RequireBuyerPermission("buyer.shipments.manage")
  dispatch(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string, @Body(new ZodValidationPipe(shipmentDispatchSchema)) body: { dispatchDate?: string }, @ReqMeta() meta: RequestMeta) { return this.loading.dispatch(actor, id, body, meta); }

  @Post(":id/cancel")
  @RequireBuyerPermission("buyer.shipments.manage")
  cancel(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string, @Body(new ZodValidationPipe(shipmentCancelSchema)) body: { reason: string }, @ReqMeta() meta: RequestMeta) { return this.loading.cancel(actor, id, body.reason, meta); }

  /** The shipment file (CSV or JSON), once the shipment has been dispatched. */
  @Get(":id/export")
  @RequireBuyerPermission("buyer.shipments.manage")
  async export(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string, @Query(new ZodValidationPipe(shipmentExportQuerySchema)) q: { format: "csv" | "json" }, @ReqMeta() meta: RequestMeta, @Res() response: Response) {
    const file = await this.loading.export(actor, id, q.format, meta);
    response.set({ "Content-Type": file.mimeType, "Content-Disposition": `attachment; filename="${file.filename}"`, "Content-Length": String(file.data.length) });
    response.send(file.data);
  }

  // ── existing: file import (kept; the web no longer offers it) and arrival ─
  @Get(":id")
  @RequireBuyerPermission("buyer.receiving.view")
  get(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string) { return this.service.get(actor, id); }

  @Post("import")
  @RequireBuyerPermission("buyer.flowdisk.import")
  stage(@CurrentBuyer() actor: BuyerPrincipal, @Body(new ZodValidationPipe(buyerShipmentImportSchema)) body: any, @ReqMeta() meta: RequestMeta) { return this.service.stage(actor, body, meta); }

  @Post("imports/:id/confirm")
  @RequireBuyerPermission("buyer.flowdisk.import")
  confirm(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string, @ReqMeta() meta: RequestMeta) { return this.service.confirm(actor, id, meta); }

  @Post(":id/arrive")
  @RequireBuyerPermission("buyer.receiving.scan")
  arrive(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string, @Body(new ZodValidationPipe(buyerShipmentArrivalSchema)) body: any, @ReqMeta() meta: RequestMeta) { return this.service.arrive(actor, id, body, meta); }
}
