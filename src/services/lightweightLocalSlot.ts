/**
 * Optional Future Tiny Offline LLM Slot (Disabled by Default)
 *
 * Reserved extension point for an ultra-lightweight quantized browser model
 * strictly capped at <= 100 MB (e.g., SmolLM2-135M-Instruct quantized q4/q8).
 *
 * Currently disabled so KitchenAI opens with 0 MB local model RAM overhead
 * and relies on Cloud AI + the deterministic 0 MB offline safety net.
 */

export interface LightweightModelCandidate {
  id: string;
  label: string;
  approxSizeMb: number;
  quantization: 'q4' | 'q8';
}

export interface LightweightLocalModelSlot {
  readonly enabled: boolean;
  readonly maxRecommendedSizeMb: number;
  readonly candidate: LightweightModelCandidate;
  isReady: () => boolean;
  load: () => Promise<boolean>;
  generateText: (prompt: string, timeoutMs?: number) => Promise<string | null>;
  unload: () => void;
}

export const LIGHTWEIGHT_LOCAL_SLOT_ENABLED = false;
export const LIGHTWEIGHT_LOCAL_MAX_MB = 100;

export const FUTURE_TINY_MODEL_CANDIDATE: LightweightModelCandidate = {
  id: 'SmolLM2-135M-Instruct-ONNX',
  label: 'SmolLM2-135M Quantized (<= 100 MB, Optional Future Slot)',
  approxSizeMb: 92,
  quantization: 'q4',
};

export const lightweightLocalSlot: LightweightLocalModelSlot = {
  enabled: LIGHTWEIGHT_LOCAL_SLOT_ENABLED,
  maxRecommendedSizeMb: LIGHTWEIGHT_LOCAL_MAX_MB,
  candidate: FUTURE_TINY_MODEL_CANDIDATE,
  isReady: () => false,
  load: async () => false,
  generateText: async () => null,
  unload: () => {
    // No-op while disabled
  },
};

export function getLightweightLocalSlotStatus(): {
  enabled: boolean;
  maxSizeMb: number;
  candidateLabel: string;
  ready: boolean;
} {
  return {
    enabled: lightweightLocalSlot.enabled,
    maxSizeMb: lightweightLocalSlot.maxRecommendedSizeMb,
    candidateLabel: lightweightLocalSlot.candidate.label,
    ready: lightweightLocalSlot.isReady(),
  };
}
