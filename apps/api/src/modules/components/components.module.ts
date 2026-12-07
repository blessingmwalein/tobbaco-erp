import { Module } from "@nestjs/common";
import { ComponentsController } from "./components.controller";
import { ComponentsService } from "./components.service";

/** Tobacco components (Lamina, Fines, ...): the configurable list and bulk classification of bales. */
@Module({ controllers: [ComponentsController], providers: [ComponentsService], exports: [ComponentsService] })
export class ComponentsModule {}
