import { NextResponse } from "next/server"
import { randomUUID } from "node:crypto"
import { getPetScanServiceClient } from "@/lib/pet-scan-service-server"
import { PET_SCAN_MODEL_VERSION } from "@/lib/pet-scan-constants"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  try {
    const supabase = getPetScanServiceClient()
    const claimToken = randomUUID()
    const { data, error } = await supabase.rpc("claim_pet_scan_pending", {
      p_model_version: PET_SCAN_MODEL_VERSION,
      p_claim_token: claimToken,
      p_limit: 10,
    })
    if (error) {
      console.error("[Pet Alert PH] lazy photo claim failed", error)
      return NextResponse.json({ error: "Automatic photo indexing is not configured yet. Apply SCAN-A-PET-LAZY-INDEXING-MIGRATION.sql in Supabase." }, { status: 503 })
    }
    return NextResponse.json({ claimToken, pending: data || [] }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    console.error("[Pet Alert PH] lazy photo claim unavailable", error)
    return NextResponse.json({ error: "Unable to check for newly submitted pet photos." }, { status: 500 })
  }
}
