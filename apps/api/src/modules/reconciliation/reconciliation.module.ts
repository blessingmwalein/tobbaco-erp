import { Module } from "@nestjs/common";
import { ReconciliationController } from "./reconciliation.controller";
import { ReconciliationService } from "./reconciliation.service";
import { ShortfallController } from "./shortfall.controller";
import { ShortfallService } from "./shortfall.service";

/** Purchase-level reconciliation: aggregate shipments + receiving, close, report, final warehouse allocation, and missing bales. */
@Module({ controllers: [ReconciliationController, ShortfallController], providers: [ReconciliationService, ShortfallService], exports: [ReconciliationService, ShortfallService] })
export class ReconciliationModule {}
