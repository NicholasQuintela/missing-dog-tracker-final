# Scan a Pet — model and implementation notes

## Current workflow

- Visitors upload one photo. Their browser generates a 512-dimensional embedding with ONNX Runtime Web/WASM CPU.
- The visitor embedding is sent to `/api/public/scan-search`; the original uploaded photo is not sent for matching.
- Supabase `pgvector` compares the visitor embedding against private embeddings previously generated for active Missing Pet reports and Pet Sightings.
- Candidate report/sighting photos are not downloaded and re-analyzed during every visitor scan. Result thumbnails still load through the existing public photo proxy.
- Administrators prepare stored photos from Admin / Moderation → **Scan a Pet · Photo Index** → **Scan all reported photos**.
- The admin indexer skips records already processed for the current model version. Run it again after new reports or sightings are added.

## Required production setup

1. Run `SCAN-A-PET-EMBEDDINGS-STARTER.sql` in Supabase SQL Editor.
2. Confirm the server-only `SUPABASE_SERVICE_ROLE_KEY` is configured in Vercel. Never expose it through a `NEXT_PUBLIC_` variable.
3. Deploy this project revision.
4. Sign in as a Pet Alert PH administrator and run the photo index button. Keep the admin page open until it finishes.
5. See `SCAN-A-PET-ADMIN-INDEX-SETUP.md` for the full procedure.

The admin browser downloads the pinned ONNX model if it is not cached, fetches stored images through the same-origin photo proxy, generates embeddings, and saves batches through an admin-protected API. Only the numerical vectors are stored in `pet_scan_embeddings`; the original photo storage, R2 delivery, Supabase photo backup, and proxy/cache architecture remain unchanged.

## Model details and limitations

- Model: `open-noodle/pet-recognition-small`.
- Pinned commit: `9dd4c915be29a81b116b3e30eb996c59d0e7ede0`.
- Embedding size: 512 dimensions, normalized.
- Input: 224×224 with letterboxing and ImageNet normalization.
- Model file: `https://huggingface.co/open-noodle/pet-recognition-small/resolve/9dd4c915be29a81b116b3e30eb996c59d0e7ede0/recognition/model.onnx`.
- The model publisher reports benchmark Top-1 identification of 53.5% on its Dogs-World whole-animal test and 91.3% on Cat Individual Images. These are publisher-reported benchmarks, not Pet Alert PH results.

This is still a prototype visual-similarity system, not validated individual-pet identification. Scores are relative similarity values, not probabilities or proof that two photos show the same animal. Different angles, poses, lighting, distance, and image quality can affect results. Validate with local examples before relying on matches for reunions or claims.

## Model updates

Embeddings are tied to `PET_SCAN_MODEL_VERSION` in `lib/pet-scan-constants.ts`. If the model or preprocessing changes, update that version and run the admin indexer again. Old-version vectors are not used by the current search function.

## Historic experimental lab

The initial experimental page compared two user-selected photos locally. That prototype is superseded by the indexed report/sighting search described above. The model still runs in the browser, uses one WASM thread and CPU execution, and may be slow or memory-intensive on older phones.
