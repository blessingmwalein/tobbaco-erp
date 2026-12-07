import { Body, Controller, Get, Inject, Param, Patch, Post, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import {
  approveBlendSchema,
  blendQuerySchema,
  cancelBlendSchema,
  eligibleQuerySchema,
  collectBaleSchema,
  createBlendSchema,
  dispatchBlendSchema,
  rejectBlendSchema,
  swapBaleSchema,
  uncollectBaleSchema,
  updateBlendSchema,
  uuidSchema,
  type ApproveBlendInput,
  type BlendQuery,
  type CancelBlendInput,
  type CollectBaleInput,
  type CreateBlendInput,
  type DispatchBlendInput,
  type EligibleQuery,
  type RejectBlendInput,
  type SwapBaleInput,
  type UncollectBaleInput,
  type UpdateBlendInput,
} from "@tobacco/validation";
import { BuyerOnly, CurrentBuyer, RequireBuyerPermission, ReqMeta, type RequestMeta } from "../../common/decorators";
import type { BuyerPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { BlendsService } from "./blends.service";

const uuid = new ZodValidationPipe(uuidSchema);

/** Factory blends: recipe → approval (reserves the oldest bales) → picking instructions → scan to collect → dispatch. See `BlendsService`. */
@ApiTags("buyer · blends")
@ApiBearerAuth()
@BuyerOnly()
@Controller("buyer/processing/blends")
export class BlendsController {
  constructor(@Inject(BlendsService) private readonly svc: BlendsService) {}

  @Get() @RequireBuyerPermission("buyer.processing.view")
  list(@CurrentBuyer() p: BuyerPrincipal, @Query(new ZodValidationPipe(blendQuerySchema)) q: BlendQuery) { return this.svc.list(p, q); }

  /** Stock a recipe can draw on, by grade. Declared before `:id` so "stock" is never read as an id. */
  @Get("stock") @RequireBuyerPermission("buyer.processing.view")
  stock(@CurrentBuyer() p: BuyerPrincipal) { return this.svc.stockByGrade(p); }

  /** The bales one recipe line (a grade, and a tobacco component when it names one) could draw on, oldest first. */
  @Get("stock/eligible") @RequireBuyerPermission("buyer.processing.view")
  eligible(@CurrentBuyer() p: BuyerPrincipal, @Query(new ZodValidationPipe(eligibleQuerySchema)) q: EligibleQuery) { return this.svc.eligible(p, q.grade, q.component); }

  @Post() @RequireBuyerPermission("buyer.blend.manage")
  create(@CurrentBuyer() p: BuyerPrincipal, @Body(new ZodValidationPipe(createBlendSchema)) b: CreateBlendInput, @ReqMeta() m: RequestMeta) { return this.svc.create(p, b, m); }

  @Get(":id") @RequireBuyerPermission("buyer.processing.view")
  get(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string) { return this.svc.get(p, id); }

  @Patch(":id") @RequireBuyerPermission("buyer.blend.manage")
  update(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string, @Body(new ZodValidationPipe(updateBlendSchema)) b: UpdateBlendInput, @ReqMeta() m: RequestMeta) { return this.svc.update(p, id, b, m); }

  @Post(":id/submit") @RequireBuyerPermission("buyer.blend.manage")
  submit(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string, @ReqMeta() m: RequestMeta) { return this.svc.submit(p, id, m); }

  @Post(":id/approve") @RequireBuyerPermission("buyer.blend.approve")
  approve(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string, @Body(new ZodValidationPipe(approveBlendSchema)) b: ApproveBlendInput, @ReqMeta() m: RequestMeta) { return this.svc.approve(p, id, b, m); }

  @Post(":id/reject") @RequireBuyerPermission("buyer.blend.approve")
  reject(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string, @Body(new ZodValidationPipe(rejectBlendSchema)) b: RejectBlendInput, @ReqMeta() m: RequestMeta) { return this.svc.reject(p, id, b, m); }

  @Post(":id/cancel") @RequireBuyerPermission("buyer.blend.manage")
  cancel(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string, @Body(new ZodValidationPipe(cancelBlendSchema)) b: CancelBlendInput, @ReqMeta() m: RequestMeta) { return this.svc.cancel(p, id, b, m); }

  @Post(":id/swap") @RequireBuyerPermission("buyer.blend.approve")
  swap(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string, @Body(new ZodValidationPipe(swapBaleSchema)) b: SwapBaleInput, @ReqMeta() m: RequestMeta) { return this.svc.swap(p, id, b, m); }

  /** Print Picking Instructions: the location-sorted PDF. Printing starts the picking. */
  @Get(":id/picking-sheet") @RequireBuyerPermission("buyer.blend.collect")
  async pickingSheet(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string, @ReqMeta() m: RequestMeta, @Res() res: Response) {
    const file = await this.svc.pickingSheet(p, id, m);
    res.set({ "Content-Type": file.mimeType, "Content-Disposition": `attachment; filename="${file.filename}"`, "Content-Length": String(file.data.length), "Cache-Control": "no-store" });
    res.send(file.data);
  }

  @Post(":id/collect") @RequireBuyerPermission("buyer.blend.collect")
  collect(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string, @Body(new ZodValidationPipe(collectBaleSchema)) b: CollectBaleInput, @ReqMeta() m: RequestMeta) { return this.svc.collect(p, id, b, m); }

  @Post(":id/uncollect") @RequireBuyerPermission("buyer.blend.collect")
  uncollect(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string, @Body(new ZodValidationPipe(uncollectBaleSchema)) b: UncollectBaleInput, @ReqMeta() m: RequestMeta) { return this.svc.uncollect(p, id, b, m); }

  @Post(":id/dispatch") @RequireBuyerPermission("buyer.blend.collect")
  dispatch(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string, @Body(new ZodValidationPipe(dispatchBlendSchema)) b: DispatchBlendInput, @ReqMeta() m: RequestMeta) { return this.svc.dispatch(p, id, b, m); }
}

