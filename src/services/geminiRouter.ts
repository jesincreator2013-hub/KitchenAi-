import { GoogleGenAI } from '@google/genai';
import type { AIEffort, AIDiagnosticEntry } from '../types/kitchen';
import { recordAIDiagnostic } from './aiAdapter';

export type FreeTierModelId = 
  | 'auto'
  | 'gemini-helium'
  | 'gemini-4-hydrogen'
  | 'gemini-3.8-flash'
  | 'gemini-3.6-flash'
  | 'gemini-3.5-flash-lite';

export interface GeminiRouterOptions {
  modelPreference?: FreeTierModelId;
  aiEffort?: AIEffort;
  systemInstruction?: string;
  temperature?: number;
  timeoutMs?: number;
}

const FREE_MODELS: Exclude<FreeTierModelId, 'auto'>[] = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
];

function mapEffortToThinkingLevel(effort: AIEffort = 'fast'): 'minimal' | 'low' | 'medium' | 'high' {
  switch (effort) {
    case 'fast':
      return 'minimal';
    case 'balanced':
      return 'medium';
    case 'deep':
      return 'high';
    default:
      return 'minimal';
  }
}

function getApiKey(): string {
  try {
    const env = (import.meta as { env?: Record<string, string | undefined> }).env;
    return env?.VITE_GEMINI_API_KEY || env?.GEMINI_API_KEY || '';
  } catch {
    return '';
  }
}

export async function callGeminiFreeTierRouter(
  prompt: string,
  options: GeminiRouterOptions = {}
): Promise<{ text: string; modelUsed: string }> {
  const apiKey = getApiKey();
  const effort = options.aiEffort || 'fast';
  const thinkingLevel = mapEffortToThinkingLevel(effort);
  const timeoutMs = options.timeoutMs || 30000;

  const modelsToTry = options.modelPreference && options.modelPreference !== 'auto'
    ? [options.modelPreference, ...FREE_MODELS.filter(m => m !== options.modelPreference)]
    : FREE_MODELS;

  let lastError: any = null;

  for (const modelId of modelsToTry) {
    const startTime = Date.now();
    try {
      if (!apiKey) {
        throw new Error('Missing VITE_GEMINI_API_KEY');
      }

      const ai = new GoogleGenAI({ apiKey });
      
      // Build config adhering strictly to free tier rules:
      // - No googleSearch or googleMaps grounding tools for gemini 3+, hydrogen, helium.
      // - Do NOT pass top_k or custom temperature/top_p on helium or 3.6-flash+.
      const isNewModel = modelId.includes('helium') || modelId.includes('hydrogen') || modelId.includes('3.8') || modelId.includes('3.6');
      
      const config: any = {
        thinkingConfig: { thinkingLevel },
      };

      if (!isNewModel) {
        config.temperature = options.temperature ?? 0.4;
      }

      if (options.systemInstruction) {
        config.systemInstruction = options.systemInstruction;
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      const responsePromise = ai.models.generateContent({
        model: modelId,
        contents: prompt,
        config,
      });

      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Timeout after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs)
      );

      const result = await Promise.race([responsePromise, timeoutPromise]);
      clearTimeout(timeoutId);

      const responseText = result.text || '';
      if (!responseText) {
        throw new Error('Empty response from model');
      }

      const durationMs = Date.now() - startTime;
      recordAIDiagnostic({
        tier: 'Free-Tier Gemini Router',
        model: modelId,
        endpoint: 'GoogleGenAI SDK',
        status: 200,
        ok: true,
        message: `Success with ${modelId} (effort: ${effort})`,
        durationMs,
      });

      return {
        text: responseText,
        modelUsed: modelId,
      };
    } catch (err: any) {
      const durationMs = Date.now() - startTime;
      const errorMsg = err?.message || String(err);
      lastError = err;

      recordAIDiagnostic({
        tier: 'Free-Tier Gemini Router',
        model: modelId,
        endpoint: 'GoogleGenAI SDK',
        status: err?.status || 500,
        ok: false,
        message: `Failed model ${modelId}: ${errorMsg}`,
        durationMs,
      });

      // If rate limit (429) or timeout/quota, proceed to next model in order
      if (errorMsg.includes('429') || errorMsg.includes('quota') || errorMsg.includes('Timeout') || errorMsg.includes('404')) {
        continue;
      }
      // For other unrecoverable errors on first try, still attempt failover
    }
  }

  // Fallback to Cloud Qwen3-0.6B if configured or local deterministic
  const qwenUrl = (() => {
    try {
      const env = (import.meta as { env?: Record<string, string | undefined> }).env;
      return env?.VITE_QWEN_CLOUD_URL || '';
    } catch {
      return '';
    }
  })();

  if (qwenUrl) {
    try {
      const res = await fetch(qwenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'qwen3:0.6b',
          messages: [
            ...(options.systemInstruction ? [{ role: 'system', content: options.systemInstruction }] : []),
            { role: 'user', content: prompt }
          ],
          aiEffort: effort,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const text = data?.choices?.[0]?.message?.content || data?.response || '';
        if (text) {
          return { text, modelUsed: 'qwen3:0.6b-cloud' };
        }
      }
    } catch {}
  }

  throw new Error(`All Free-Tier Gemini models and fallbacks failed. Last error: ${lastError?.message || 'Unknown error'}`);
}
