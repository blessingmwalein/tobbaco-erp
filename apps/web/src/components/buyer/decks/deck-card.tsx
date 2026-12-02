"use client";

import { Layers } from "lucide-react";
import type { DeckDto } from "@tobacco/shared";
import { Badge, ProgressBar, cn } from "@tobacco/ui";

/** How full a deck is, in words and as a tone: empty, filling, nearly full (90%+), full. */
export function deckFill(deck: Pick<DeckDto, "count" | "capacity" | "full">): { text: string; tone: "primary" | "success" | "warning" | "danger" } {
  if (deck.capacity === null) return { text: `${deck.count} bales`, tone: "primary" };
  const text = `${deck.count} of ${deck.capacity}`;
  if (deck.full) return { text, tone: "danger" };
  return { text, tone: deck.count / deck.capacity >= 0.9 ? "warning" : "success" };
}

/** What grade the deck is for: the one on it, else the one set aside for it, else open. */
export const deckGradeText = (deck: Pick<DeckDto, "contents" | "grade">): string => (deck.contents.length ? deck.contents.join(" + ") : (deck.grade ?? "Any grade"));

/** One deck: its code and pallet, the grade on it, and a gauge of how full it is. `highlight` marks the deck a bale was just put on. */
export function DeckCard({ deck, highlight, onClick, actions }: { deck: DeckDto; highlight?: boolean; onClick?: () => void; actions?: React.ReactNode }) {
  const fill = deckFill(deck);
  const mixed = deck.contents.length > 1;
  return (
    <div
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={onClick ? (e) => { if (e.key === "Enter" || e.key === " ") onClick(); } : undefined}
      data-testid={`deck-${deck.code}`}
      className={cn("flex flex-col gap-2 rounded-xl border bg-surface p-3 text-left transition-colors", highlight ? "border-primary ring-2 ring-primary/30" : "border-border", onClick && "cursor-pointer hover:border-primary/50")}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-semibold"><Layers className="size-3.5 text-muted-foreground" aria-hidden /> Deck {deck.code}</p>
          <p className="text-xs text-muted-foreground">Bay {deck.bayCode}{deck.palletLabel ? ` · pallet ${deck.palletLabel}` : ""}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {deck.full ? <Badge tone="danger">Full</Badge> : null}
          {mixed ? <Badge tone="warning">Mixed grades</Badge> : null}
        </div>
      </div>
      <p className="truncate text-sm" title={deckGradeText(deck)}>{deckGradeText(deck)}</p>
      <div className="space-y-1">
        <ProgressBar value={deck.count} max={deck.capacity ?? Math.max(deck.count, 1)} tone={fill.tone} label={`Deck ${deck.code} fill`} />
        <p className="text-xs text-muted-foreground">{fill.text}{deck.free !== null && !deck.full ? ` · ${deck.free} free` : ""}</p>
      </div>
      {actions}
    </div>
  );
}
