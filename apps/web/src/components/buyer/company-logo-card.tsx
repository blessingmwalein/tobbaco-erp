"use client";

import { useEffect, useRef, useState } from "react";
import { ImagePlus, Trash2 } from "lucide-react";
import { Button, Callout, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@tobacco/ui";
import { MAX_LOGO_BYTES } from "@tobacco/validation";
import { buyerApi, describeError, useBuyerMutation } from "@/lib/api";

/** File -> base64 (no `data:` prefix), the shape the logo endpoint takes. */
function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("The file could not be read"));
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(file);
  });
}

/**
 * The company logo, printed on the letterhead of every report and document. PNG or JPEG, under 1 MB. The server checks what the file
 * really is; this card only gives early feedback and a preview of what is stored.
 */
export function CompanyLogoCard({ hasLogo, onChanged }: { hasLogo: boolean; onChanged: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The logo is behind the sign-in, so it is fetched with the session and shown from a local object URL.
  useEffect(() => {
    let url: string | null = null;
    let cancelled = false;
    if (!hasLogo) return;
    buyerApi
      .download("/buyer/company/logo")
      .then(({ blob }) => {
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setPreview(url);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [hasLogo]);

  const upload = useBuyerMutation((file: File) => toBase64(file).then((dataBase64) => buyerApi.post("/buyer/company/logo", { filename: file.name, dataBase64 })), {
    success: "Logo saved",
    toastError: false,
    onSuccess: () => { setError(null); onChanged(); },
  });
  const remove = useBuyerMutation(() => buyerApi.delete("/buyer/company/logo"), { success: "Logo removed", toastError: false, onSuccess: () => { setError(null); onChanged(); } });

  function pick(file: File | undefined) {
    if (!file) return;
    if (!/^image\/(png|jpeg)$/.test(file.type)) return setError("Use a PNG or JPEG image");
    if (file.size > MAX_LOGO_BYTES) return setError("The logo must be smaller than 1 MB");
    setError(null);
    upload.mutate(file, { onError: (e) => setError(describeError(e)) });
  }

  return (
    <Card className="max-w-3xl" data-testid="logo-card">
      <CardHeader>
        <CardTitle>Letterhead logo</CardTitle>
        <CardDescription>Printed at the top of every report, dispatch note and label, with the company name, address and tax number above. PNG or JPEG, under 1 MB.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? <Callout tone="danger" title="Could not save the logo">{error}</Callout> : null}
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex size-24 items-center justify-center overflow-hidden rounded-xl border border-border bg-surface-secondary">
            {/* eslint-disable-next-line @next/next/no-img-element -- a blob: URL of the signed-in company's own logo */}
            {hasLogo && preview ? <img src={preview} alt="Company logo" className="max-h-full max-w-full object-contain" data-testid="logo-preview" /> : <span className="px-2 text-center text-xs text-muted-foreground">No logo</span>}
          </div>
          <div className="flex flex-wrap gap-2">
            <input ref={input} type="file" accept="image/png,image/jpeg" className="sr-only" aria-label="Choose a logo" data-testid="logo-input" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
            <Button type="button" variant="secondary" loading={upload.isPending} onClick={() => input.current?.click()}><ImagePlus /> {hasLogo ? "Replace logo" : "Upload logo"}</Button>
            {hasLogo ? <Button type="button" variant="ghost" loading={remove.isPending} onClick={() => remove.mutate(undefined as never, { onError: (e) => setError(describeError(e)) })}><Trash2 /> Remove</Button> : null}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
