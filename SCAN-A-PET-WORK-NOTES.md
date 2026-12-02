# Scan a Pet implementation notes

The Scan a Pet workflow now uses precomputed embeddings:
- An administrator opens Admin / Moderation and taps **Scan all reported photos**.
- The admin browser runs the existing ONNX model over active Missing Pet report and Pet Sighting photos that do not yet have an embedding for the current model version.
- Embeddings are saved in the private `pet_scan_embeddings` Supabase table in small batches.
- A visitor's browser runs the model only on the visitor's uploaded photo.
- The visitor embedding is sent to `/api/public/scan-search`, which calls the restricted `search_pet_scan_matches` RPC and returns the closest active report/sighting metadata.
- Stored candidate photos are not downloaded and re-analyzed for each visitor scan.

Required setup: run `SCAN-A-PET-EMBEDDINGS-STARTER.sql` in Supabase and ensure `SUPABASE_SERVICE_ROLE_KEY` is configured as a server-only Vercel environment variable. See `SCAN-A-PET-ADMIN-INDEX-SETUP.md`.

The admin button can be run again after new reports or sightings are added. It skips existing embeddings for the current model version. Inaccessible photos are skipped and can be retried later. If the model or preprocessing changes, bump `PET_SCAN_MODEL_VERSION` and regenerate embeddings.

This is still a prototype visual-similarity system, not validated individual-pet identification. Scores are relative similarity values, not probabilities.
