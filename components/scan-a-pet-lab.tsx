"use client"

import { useRef, useState } from "react"
import { ArrowLeft, BrainCircuit, ImagePlus, Loader2, Search, ShieldCheck, X } from "lucide-react"
import Link from "next/link"
import { createPetEmbedding, loadPetScanModel } from "@/lib/pet-scan-embedding"
import { publicPhotoSrc } from "@/lib/public-photo"

type Candidate = {
  id: string
  type: "missing_report" | "sighting"
  title: string
  description?: string | null
  breed?: string | null
  photo_url: string | null
  photo_path?: string | null
  region?: string | null
  city?: string | null
  barangay?: string | null
  created_at?: string | null
  seen_at?: string | null
  status: string
}
type Match = Candidate & { similarity: number; photoSrc: string }

function candidatePhoto(candidate: Candidate) {
  return publicPhotoSrc(candidate.photo_url, candidate.photo_path)
}

function PetPhotoPicker({ file, onChange }: { file: File | null; onChange: (file: File | null) => void }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<string | null>(null)
  function choose(next: File | null) {
    if (preview) URL.revokeObjectURL(preview)
    setPreview(next ? URL.createObjectURL(next) : null)
    onChange(next)
  }
  return <div className="rounded-2xl border bg-card p-4">
    <div className="mb-2 font-semibold">Your pet photo</div>
    <p className="mb-3 text-sm text-muted-foreground">Upload one clear photo of the pet you want to search for.</p>
    {preview ? <div className="relative mb-3 overflow-hidden rounded-xl bg-muted"><img src={preview} alt="Uploaded pet" className="max-h-80 w-full object-contain" /><button type="button" onClick={() => choose(null)} aria-label="Remove photo" className="absolute right-2 top-2 rounded-full bg-background/90 p-2 shadow"><X className="size-4" /></button></div> : <button type="button" onClick={() => inputRef.current?.click()} className="mb-3 flex min-h-48 w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed bg-muted/30 text-sm text-muted-foreground hover:bg-muted/60"><ImagePlus className="size-8" />Choose a photo</button>}
    {file && <p className="mb-2 break-all text-xs text-muted-foreground">{file.name} · {(file.size / 1024 / 1024).toFixed(1)} MB</p>}
    <input ref={inputRef} type="file" accept="image/*" className="hidden" onChange={(event) => { choose(event.target.files?.[0] ?? null); event.target.value = "" }} />
    {preview && <button type="button" onClick={() => inputRef.current?.click()} className="text-sm underline underline-offset-4">Change photo</button>}
  </div>
}

function MatchCard({ match }: { match: Match }) {
  const reportHref = match.type === "missing_report" ? `/?report=${encodeURIComponent(match.id)}` : `/?sighting=${encodeURIComponent(match.id)}`
  const location = [match.barangay, match.city, match.region].filter(Boolean).join(", ")
  const date = match.type === "sighting" ? match.seen_at : match.created_at
  return <article className="overflow-hidden rounded-2xl border bg-card">
    <div className="flex gap-3 p-3">
      <img src={match.photoSrc} alt="Pet in possible match" className="size-28 shrink-0 rounded-xl bg-muted object-cover" loading="lazy" />
      <div className="min-w-0 flex-1">
        <span className="inline-flex rounded-full bg-muted px-2 py-1 text-xs font-medium">{match.type === "missing_report" ? "Missing pet" : "Pet sighting"}</span>
        <h3 className="mt-1 line-clamp-2 font-semibold">{match.title}</h3>
        {match.breed && <p className="text-sm text-muted-foreground">{match.breed}</p>}
        {location && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{location}</p>}
        {date && <p className="mt-1 text-xs text-muted-foreground">{new Date(date).toLocaleDateString()}</p>}
        <p className="mt-2 text-xs text-muted-foreground">Visual similarity: {(Math.max(0, match.similarity) * 100).toFixed(1)}% <span className="italic">(not a probability)</span></p>
      </div>
    </div>
    {match.description && <p className="px-3 pb-3 text-sm text-muted-foreground line-clamp-3">{match.description}</p>}
    <Link href={reportHref} className="block border-t px-3 py-2.5 text-sm font-medium hover:bg-muted">View {match.type === "missing_report" ? "missing report" : "sighting"} →</Link>
  </article>
}

