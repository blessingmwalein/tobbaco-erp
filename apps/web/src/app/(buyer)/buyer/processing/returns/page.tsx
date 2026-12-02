"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Processing returns are now recorded as Processed Tobacco Received (cartons with their own barcodes). Old links and bookmarks land there. */
export default function ProcessingReturnsPage() {
  const router = useRouter();
  useEffect(() => { router.replace("/buyer/processing/receipts"); }, [router]);
  return null;
}
