import type { Recipe } from '../types/kitchen';
import { recordAIDiagnostic } from './aiAdapter';

function getCloudSqlConfig() {
  try {
    const env = (import.meta as { env?: Record<string, string | undefined> }).env;
    return {
      apiUrl: env?.VITE_CLOUD_SQL_API_URL?.trim() || '',
      apiKey: env?.VITE_CLOUD_SQL_API_KEY?.trim() || '',
    };
  } catch {
    return { apiUrl: '', apiKey: '' };
  }
}

export async function searchCloudSqlRecipes(
  query: string,
  filters?: { continent?: string; maxMinutes?: number; limit?: number }
): Promise<Recipe[]> {
  const { apiUrl, apiKey } = getCloudSqlConfig();
  if (!apiUrl) return [];

  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (filters?.continent && filters.continent !== 'All') params.set('continent', filters.continent);
  if (filters?.maxMinutes) params.set('maxMinutes', String(filters.maxMinutes));
  params.set('limit', String(filters?.limit || 5));

  const url = `${apiUrl.replace(/\/+$/, '')}/recipes/search?${params.toString()}`;
  const startTime = Date.now();

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

    const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) {
      recordAIDiagnostic({
        tier: 'Google Cloud SQL API',
        model: 'Cloud SQL REST',
        endpoint: url,
        status: res.status,
        ok: false,
        message: `Cloud SQL search failed with HTTP ${res.status}`,
        durationMs: Date.now() - startTime,
      });
      return [];
    }

    const data = await res.json();
    const items = Array.isArray(data) ? data : data?.recipes || [];
    return items as Recipe[];
  } catch (err: any) {
    recordAIDiagnostic({
      tier: 'Google Cloud SQL API',
      model: 'Cloud SQL REST',
      endpoint: url,
      status: 504,
      ok: false,
      message: `Cloud SQL search error: ${err?.message || 'timeout/unreachable'}`,
      durationMs: Date.now() - startTime,
    });
    return [];
  }
}

export async function getCloudSqlRecipeById(id: string): Promise<Recipe | null> {
  const { apiUrl, apiKey } = getCloudSqlConfig();
  if (!apiUrl) return null;

  const url = `${apiUrl.replace(/\/+$/, '')}/recipes/${encodeURIComponent(id)}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

    const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) return null;
    const data = await res.json();
    return (data?.recipe || data) as Recipe;
  } catch {
    return null;
  }
}
