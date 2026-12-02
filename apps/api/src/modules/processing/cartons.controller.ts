import { Body, Controller, Get, Inject, Param, Post, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import {
  arrangeCartonsSchema,
  cancelReceiptSchema,
  cartonQuerySchema,
  closeDispatchSchema,
  createReceiptSchema,
  pageQuerySchema,
  receiptQuerySchema,
  scanCartonSchema,
  uuidSchema,
  type ArrangeCartonsInput,
  type CancelReceiptInput,
  type CartonQuery,
  type CloseDispatchInput,
  type CreateReceiptInput,
  type PageQuery,
  type ReceiptQuery,
  type ScanCartonInput,
} from "@tobacco/validation";
import { BuyerOnly, CurrentBuyer, RequireBuyerPermission, ReqMeta, type RequestMeta } from "../../common/decorators";
import type { BuyerPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { CartonsService } from "./cartons.service";

const uuid = new ZodValidationPipe(uuidSchema);

/** Processed tobacco in cartons: receive against a dispatch, print the labels, scan onto decks, reconcile the mass. See `CartonsService`. */
@ApiTags("buyer · processed cartons")
@ApiBearerAuth()
@BuyerOnly()
@Controller("buyer/processing")
export class CartonsController {
  constructor(@Inject(CartonsService) private readonly svc: CartonsService) {}

  // ── receipts from the factory ─────────────────────────────────────────
  @Get("receipts") @RequireBuyerPermission("buyer.processing.view")
  receipts(@CurrentBuyer() p: BuyerPrincipal, @Query(new ZodValidationPipe(receiptQuerySchema)) q: ReceiptQuery) { return this.svc.listReceipts(p, q); }

  @Post("receipts") @RequireBuyerPermission("buyer.returns.receive")
  createReceipt(@CurrentBuyer() p: BuyerPrincipal, @Body(new ZodValidationPipe(createReceiptSchema)) b: CreateReceiptInput, @ReqMeta() m: RequestMeta) { return this.svc.createReceipt(p, b, m); }

  @Get("receipts/:id") @RequireBuyerPermission("buyer.processing.view")
  receipt(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string) { return this.svc.getReceipt(p, id); }

  @Post("receipts/:id/cancel") @RequireBuyerPermission("buyer.returns.receive")
  cancelReceipt(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string, @Body(new ZodValidationPipe(cancelReceiptSchema)) b: CancelReceiptInput, @ReqMeta() m: RequestMeta) { return this.svc.cancelReceipt(p, id, b, m); }

  /** The carton label sheet (PDF): one Code 39 label per carton. */
  @Get("receipts/:id/labels") @RequireBuyerPermission("buyer.returns.receive")
  async labels(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string, @ReqMeta() m: RequestMeta, @Res() res: Response) {
    const file = await this.svc.labels(p, id, m);
    res.set({ "Content-Type": file.mimeType, "Content-Disposition": `attachment; filename="${file.filename}"`, "Content-Length": String(file.data.length), "Cache-Control": "no-store" });
    res.send(file.data);
  }

  @Post("receipts/:id/scan") @RequireBuyerPermission("buyer.returns.receive")
  scan(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string, @Body(new ZodValidationPipe(scanCartonSchema)) b: ScanCartonInput, @ReqMeta() m: RequestMeta) { return this.svc.scan(p, id, b, m); }

  @Post("receipts/:id/arrange-all") @RequireBuyerPermission("buyer.returns.receive")
  arrangeAll(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string, @Body(new ZodValidationPipe(arrangeCartonsSchema)) b: ArrangeCartonsInput, @ReqMeta() m: RequestMeta) { return this.svc.arrangeAll(p, id, b, m); }

  // ── processed stock ───────────────────────────────────────────────────
  @Get("cartons") @RequireBuyerPermission("buyer.processing.view")
  cartons(@CurrentBuyer() p: BuyerPrincipal, @Query(new ZodValidationPipe(cartonQuerySchema)) q: CartonQuery) { return this.svc.listCartons(p, q); }

  /** Cartons in stock by processed grade. Declared with the other fixed `cartons/…` path. */
  @Get("cartons/stock") @RequireBuyerPermission("buyer.processing.view")
  stock(@CurrentBuyer() p: BuyerPrincipal, @Query("warehouseId") warehouseId?: string) { return this.svc.stockByGrade(p, warehouseId && warehouseId.length ? warehouseId : undefined); }

  // ── what was sent against what came back ──────────────────────────────
  @Get("reconciliation") @RequireBuyerPermission("buyer.processing.view")
  reconciliations(@CurrentBuyer() p: BuyerPrincipal, @Query(new ZodValidationPipe(pageQuerySchema)) q: PageQuery) { return this.svc.listReconciliations(p, q); }

  @Get("reconciliation/:dispatchId") @RequireBuyerPermission("buyer.processing.view")
  reconciliation(@CurrentBuyer() p: BuyerPrincipal, @Param("dispatchId", uuid) id: string) { return this.svc.reconciliation(p, id); }

  @Post("reconciliation/:dispatchId/close") @RequireBuyerPermission("buyer.returns.receive")
  close(@CurrentBuyer() p: BuyerPrincipal, @Param("dispatchId", uuid) id: string, @Body(new ZodValidationPipe(closeDispatchSchema)) b: CloseDispatchInput, @ReqMeta() m: RequestMeta) { return this.svc.closeDispatch(p, id, b, m); }
}
