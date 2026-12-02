import { Body, Controller, Get, Inject, Param, Post, Query } from "@nestjs/common";
import {
  approveShortfallSchema,
  investigateShortfallSchema,
  raiseShortfallSchema,
  reopenShortfallSchema,
  resolveShortfallSchema,
  shortfallQuerySchema,
  type ApproveShortfallInput,
  type InvestigateShortfallInput,
  type RaiseShortfallInput,
  type ReopenShortfallInput,
  type ResolveShortfallInput,
  type ShortfallQuery,
} from "@tobacco/validation";
import { BuyerOnly, CurrentBuyer, RequireBuyerPermission, ReqMeta, type RequestMeta } from "../../common/decorators";
import type { BuyerPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ShortfallService } from "./shortfall.service";

/** Missing bales: report → investigate → resolve → approve. See `ShortfallService`. */
@BuyerOnly()
@Controller("buyer/shortfalls")
export class ShortfallController {
  constructor(@Inject(ShortfallService) private readonly service: ShortfallService) {}

  @Get()
  @RequireBuyerPermission("buyer.receiving.view")
  list(@CurrentBuyer() actor: BuyerPrincipal, @Query(new ZodValidationPipe(shortfallQuerySchema)) q: ShortfallQuery) { return this.service.list(actor, q); }

  /** Declared before `:id` so "raise" is never read as an id (it is a POST, but keep the order obvious). */
  @Post("raise")
  @RequireBuyerPermission("buyer.receiving.exceptions")
  raise(@CurrentBuyer() actor: BuyerPrincipal, @Body(new ZodValidationPipe(raiseShortfallSchema)) body: RaiseShortfallInput, @ReqMeta() meta: RequestMeta) { return this.service.raise(actor, body, meta); }

  @Get(":id")
  @RequireBuyerPermission("buyer.receiving.view")
  get(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string) { return this.service.get(actor, id); }

  @Post(":id/investigate")
  @RequireBuyerPermission("buyer.shortfall.investigate")
  investigate(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string, @Body(new ZodValidationPipe(investigateShortfallSchema)) body: InvestigateShortfallInput, @ReqMeta() meta: RequestMeta) { return this.service.investigate(actor, id, body, meta); }

  @Post(":id/resolve")
  @RequireBuyerPermission("buyer.shortfall.investigate")
  resolve(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string, @Body(new ZodValidationPipe(resolveShortfallSchema)) body: ResolveShortfallInput, @ReqMeta() meta: RequestMeta) { return this.service.resolve(actor, id, body, meta); }

  @Post(":id/approve")
  @RequireBuyerPermission("buyer.shortfall.approve")
  approve(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string, @Body(new ZodValidationPipe(approveShortfallSchema)) body: ApproveShortfallInput, @ReqMeta() meta: RequestMeta) { return this.service.approve(actor, id, body, meta); }

  @Post(":id/reopen")
  @RequireBuyerPermission("buyer.shortfall.approve")
  reopen(@CurrentBuyer() actor: BuyerPrincipal, @Param("id") id: string, @Body(new ZodValidationPipe(reopenShortfallSchema)) body: ReopenShortfallInput, @ReqMeta() meta: RequestMeta) { return this.service.reopen(actor, id, body, meta); }
}
