import { Module } from "@nestjs/common";
import { ShipmentLoadingService } from "./shipments.loading.service";
import { ShipmentsController } from "./shipments.controller";
import { ShipmentsService } from "./shipments.service";

@Module({ controllers: [ShipmentsController], providers: [ShipmentsService, ShipmentLoadingService], exports: [ShipmentsService, ShipmentLoadingService] })
export class ShipmentsModule {}
