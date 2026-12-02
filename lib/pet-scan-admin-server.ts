import { createClient as createSupabaseClient } from "@supabase/supabase-js"
import { createClient as createServerClient } from "@/lib/supabase/server"

export async function getPetScanAdminClient() {
  const sessionClient = await createServerClient()
  const { data: userData, error: userError } = await sessionClient.auth.getUser()
  if (userError || !userData.user) return { error: "Please log in to access the pet photo index.", status: 401 as const }
  const { data: role, error: roleError } = await sessionClient.rpc("get_my_pet_alert_admin_role")
  if (roleError || typeof role !== "string" || !role) return { error: "Administrator access is required.", status: 403 as const }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !serviceKey) return { error: "Server configuration is missing SUPABASE_SERVICE_ROLE_KEY.", status: 500 as const }

  const admin = createSupabaseClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
  return { admin, user: userData.user, error: null, status: 200 as const }
}

export async function fetchAllRows<T>(query: any): Promise<T[]> {
  const rows: T[] = []
  const pageSize = 1000
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await query.range(from, from + pageSize - 1)
    if (error) throw error
    const page = (data || []) as T[]
    rows.push(...page)
    if (page.length < pageSize) break
  }
  return rows
}
