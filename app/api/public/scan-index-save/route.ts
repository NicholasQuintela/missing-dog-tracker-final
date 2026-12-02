import { NextResponse } from "next/server"
import { getPetScanServiceClient } from "@/lib/pet-scan-service-server"
import { PET_SCAN_MODEL_VERSION } from "@/lib/pet-scan-constants"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type EmbeddingInput = { id: string; type: "missing_report" | "sighting"; embedding: number[] }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function POST(request: Request) {
  try {
    const body = await request.json() as { claimToken?: string; embeddings?: EmbeddingInput[] }
    if (!body.claimToken || !UUID.test(body.claimToken)) return NextResponse.json({ error: "Invalid photo-index claim." }, { status: 400 })
    const inputs = body.embeddings
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 10) return NextResponse.json({ error: "Send between 1 and 10 photo embeddings per batch." }, { status: 400 })
    for (const item of inputs) {
      if (!item || !UUID.test(item.id) || !["missing_report", "sighting"].includes(item.type) || !Array.isArray(item.embedding) || item.embedding.length !== 512 || item.embedding.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
        return NextResponse.json({ error: "One or more embeddings have an invalid format." }, { status: 400 })
      }
    }

    const admin = getPetScanServiceClient()
    const { data: claims, error: claimError } = await admin.from("pet_scan_index_claims")
      .select("source_type,source_id,expires_at")
      .eq("claim_token", body.claimToken)
      .gt("expires_at", new Date().toISOString())
    if (claimError) throw claimError
    const claimKeys = new Set((claims || []).map((claim) => `${claim.source_type}:${claim.source_id}`))
    const eligible = inputs.filter((item) => claimKeys.has(`${item.type}:${item.id}`))
    if (!eligible.length) return NextResponse.json({ saved: 0, skipped: inputs.length })

    const reportIds = eligible.filter((item) => item.type === "missing_report").map((item) => item.id)
    const sightingIds = eligible.filter((item) => item.type === "sighting").map((item) => item.id)
    const [reports, sightings] = await Promise.all([
      reportIds.length ? admin.from("missing_dogs").select("id,owner_id").in("id", reportIds).eq("status", "active") : Promise.resolve({ data: [], error: null }),
      sightingIds.length ? admin.from("sightings").select("id,reporter_id").in("id", sightingIds).eq("status", "active") : Promise.resolve({ data: [], error: null }),
    ])
    if (reports.error) throw reports.error
    if (sightings.error) throw sightings.error
    const owners = new Map<string, string | null>()
    for (const row of reports.data || []) owners.set(`missing_report:${row.id}`, row.owner_id || null)
    for (const row of sightings.data || []) owners.set(`sighting:${row.id}`, row.reporter_id || null)

    const rows = eligible.filter((item) => owners.has(`${item.type}:${item.id}`)).map((item) => ({
      source_type: item.type,
      source_id: item.id,
      owner_id: owners.get(`${item.type}:${item.id}`),
      model_version: PET_SCAN_MODEL_VERSION,
      embedding: `[${item.embedding.join(",")}]`,
      updated_at: new Date().toISOString(),
    }))
    let savedCount = 0
    if (rows.length) {
      const { data: insertedRows, error } = await admin.from("pet_scan_embeddings")
        .upsert(rows, { onConflict: "source_type,source_id,model_version", ignoreDuplicates: true })
        .select("id")
      if (error) throw error
      savedCount = insertedRows?.length || 0
      const savedKeys = rows.map((row) => ({ source_type: row.source_type, source_id: row.source_id }))
      for (const key of savedKeys) {
        const { error: deleteError } = await admin.from("pet_scan_index_claims").delete()
          .eq("claim_token", body.claimToken).eq("source_type", key.source_type).eq("source_id", key.source_id)
        if (deleteError) throw deleteError
      }
    }
    return NextResponse.json({ saved: savedCount, skipped: inputs.length - savedCount })
  } catch (error) {
    console.error("[Pet Alert PH] lazy photo embedding save failed", error)
    return NextResponse.json({ error: "Unable to save newly indexed pet photos. Please try the scan again." }, { status: 500 })
  }
}
