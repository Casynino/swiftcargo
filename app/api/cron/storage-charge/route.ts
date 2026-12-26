import { NextResponse } from "next/server";

import { runJob } from "@/lib/jobs";
import { accrueLateCharges } from "@/lib/late-charge";
import { accrueStorage } from "@/lib/storage-charge";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Called by the Vercel scheduler just after midnight in Dar es Salaam
 * (vercel.json), when a new storage day begins, so every bill carries today's
 * storage before the first customer walks in. Same bearer check as the notice
 * job. Safe to repeat: a bill already at today's figure is left alone.
 *
 * The weekly late charge on goods released on credit rides the same run — it
 * is the same kind of line, landing on the same Dar midnight — and a failure
 * in one never stops the other.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }
  const result = await runJob("storage-charge", async () => {
    const r = await accrueStorage();
    let late = { checked: 0, charged: [] as string[] };
    try {
      late = await accrueLateCharges();
    } catch (error) {
      console.error("Late charge accrual failed", error);
    }
    return {
      checked: r.checked,
      charged: r.charged.length,
      creditChecked: late.checked,
      lateCharged: late.charged.length,
    };
  });
  return NextResponse.json(result);
}
