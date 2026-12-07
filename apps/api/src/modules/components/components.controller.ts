import { Body, Controller, Get, Inject, Param, Patch, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import {
  assignComponentSchema,
  createComponentSchema,
  updateComponentSchema,
  uuidSchema,
  type AssignComponentInput,
  type CreateComponentInput,
  type UpdateComponentInput,
} from "@tobacco/validation";
import { BuyerOnly, CurrentBuyer, RequireBuyerPermission, ReqMeta, type RequestMeta } from "../../common/decorators";
import type { BuyerPrincipal } from "../../common/principal";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { ComponentsService } from "./components.service";

const uuid = new ZodValidationPipe(uuidSchema);

/** Tobacco components: the configurable list, and setting a bale's component (audited). See `ComponentsService`. */
@ApiTags("buyer · tobacco components")
@ApiBearerAuth()
@BuyerOnly()
@Controller("components")
export class ComponentsController {
  constructor(@Inject(ComponentsService) private readonly svc: ComponentsService) {}

  /** The list, with how many bales carry each. Inactive ones are included (the page greys them out). */
  @Get() @RequireBuyerPermission("buyer.warehouse.view")
  list(@CurrentBuyer() p: BuyerPrincipal) { return this.svc.list(p); }

  @Post() @RequireBuyerPermission("buyer.warehouse.manage")
  create(@CurrentBuyer() p: BuyerPrincipal, @Body(new ZodValidationPipe(createComponentSchema)) b: CreateComponentInput, @ReqMeta() m: RequestMeta) { return this.svc.create(p, b, m); }

  /** Set or clear the component of up to 500 bales. Declared before `:id` routes so "assign" is never read as an id. */
  @Post("assign") @RequireBuyerPermission("buyer.component.assign")
  assign(@CurrentBuyer() p: BuyerPrincipal, @Body(new ZodValidationPipe(assignComponentSchema)) b: AssignComponentInput, @ReqMeta() m: RequestMeta) { return this.svc.assign(p, b, m); }

  @Patch(":id") @RequireBuyerPermission("buyer.warehouse.manage")
  update(@CurrentBuyer() p: BuyerPrincipal, @Param("id", uuid) id: string, @Body(new ZodValidationPipe(updateComponentSchema)) b: UpdateComponentInput, @ReqMeta() m: RequestMeta) { return this.svc.update(p, id, b, m); }
}
