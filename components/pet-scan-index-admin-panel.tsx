"use client"

import { useState } from "react"
import { AlertCircle, BrainCircuit, Loader2, Play, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { createPetEmbedding, loadPetScanModel } from "@/lib/pet-scan-embedding"
import { publicPhotoSrc } from "@/lib/public-photo"

type PendingPhoto = { id: string; type: "missing_report" | "sighting"; title: string; photo_url: string | null; photo_path: string | null }
type IndexStatus = { totalReports: number; totalSightings: number; indexedCount: number; pending: PendingPhoto[] }

export function PetScanIndexAdminPanel() {
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState(0)
  const [total, setTotal] = useState(0)
  const [modelProgress, setModelProgress] = useState<number | null>(null)
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")
  const [stats, setStats] = useState<IndexStatus | null>(null)

  async function loadStatus() {
    const response = await fetch("/api/admin/pet-scan-index", { cache: "no-store" })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload.error || "Unable to check the pet photo index.")
    setStats(payload as IndexStatus)
    return payload as IndexStatus
  }

  async function runIndexing() {
    if (running) return
    setError("")
    setMessage("")
    if (!window.confirm("Prepare the AI index for every active Missing Pet report and Pet Sighting with a photo? This downloads the AI model on this admin device and processes photos that have not been indexed yet. Visitors will not need to process these stored photos during their own scans.")) return
    setRunning(true)
    setProgress(0)
    setModelProgress(null)
    try {
      const status = await loadStatus()
      const pending = status.pending
      setTotal(pending.length)
      if (!pending.length) {
        setMessage("All active report and sighting photos are already indexed for the current AI model.")
        return
      }
      setMessage(`Preparing ${pending.length} new photo${pending.length === 1 ? "" : "s"}. Downloading the AI model if needed…`)
      const session = await loadPetScanModel((value) => setModelProgress(value))
      const batch: Array<{ id: string; type: PendingPhoto["type"]; embedding: number[] }> = []
      let saved = 0
      let skipped = 0
      for (let index = 0; index < pending.length; index++) {
        const photo = pending[index]
        try {
          const response = await fetch(publicPhotoSrc(photo.photo_url, photo.photo_path), { cache: "force-cache" })
          if (!response.ok) throw new Error("Photo unavailable")
          const blob = await response.blob()
          if (!blob.type.startsWith("image/")) throw new Error("Not an image")
          const embedding = await createPetEmbedding(session, blob)
          batch.push({ id: photo.id, type: photo.type, embedding })
        } catch {
          skipped++
        }
        setProgress(index + 1)
        setMessage(`Analyzing stored photos: ${index + 1} of ${pending.length} · ${saved} saved · ${skipped} skipped`)
        if (batch.length >= 10 || (index === pending.length - 1 && batch.length)) {
          const saveResponse = await fetch("/api/admin/pet-scan-index", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ embeddings: batch }),
          })
          const savePayload = await saveResponse.json()
          if (!saveResponse.ok) throw new Error(savePayload.error || "Unable to save the generated photo embeddings.")
          saved += Number(savePayload.saved || 0)
          skipped += Number(savePayload.skipped || 0)
          batch.length = 0
        }
      }
      await loadStatus()
      setMessage(`Indexing finished. Saved ${saved} photo embeddings; skipped ${skipped} unavailable or outdated photos. New visitors can now search the indexed photos without analyzing them again.`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The photo indexing process failed.")
    } finally {
      setRunning(false)
      setModelProgress(null)
    }
  }

  async function refreshStatus() {
    setError("")
    try { await loadStatus() } catch (caught) { setError(caught instanceof Error ? caught.message : "Unable to load index status.") }
  }

  return <section className="mt-6 rounded-2xl border bg-card p-4 sm:p-6">
    <div className="flex items-start gap-3">
      <div className="rounded-xl bg-primary/10 p-2 text-primary"><BrainCircuit className="size-5"/></div>
      <div className="min-w-0 flex-1">
        <h2 className="text-lg font-bold">Scan a Pet · Photo Index</h2>
        <p className="mt-1 text-sm text-muted-foreground">Manually index older or missed active Missing Pet reports and Pet Sightings. New photos are also indexed automatically the next time someone requests a Scan a Pet.</p>
      </div>
    </div>
    {stats && <div className="mt-4 grid grid-cols-3 gap-2">
      <div className="rounded-xl bg-muted p-3"><div className="text-xl font-bold tabular-nums">{stats.totalReports}</div><div className="text-xs text-muted-foreground">Active reports</div></div>
      <div className="rounded-xl bg-muted p-3"><div className="text-xl font-bold tabular-nums">{stats.totalSightings}</div><div className="text-xs text-muted-foreground">Active sightings</div></div>
      <div className="rounded-xl bg-muted p-3"><div className="text-xl font-bold tabular-nums">{stats.indexedCount}</div><div className="text-xs text-muted-foreground">Indexed photos</div></div>
    </div>}
    {running && <div className="mt-4 space-y-2">
      {modelProgress !== null && modelProgress < 100 && <p className="text-sm text-muted-foreground">AI model download: {modelProgress}%</p>}
      <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary transition-all" style={{ width: `${total ? progress / total * 100 : 0}%` }}/></div>
      <p className="text-xs text-muted-foreground tabular-nums">{progress} / {total} photos processed</p>
    </div>}
    {message && <p role="status" className="mt-4 text-sm text-muted-foreground">{message}</p>}
    {error && <div role="alert" className="mt-4 flex gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"><AlertCircle className="size-4 shrink-0"/>{error}</div>}
    <div className="mt-4 flex flex-wrap gap-2">
      <Button onClick={() => void runIndexing()} disabled={running}><Play className="size-4"/>{running ? "Indexing photos…" : "Scan all reported photos"}</Button>
      <Button variant="outline" onClick={() => void refreshStatus()} disabled={running}><RefreshCw className="size-4"/>Refresh status</Button>
    </div>
    <p className="mt-3 text-xs text-muted-foreground">Use this as a manual backup for older or missed photos. Normal users do not need to run or wait for the admin index: unindexed photos are picked up during their next Scan a Pet request. Apply both <code>SCAN-A-PET-EMBEDDINGS-STARTER.sql</code> and <code>SCAN-A-PET-LAZY-INDEXING-MIGRATION.sql</code> in Supabase.</p>
  </section>
}
