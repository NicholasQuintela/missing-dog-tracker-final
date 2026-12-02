import { NextResponse } from "next/server"
import { fetchAllRows, getPetScanAdminClient } from "@/lib/pet-scan-admin-server"
import { PET_SCAN_MODEL_VERSION } from "@/lib/pet-scan-constants"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type ReportRow = { id: string; name?: string | null; title?: string | null; description?: string | null; breed_details?: string | null; photo_url: string | null; photo_path?: string | null; region?: string | null; city?: string | null; barangay?: string | null; created_at?: string | null; seen_at?: string | null; owner_id?: string | null; reporter_id?: string | null }

export async function GET() {
  try {
    const auth = await getPetScanAdminClient()
    if (auth.error) return NextResponse.json({ error: auth.error }, { status: auth.status })
    const { admin } = auth

    const [reports, sightings, indexed, activeClaims] = await Promise.all([
      fetchAllRows<ReportRow>(admin.from("missing_dogs").select("id,name,photo_url,photo_path,region,city,barangay,created_at,owner_id").eq("status", "active").order("created_at", { ascending: true })),
      fetchAllRows<ReportRow>(admin.from("sightings").select("id,title,description,photo_url,photo_path,region,city,barangay,seen_at,created_at,reporter_id").eq("status", "active").order("created_at", { ascending: true })),
      fetchAllRows<{ source_type: string; source_id: string }>(admin.from("pet_scan_embeddings").select("source_type,source_id").eq("model_version", PET_SCAN_MODEL_VERSION)),
      fetchAllRows<{ source_type: string; source_id: string }>(admin.from("pet_scan_index_claims").select("source_type,source_id").gt("expires_at", new Date().toISOString())),
    ])

    const indexedKeys = new Set(indexed.map((item) => `${item.source_type}:${item.source_id}`))
    const claimedKeys = new Set(activeClaims.map((item) => `${item.source_type}:${item.source_id}`))
    const pending = [
      ...reports.filter((row) => row.photo_url || row.photo_path).map((row) => ({ id: row.id, type: "missing_report" as const, title: row.name || "Missing pet", photo_url: row.photo_url, photo_path: row.photo_path || null })),
      ...sightings.filter((row) => row.photo_url || row.photo_path).map((row) => ({ id: row.id, type: "sighting" as const, title: row.title || "Pet sighting", photo_url: row.photo_url, photo_path: row.photo_path || null })),
    ].filter((row) => !indexedKeys.has(`${row.type}:${row.id}`) && !claimedKeys.has(`${row.type}:${row.id}`))

    return NextResponse.json({
      modelVersion: PET_SCAN_MODEL_VERSION,
      totalReports: reports.length,
      totalSightings: sightings.length,
      indexedCount: indexed.length,
      pending,
    }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    console.error("[Pet Alert PH] scan index preparation failed", error)
    return NextResponse.json({ error: "Could not load the photo index. Confirm that the Scan a Pet SQL setup has been applied in Supabase." }, { status: 500 })
  }
}

type EmbeddingInput = { id: string; type: "missing_report" | "sighting"; embedding: number[] }
export async function POST(request: Request) {
  try {
    const auth = await getPetScanAdminClient()
    if (auth.error) return NextResponse.json({ error: auth.error }, { status: auth.status })
    const body = await request.json() as { embeddings?: EmbeddingInput[] }
    const inputs = body.embeddings
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 20) {
      return NextResponse.json({ error: "Send between 1 and 20 photo embeddings per batch." }, { status: 400 })
    }
    for (const item of inputs) {
      if (!item || !/^[0-9a-f-]{36}$/i.test(item.id) || !["missing_report", "sighting"].includes(item.type) || !Array.isArray(item.embedding) || item.embedding.length !== 512 || item.embedding.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
        return NextResponse.json({ error: "One or more embeddings have an invalid format." }, { status: 400 })
      }
    }

    const { admin } = auth
    const reportIds = inputs.filter((item) => item.type === "missing_report").map((item) => item.id)
    const sightingIds = inputs.filter((item) => item.type === "sighting").map((item) => item.id)
    const [reports, sightings] = await Promise.all([
      reportIds.length ? admin.from("missing_dogs").select("id,owner_id").in("id", reportIds).eq("status", "active") : Promise.resolve({ data: [], error: null }),
      sightingIds.length ? admin.from("sightings").select("id,reporter_id").in("id", sightingIds).eq("status", "active") : Promise.resolve({ data: [], error: null }),
    ])
    if (reports.error) throw reports.error
    if (sightings.error) throw sightings.error
    const owners = new Map<string, string | null>()
    for (const row of reports.data || []) owners.set(`missing_report:${row.id}`, row.owner_id || null)
    for (const row of sightings.data || []) owners.set(`sighting:${row.id}`, row.reporter_id || null)

    const rows = inputs.filter((item) => owners.has(`${item.type}:${item.id}`)).map((item) => ({
      source_type: item.type,
      source_id: item.id,
      owner_id: owners.get(`${item.type}:${item.id}`),
      model_version: PET_SCAN_MODEL_VERSION,
      embedding: `[${item.embedding.join(",")}]`,
      updated_at: new Date().toISOString(),
    }))
    if (rows.length) {
      const { error } = await admin.from("pet_scan_embeddings").upsert(rows, { onConflict: "source_type,source_id,model_version" })
      if (error) throw error
    }
    return NextResponse.json({ saved: rows.length, skipped: inputs.length - rows.length })
  } catch (error) {
    console.error("[Pet Alert PH] scan embedding batch save failed", error)
    return NextResponse.json({ error: "Unable to save this embedding batch. Check that the Scan a Pet SQL setup is applied and try again." }, { status: 500 })
  }
}
