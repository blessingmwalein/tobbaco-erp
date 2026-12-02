"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button, Callout, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input } from "@tobacco/ui";
import { formatDateTime, type ActivationLinkDto } from "@tobacco/shared";

export interface LinkInfo {
  userName: string;
  email: string;
  link: ActivationLinkDto;
}

/**
 * Shows the ONE-TIME link an administrator hands to a user (SMTP is not implemented yet, so this is how people get their first
 * password — or a new one). The link is shown here and nowhere else: it is not stored in clear and not written to the audit log.
 */
export function ActivationLinkDialog({ info, onClose }: { info: LinkInfo | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const isReset = info?.link.kind === "reset";

  const copy = async () => {
    if (!info) return;
    try {
      await navigator.clipboard.writeText(info.link.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      /* clipboard blocked — the field is selectable */
    }
  };

  return (
    <Dialog open={info !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="lg" data-testid="activation-link-dialog">
        {info ? (
          <>
            <DialogHeader>
              <DialogTitle>{isReset ? `Password reset link — ${info.userName}` : `Activation link — ${info.userName}`}</DialogTitle>
              <DialogDescription>
                {isReset
                  ? `Give this link to ${info.userName} so they can choose a new password.`
                  : `${info.userName} (${info.email}) has no password yet. Give them this link so they can activate the account.`}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="flex flex-col gap-4">
              <div className="flex items-center gap-2">
                <Input readOnly value={info.link.url} aria-label="One-time link" data-testid="activation-link" onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
                <Button type="button" variant="secondary" onClick={copy} data-testid="copy-activation-link">
                  {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
                </Button>
              </div>
              <Callout tone="warning" title="Shown once">
                The link works once and expires {formatDateTime(info.link.expiresAt)}. It is not stored anywhere you can read it again — close this
                window and you must issue a new link (which cancels this one).{" "}
                {info.link.emailed ? "A copy was also sent to the user's mailbox." : "No mail server is configured, so nothing was emailed."}
              </Callout>
            </DialogBody>
            <DialogFooter>
              <Button type="button" onClick={onClose}>
                Done
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
