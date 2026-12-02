# Scan a Pet: one-time admin photo indexing

This revision changes visitor scans to a precomputed-embedding workflow.

## One-time Supabase setup

1. Open the Pet Alert PH Supabase project.
2. Open **SQL Editor**.
3. Open `SCAN-A-PET-EMBEDDINGS-STARTER.sql` from this project.
4. Run the complete SQL script.
5. Confirm that `public.pet_scan_embeddings` and `public.search_pet_scan_matches(...)` were created.

The embeddings table is private. The web server writes it with `SUPABASE_SERVICE_ROLE_KEY`; visitors can only call the restricted search function, which returns active report/sighting IDs and similarity scores.

## Run the initial photo index

1. Deploy this website revision to Vercel.
2. Confirm the Vercel environment has `SUPABASE_SERVICE_ROLE_KEY` configured (the project already uses this server-only key for privileged photo/report operations).
3. Sign in with a Pet Alert PH administrator account.
4. Open **Admin / Moderation**.
5. Find **Scan a Pet · Photo Index**.
6. Tap **Scan all reported photos** and confirm.
7. Keep the admin page open until the process finishes.

The admin browser downloads the existing ONNX model if it is not cached, downloads each active report/sighting photo through the existing same-origin public photo proxy, generates its 512-dimensional embedding, and sends small batches to the server. The original photo files are not copied into the embeddings table.

The button skips photos that already have an embedding for the current model version. You can safely run it again after new reports or sightings are added; only unindexed active photos are processed. If a photo could not be loaded, it is skipped and can be retried by running the button again.

## Visitor scan behavior

A visitor's browser analyzes only the visitor's uploaded photo. The resulting embedding is sent to the public scan-search endpoint, which calls `search_pet_scan_matches` to compare it against the stored embeddings. Candidate report photos are no longer downloaded and re-analyzed for every visitor scan.

## Model updates

Embeddings are tied to `PET_SCAN_MODEL_VERSION`. If the ONNX model or preprocessing changes, update the model version and regenerate embeddings with the admin button. Existing embeddings from older versions are not mixed into new searches.

## Notes

- This is visual similarity assistance, not verified individual-pet identification.
- Reports/sightings must be active and have an accessible photo to be indexed and searched.
- Keep `SUPABASE_SERVICE_ROLE_KEY` server-only. Never expose it as a `NEXT_PUBLIC_` variable.
- The admin page must remain open while its browser performs the initial batch. For a very large future dataset, move the batch worker to a dedicated background job.
