import { createClient } from "@supabase/supabase-js"
import { NextResponse } from "next/server"
import { PET_SCAN_MODEL_VERSION } from "@/lib/pet-scan-constants"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  try {
    const body = await request.json() as { embedding?: number[] }
    const embedding = body.embedding
    if (!Array.isArray(embedding) || embedding.length !== 512 || embedding.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
      return NextResponse.json({ error: "The uploaded photo produced an invalid AI embedding." }, { status: 400 })
    }
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    if (!url || !key) throw new Error("Supabase public environment variables are not configured.")
    const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
    const { data: matches, error } = await supabase.rpc("search_pet_scan_matches", {
      p_embedding: `[${embedding.join(",")}]`,
      p_model_version: PET_SCAN_MODEL_VERSION,
      p_limit: 20,
    })
    if (error) throw error
    const rows = (matches || []) as Array<{ source_type: "missing_report" | "sighting"; source_id: string; similarity: number }>
    const reportIds = rows.filter((row) => row.source_type === "missing_report").map((row) => row.source_id)
    const sightingIds = rows.filter((row) => row.source_type === "sighting").map((row) => row.source_id)
    const [reports, sightings] = await Promise.all([
      reportIds.length ? supabase.from("missing_dogs").select("id,name,breed_details,photo_url,photo_path,region,city,barangay,created_at,status").in("id", reportIds).eq("status", "active") : Promise.resolve({ data: [], error: null }),
      sightingIds.length ? supabase.from("sightings").select("id,title,description,photo_url,photo_path,region,city,barangay,seen_at,created_at,status").in("id", sightingIds).eq("status", "active") : Promise.resolve({ data: [], error: null }),
    ])
    if (reports.error) throw reports.error
    if (sightings.error) throw sightings.error
    const byKey = new Map<string, Record<string, unknown>>()
    for (const row of reports.data || []) byKey.set(`missing_report:${row.id}`, { ...row, type: "missing_report", title: row.name || "Missing pet", breed: row.breed_details || null })
    for (const row of sightings.data || []) byKey.set(`sighting:${row.id}`, { ...row, type: "sighting", title: row.title || "Pet sighting" })
    const result = rows.flatMap((row) => {
      const candidate = byKey.get(`${row.source_type}:${row.source_id}`)
      return candidate ? [{ ...candidate, similarity: row.similarity }] : []
    }).sort((a, b) => Number(b.similarity) - Number(a.similarity)).slice(0, 10)
    return NextResponse.json({ matches: result }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    console.error("[Pet Alert PH] indexed scan search failed", error)
    return NextResponse.json({ error: "The indexed pet photo search is unavailable. An administrator may need to run the photo indexing tool." }, { status: 500 })
  }
}
