import { Module } from "@nestjs/common";
import { BlendsController } from "./blends.controller";
import { BlendsService } from "./blends.service";
import { CartonsController } from "./cartons.controller";
import { CartonsService } from "./cartons.service";
import { ProcessingController } from "./processing.controller";
import { ProcessingService } from "./processing.service";

/** Processing companies, dispatches to the factory, the blends that feed them, and the processed cartons that come back. */
@Module({
  controllers: [ProcessingController, BlendsController, CartonsController],
  providers: [ProcessingService, BlendsService, CartonsService],
  exports: [ProcessingService, BlendsService, CartonsService],
})
export class ProcessingModule {}
