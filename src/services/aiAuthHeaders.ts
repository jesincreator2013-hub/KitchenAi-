import {auth} from './firebase';
import {AI_CLIENT_HEADER, AI_CLIENT_HEADER_VALUE} from '../../server/aiAuth';

// Shared headers for every /api/ai/* request the browser sends:
// - Authorization: Firebase ID token (verified server-side per request)
// - x-kitchenai-client: same-origin tripwire header checked by the AI guard
export async function buildAiAuthHeaders(
  extraHeaders?: Record<string, string>
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    [AI_CLIENT_HEADER]: AI_CLIENT_HEADER_VALUE,
    ...(extraHeaders || {}),
  };
  try {
    const token = await auth.currentUser?.getIdToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  } catch {
    // Token refresh failed; request will surface the server's sign-in message
  }
  return headers;
}

export function isAiAuthRequiredError(
  status: number | undefined,
  message?: string
): boolean {
  return status === 401 || /sign in to use the ai/i.test(message || '');
}
