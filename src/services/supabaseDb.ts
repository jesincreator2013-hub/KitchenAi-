import { createClient } from '@supabase/supabase-js';
import type { Recipe } from '../types/kitchen';

function getSupabaseConfig() {
  try {
    const env = (import.meta as { env?: Record<string, string | undefined> }).env;
    const url = env?.VITE_SUPABASE_URL?.trim() || '';
    const anonKey = env?.VITE_SUPABASE_ANON_KEY?.trim() || '';
    if (!url || !anonKey) return null;
    return createClient(url, anonKey);
  } catch {
    return null;
  }
}

export async function searchSupabaseRecipes(
  query: string,
  filters?: { continent?: string; maxMinutes?: number; limit?: number }
): Promise<Recipe[]> {
  const supabase = getSupabaseConfig();
  if (!supabase) return [];

  try {
    let q = supabase.from('recipes').select('*');
    if (query.trim()) {
      q = q.textSearch('search_vector', query.trim(), { type: 'websearch', config: 'english' });
    }
    if (filters?.continent && filters.continent !== 'All') {
      q = q.eq('continent', filters.continent);
    }
    if (filters?.maxMinutes) {
      q = q.lte('cook_minutes', filters.maxMinutes);
    }
    q = q.limit(filters?.limit || 5);

    const { data, error } = await q;
    if (error || !data) return [];
    return data as Recipe[];
  } catch {
    return [];
  }
}