export function ScanAPet() {
  const [photo, setPhoto] = useState<File | null>(null)
  const [loading, setLoading] = useState(false)
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null)
  const [status, setStatus] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [matches, setMatches] = useState<Match[]>([])

  function handleDownloadProgress(progress: number | null) {
    setDownloadProgress(progress)
    setStatus(progress !== null ? `Downloading AI model: ${progress}%` : "Downloading AI model…")
  }

  async function scan() {
    if (!photo || loading) return
    setError(null)
    setMatches([])
    setLoading(true)
    try {
      setStatus("Loading the on-device AI model. Its first download is approximately 89 MB…")
      const session = await loadPetScanModel(handleDownloadProgress)
      setDownloadProgress(100)
      setStatus("Analyzing your photo on this device…")
      const uploadedEmbedding = await createPetEmbedding(session, photo)

      let newlyIndexed = 0
      let unavailable = 0
      let processed = 0
      setStatus("Checking for newly submitted pet photos…")
      while (true) {
        const claimResponse = await fetch("/api/public/scan-index-pending", { cache: "no-store" })
        const claimPayload = await claimResponse.json().catch(() => ({})) as {
          claimToken?: string
          pending?: Array<{ source_id: string; source_type: "missing_report" | "sighting"; title: string; photo_url: string | null; photo_path: string | null }>
          error?: string
        }
        if (!claimResponse.ok) throw new Error(claimPayload.error || "Unable to check for newly submitted pet photos.")
        const pending = claimPayload.pending || []
        if (!pending.length) break
        if (!claimPayload.claimToken) throw new Error("The photo-index service did not provide a processing claim.")

        const embeddings: Array<{ id: string; type: "missing_report" | "sighting"; embedding: number[] }> = []
        for (const candidate of pending) {
          try {
            const photoResponse = await fetch(publicPhotoSrc(candidate.photo_url, candidate.photo_path), { cache: "force-cache" })
            if (!photoResponse.ok) throw new Error("Photo unavailable")
            const blob = await photoResponse.blob()
            if (!blob.type.startsWith("image/")) throw new Error("Not an image")
            const embedding = await createPetEmbedding(session, blob)
            embeddings.push({ id: candidate.source_id, type: candidate.source_type, embedding })
          } catch {
            unavailable++
          }
          processed++
          setStatus(`Indexing new report photos: ${processed} processed · ${newlyIndexed} saved · ${unavailable} unavailable…`)
        }

        if (embeddings.length) {
          const saveResponse = await fetch("/api/public/scan-index-save", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ claimToken: claimPayload.claimToken, embeddings }),
          })
          const savePayload = await saveResponse.json().catch(() => ({})) as { saved?: number; error?: string }
          if (!saveResponse.ok) throw new Error(savePayload.error || "Unable to save newly indexed pet photos.")
          newlyIndexed += Number(savePayload.saved || 0)
        }
        // Photos that could not be fetched keep a short-lived claim so this scan
        // does not repeatedly retry the same broken image. The claim expires automatically.
      }

      setStatus(newlyIndexed
        ? `Indexed ${newlyIndexed} newly submitted photo${newlyIndexed === 1 ? "" : "s"}${unavailable ? `; ${unavailable} unavailable` : ""}. Searching all available indexed photos…`
        : "Searching all available indexed Missing Pet reports and Pet Sightings…")
      const searchResponse = await fetch("/api/public/scan-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ embedding: uploadedEmbedding }),
      })
      if (!searchResponse.ok) {
        const payload = await searchResponse.json().catch(() => ({}))
        throw new Error(payload.error || "Unable to search the indexed pet photos. The administrator may need to prepare the photo index first.")
      }
      const payload = await searchResponse.json() as { matches?: Array<Candidate & { similarity: number }> }
      const found: Match[] = (payload.matches || []).map((candidate) => ({
        ...candidate,
        photoSrc: candidatePhoto(candidate),
      }))
      found.sort((a, b) => b.similarity - a.similarity)
      setMatches(found.slice(0, 10))
      setStatus(`Scan complete. ${newlyIndexed ? `Indexed ${newlyIndexed} new photo${newlyIndexed === 1 ? "" : "s"}. ` : ""}Showing the closest available matches${unavailable ? ` (${unavailable} photos could not be processed)` : ""}.`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The scan failed. Please try again.")
      setStatus("")
    } finally {
      setLoading(false)
    }
  }

  return <main className="mx-auto min-h-screen w-full max-w-4xl px-4 pb-6 pt-[calc(env(safe-area-inset-top)+1.5rem)] sm:px-6">
    <Link href="/" className="mb-5 inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" />Back to Pet Alert PH</Link>
    <header className="mb-6 rounded-2xl border bg-card p-5 sm:p-7">
      <div className="mb-3 flex items-center gap-2 text-sm font-medium"><BrainCircuit className="size-5" />Scan a Pet</div>
      <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Find similar pets on Pet Alert PH</h1>
      <p className="mt-2 text-muted-foreground">Upload one photo. We'll compare it with active Missing Pet reports and Pet Sightings and show the closest visual matches.</p>
      <div className="mt-4 flex items-start gap-2 rounded-xl bg-muted p-3 text-sm"><ShieldCheck className="mt-0.5 size-4 shrink-0" /><span>Your uploaded photo is analyzed on your device; only its numerical AI embedding is sent for matching, not the photo itself. If new public report or sighting photos have not been indexed yet, your browser downloads and analyzes them once, then saves only their numerical embeddings privately in Supabase. Future scans reuse those embeddings. The AI model is downloaded when first needed (about 89 MB). Your browser may temporarily cache it for up to 30 days; browser storage cleanup or user settings can remove it sooner, in which case it will be downloaded again. The model is not permanently installed in the app.</span></div>
    </header>

    <PetPhotoPicker file={photo} onChange={(next) => { setPhoto(next); setMatches([]); setError(null); setStatus("") }} />
    <button type="button" onClick={() => void scan()} disabled={!photo || loading} className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50">{loading ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}{loading ? "Preparing photos and searching…" : "Scan for Similar Pets"}</button>
    {loading && downloadProgress !== null && downloadProgress < 100 && <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary transition-all" style={{ width: `${downloadProgress}%` }} /></div>}
    {status && <p role="status" className="mt-3 text-center text-sm text-muted-foreground">{status}</p>}
    {error && <div role="alert" className="mt-4 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{error}</div>}
    {!loading && matches.length > 0 && <section className="mt-6 space-y-3"><div><h2 className="text-xl font-bold">Possible matches</h2><p className="text-sm text-muted-foreground">Ranked by visual similarity. These are suggestions, not confirmed identities.</p></div><div className="grid gap-3 sm:grid-cols-2">{matches.map((match) => <MatchCard key={`${match.type}:${match.id}`} match={match} />)}</div></section>}
    {!loading && status.startsWith("Scan complete") && matches.length === 0 && <div className="mt-5 rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">No matching photos were available to display. Try a clearer pet photo or scan again later.</div>}
    <section className="mt-6 rounded-2xl border p-4 text-sm text-muted-foreground"><h2 className="mb-2 font-semibold text-foreground">Prototype limits</h2><ul className="list-disc space-y-1 pl-5"><li>Each scan first indexes available active Missing Pet reports and Pet Sightings that have not yet been indexed, then compares your photo against the stored embeddings.</li><li>Only reports with an available photo can be compared.</li><li>This model and similarity ranking have not yet been validated for individual-pet identification. Similarity scores are not probabilities or proof that two photos show the same animal.</li><li>Results should be verified by the report owner or sighting reporter before any reunion or claim.</li><li>Your uploaded photo and any newly submitted, unindexed report photos are analyzed on the device requesting the scan. Stored embeddings are reused on later scans. Different angles, poses, lighting, distance, and photo quality can affect the score.</li></ul></section>
    <p className="mt-4 text-xs text-muted-foreground">Model: pet-recognition-small · ONNX · 512-dimensional embeddings · 224×224 input</p>
  </main>
}
