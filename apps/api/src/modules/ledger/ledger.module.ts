import { Global, Module } from "@nestjs/common";
import { DeckArranger } from "./deck-arranger.service";
import { LedgerService } from "./ledger.service";

/** Global: receiving, movements, dispatch and returns all use the same ledger primitives. */
@Global()
@Module({ providers: [LedgerService, DeckArranger], exports: [LedgerService, DeckArranger] })
export class LedgerModule {}
