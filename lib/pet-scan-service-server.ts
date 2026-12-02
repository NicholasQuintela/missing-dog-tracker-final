import { createClient as createSupabaseClient } from "@supabase/supabase-js"

/** Server-only Supabase service-role client for the public lazy-indexing workflow. */
export function getPetScanServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!url || !serviceKey) {
    throw new Error("Server configuration is missing SUPABASE_SERVICE_ROLE_KEY.")
  }

  return createSupabaseClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
}
