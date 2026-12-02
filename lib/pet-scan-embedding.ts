import * as ort from "onnxruntime-web"

export { PET_SCAN_MODEL_VERSION } from "@/lib/pet-scan-constants"
const MODEL_URL = "https://huggingface.co/open-noodle/pet-recognition-small/resolve/9dd4c915be29a81b116b3e30eb996c59d0e7ede0/recognition/model.onnx"
const INPUT_SIZE = 224
const MEAN = [0.485, 0.456, 0.406]
const STD = [0.229, 0.224, 0.225]
const MODEL_CACHE_NAME = "pet-alert-ph-ai-model-v1"
const MODEL_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

let sharedSession: ort.InferenceSession | null = null
let sharedModelPromise: Promise<ort.InferenceSession> | null = null

async function getCachedModelResponse() {
  let cache: Cache | null = null
  if ("caches" in window) {
    try {
      cache = await window.caches.open(MODEL_CACHE_NAME)
      const cached = await cache.match(MODEL_URL)
      if (cached) {
        const cachedAt = Number(cached.headers.get("x-pet-alert-cached-at") || 0)
        if (cachedAt && Date.now() - cachedAt <= MODEL_CACHE_MAX_AGE_MS) return cached
        await cache.delete(MODEL_URL)
      }
    } catch { cache = null }
  }
  const response = await fetch(MODEL_URL, { cache: cache ? "no-cache" : "force-cache" })
  if (!response.ok || !cache) return response
  try {
    const headers = new Headers(response.headers)
    headers.set("x-pet-alert-cached-at", String(Date.now()))
    await cache.put(MODEL_URL, new Response(response.clone().body, { status: response.status, statusText: response.statusText, headers }))
  } catch { /* Cache quota or browser policy: use this response for this session. */ }
  return response
}

export async function loadPetScanModel(onProgress: (progress: number | null) => void = () => {}) {
  if (sharedSession) return sharedSession
  if (sharedModelPromise) return sharedModelPromise
  sharedModelPromise = (async () => {
    ort.env.wasm.numThreads = 1
    ort.env.wasm.proxy = false
    onProgress(0)
    const response = await getCachedModelResponse()
    if (!response.ok) throw new Error(`AI model download failed (${response.status}).`)
    const total = Number(response.headers.get("content-length")) || 0
    const reader = response.body?.getReader()
    if (!reader) throw new Error("This browser cannot stream the model. Please try another browser.")
    const chunks: Uint8Array[] = []
    let received = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      received += value.length
      onProgress(total ? Math.min(100, Math.round(received / total * 100)) : null)
    }
    const bytes = new Uint8Array(received)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
    const session = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"], graphOptimizationLevel: "all" })
    sharedSession = session
    onProgress(100)
    return session
  })()
  try { return await sharedModelPromise } catch (error) { sharedModelPromise = null; throw error }
}

function preprocessImage(file: Blob): Promise<ort.Tensor> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas")
        canvas.width = INPUT_SIZE
        canvas.height = INPUT_SIZE
        const context = canvas.getContext("2d", { willReadFrequently: true })
        if (!context) throw new Error("Could not prepare this photo for AI processing.")
        context.fillStyle = "#777777"
        context.fillRect(0, 0, INPUT_SIZE, INPUT_SIZE)
        const scale = Math.min(INPUT_SIZE / image.width, INPUT_SIZE / image.height)
        const width = Math.round(image.width * scale)
        const height = Math.round(image.height * scale)
        context.drawImage(image, (INPUT_SIZE - width) / 2, (INPUT_SIZE - height) / 2, width, height)
        const pixels = context.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE).data
        const tensorData = new Float32Array(3 * INPUT_SIZE * INPUT_SIZE)
        const plane = INPUT_SIZE * INPUT_SIZE
        for (let i = 0; i < plane; i++) {
          tensorData[i] = (pixels[i * 4] / 255 - MEAN[0]) / STD[0]
          tensorData[plane + i] = (pixels[i * 4 + 1] / 255 - MEAN[1]) / STD[1]
          tensorData[plane * 2 + i] = (pixels[i * 4 + 2] / 255 - MEAN[2]) / STD[2]
        }
        resolve(new ort.Tensor("float32", tensorData, [1, 3, INPUT_SIZE, INPUT_SIZE]))
      } catch (error) { reject(error) }
      finally { URL.revokeObjectURL(objectUrl) }
    }
    image.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error("Could not read this photo.")) }
    image.src = objectUrl
  })
}

export async function createPetEmbedding(session: ort.InferenceSession, file: Blob): Promise<number[]> {
  const input = await preprocessImage(file)
  const inputName = session.inputNames[0]
  const outputName = session.outputNames[0]
  if (!inputName || !outputName) throw new Error("The AI model input/output contract was unexpected.")
  const output = await session.run({ [inputName]: input })
  const values = Array.from(output[outputName].data as Float32Array)
  const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0))
  if (!norm || !Number.isFinite(norm)) throw new Error("The AI model returned an invalid embedding.")
  return values.map((value) => value / norm)
}
