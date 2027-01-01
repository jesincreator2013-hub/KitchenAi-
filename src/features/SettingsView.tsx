import {useEffect, useMemo, useState} from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Copy,
  Cpu,
  Database,
  Download,
  Globe,
  LogIn,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  UserPlus,
  Volume2,
  Wrench,
} from 'lucide-react';
import {AIEffortSelector} from '../components/AIEffortSelector';
import {EquipmentSelector} from '../components/EquipmentSelector';
import {ErrorBoundary} from '../components/ErrorBoundary';
import {ProviderHealthPanel} from '../components/ProviderHealthPanel';
import {ROLE_LABELS} from '../config/rbac';
import {useOptionalAuth} from '../context/AuthContext';
import {speakText, getCurrentTTSEngine} from '../services/ttsEngine';
import {COUNTRIES} from '../data/countries';
import {getLanguageEntry} from '../data/languages';
import {
  clearAIDiagnostics,
  getAIDiagnostics,
  runQuickAIDiagnosticTest,
  subscribeAIDiagnostics,
} from '../services/aiAdapter';
import {DEFAULT_EQUIPMENT} from '../services/equipmentService';
import {
  downloadKokoroVoicePack,
  getKokoroState,
  KOKORO_VOICES,
  setKokoroSelectedVoice,
  subscribeKokoroState,
  unloadKokoroModel,
  type KokoroEngineState,
} from '../services/kokoroService';
import {
  clearOldAiCache,
} from '../services/localQwenService';
import {getLightweightLocalSlotStatus} from '../services/lightweightLocalSlot';
import {
  buildAgentHandoffPrompt,
  buildMcpHostConfig,
  buildMcpManifest,
  buildOpenApiSpec,
  downloadJsonFile,
} from '../services/mcpManifest';
import {getEcosystemRecipePacks} from '../services/recipePackCdn';
import {getPlannedOpenSourceVoicePacks} from '../services/ttsAdapters';
import {
  groupVoicesByGender,
  speakWithWordHighlight,
  waitForSystemVoices,
} from '../services/voiceService';
import type {
  AIDiagnosticEntry,
  MealGoal,
  SpiceLevel,
  UserPreferences,
  VoicePersona,
} from '../types/kitchen';

interface SettingsViewProps {
  prefs: UserPreferences;
  onUpdatePrefs: (patch: Partial<UserPreferences>) => void;
  onOpenLanguageModal: () => void;
  onResetStorage: () => void;
  onOpenAdminPortal?: () => void;
  onOpenAuthModal?: (mode?: 'signin' | 'signup') => void;
}

const SPICE_LEVELS: SpiceLevel[] = ['Mild', 'Medium', 'Sri Lankan Spicy'];
const GOALS: MealGoal[] = [
  'Balanced',
  'Quick <20 min',
  'High Protein',
  'Low Oil',
  'Budget Saver',
  'Exam/Sports Fuel',
];

export function SettingsView({
  prefs,
  onUpdatePrefs,
  onOpenLanguageModal,
  onResetStorage,
  onOpenAdminPortal,
  onOpenAuthModal,
}: SettingsViewProps) {
  const authCtx = useOptionalAuth();
  const currentLang = getLanguageEntry(prefs.languageCode);
  const customPriceCount = Object.keys(prefs.customPrices).length;
  const [kokoroState, setKokoroState] = useState<KokoroEngineState>(() => getKokoroState());
  const [osVoices, setOsVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voiceFallbackMsg, setVoiceFallbackMsg] = useState<string | null>(null);
  const [mcpNotice, setMcpNotice] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<AIDiagnosticEntry[]>(() => getAIDiagnostics());
  const [testingDiag, setTestingDiag] = useState(false);
  const [repairingAi, setRepairingAi] = useState(false);
  const [repairNotice, setRepairNotice] = useState<string | null>(null);
  const tinySlotStatus = useMemo(() => getLightweightLocalSlotStatus(), []);

  const defaultMcpUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/api/mcp` : 'http://localhost:3000/api/mcp';
  const activeMcpUrl = prefs.mcpWorkerUrl?.trim() || defaultMcpUrl;

  useEffect(() => subscribeKokoroState(setKokoroState), []);
  useEffect(() => subscribeAIDiagnostics(setDiagnostics), []);
  useEffect(() => {
    let active = true;
    void waitForSystemVoices(1500).then((list) => {
      if (active) setOsVoices(list);
    });
    return () => {
      active = false;
    };
  }, []);

  const groupedVoices = useMemo(
    () => groupVoicesByGender(osVoices, prefs.languageCode),
    [osVoices, prefs.languageCode]
  );

  const updateVoicePatch = (patch: Partial<NonNullable<UserPreferences['voiceSettings']>>) => {
    onUpdatePrefs({
      voiceSettings: {
        persona: prefs.voiceSettings?.persona ?? 'neutral',
        rate: prefs.voiceSettings?.rate ?? 1,
        pitch: prefs.voiceSettings?.pitch ?? 1,
        preferredVoiceURI: prefs.voiceSettings?.preferredVoiceURI,
        useKokoroNeural: prefs.voiceSettings?.useKokoroNeural,
        kokoroVoiceId: prefs.voiceSettings?.kokoroVoiceId,
        ...patch,
      },
    });
  };

  const handleCopyMcpConfig = async () => {
    const configText = JSON.stringify(buildMcpHostConfig(activeMcpUrl), null, 2);
    try {
      await navigator.clipboard.writeText(configText);
      setMcpNotice('MCP config JSON copied to clipboard!');
      window.setTimeout(() => setMcpNotice(null), 3000);
    } catch {
      setMcpNotice('Copy blocked — download kitchenai-mcp-manifest.json below instead.');
    }
  };

  const handleAgentHandoff = async (agent: 'Claude' | 'Gemini' | 'ChatGPT' | 'Grok') => {
    const prompt = buildAgentHandoffPrompt({
      agent,
      equipment: prefs.equipment ?? DEFAULT_EQUIPMENT,
      countryCode: prefs.countryCode,
      languageName: currentLang.englishName,
    });
    try {
      await navigator.clipboard.writeText(prompt);
      setMcpNotice(`Copied ready-to-paste prompt for ${agent}!`);
      window.setTimeout(() => setMcpNotice(null), 3000);
    } catch {
      setMcpNotice(`Prompt prepared for ${agent}.`);
    }
  };

  const handleRunDiagnosticCheck = async () => {
    if (testingDiag) return;
    setTestingDiag(true);
    try {
      await runQuickAIDiagnosticTest();
    } finally {
      setTestingDiag(false);
    }
  };

  const handleClearOldAiCache = async () => {
    if (repairingAi) return;
    setRepairingAi(true);
    setRepairNotice(null);
    try {
      const res = await clearOldAiCache();
      onUpdatePrefs({aiRuntimeMode: 'gemini-studio'});
      setRepairNotice(
        `Cleared ${res.cachesCleared} old AI weight cache(s) and ${res.dbsCleared} local store(s). Cloud-First Safe Mode active.`
      );
    } finally {
      setRepairingAi(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-6">
      {/* Country & Currency */}
      <section className="rounded-3xl bg-white p-5 sm:p-6 border border-[#EFE6D5]">
        <h2 className="text-lg font-bold text-[#1F2937]">Country &amp; Currency Pricing</h2>
        <p className="mt-1 text-xs text-[#5C6573]">
          All recipe totals, cost per plate, and swap savings are calculated deterministically in code.
        </p>
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          {COUNTRIES.map((c) => {
            const active = prefs.countryCode === c.countryCode;
            return (
              <button
                key={c.countryCode}
                type="button"
                onClick={() => onUpdatePrefs({countryCode: c.countryCode})}
                className={`flex items-center gap-2 rounded-xl p-3 text-start transition border min-h-[48px] ${
                  active
                    ? 'border-[#1B7A43] bg-[#1B7A43]/10 text-[#1F2937]'
                    : 'border-[#EFE6D5] bg-[#FFF8EE]/60 text-[#4B5563] hover:bg-[#FFF8EE]'
                }`}
              >
                <span className="text-lg" aria-hidden="true">{c.flag}</span>
                <div className="min-w-0">
                  <p className="truncate text-xs font-bold text-[#1F2937]">{c.countryName}</p>
                  <p className="text-[11px] text-[#5C6573]">{c.currencyCode} ({c.currencySymbol.trim()})</p>
                </div>
              </button>
            );
          })}
        </div>
        {customPriceCount > 0 && (
          <p className="mt-3 text-xs text-[#1B7A43] font-medium tabular-nums">
            {customPriceCount} custom local shop price override(s) saved.
          </p>
        )}
      </section>

      {/* Language & RTL */}
      <section className="rounded-3xl bg-white p-5 sm:p-6 border border-[#EFE6D5] flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-[#1F2937]">Language &amp; Script</h2>
          <p className="mt-0.5 text-sm text-[#5C6573]">
            Current: <strong className="text-[#1F2937]">{currentLang.nativeName}</strong> ({currentLang.englishName})
            {currentLang.rtl ? ' · RTL Enabled' : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenLanguageModal}
          className="inline-flex items-center gap-2 rounded-xl bg-[#1B7A43] px-4 py-2.5 text-sm font-semibold text-white min-h-[44px]"
        >
          <Globe className="h-4 w-4" aria-hidden="true" />
          <span>Choose from 200+ Languages</span>
        </button>
      </section>

      {/* Multilingual Voice AI Chef Persona */}
      <section className="rounded-3xl bg-white p-5 sm:p-6 border border-[#EFE6D5] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-bold text-[#1F2937]">
              <Volume2 className="h-5 w-5 text-[#1B7A43]" aria-hidden="true" />
              <span>Voice AI Chef Settings</span>
            </h2>
            <p className="mt-0.5 text-xs text-[#5C6573]">
              Matches 3-tier hybrid TTS (Gemini online, Kokoro offline neural, device synthesis).
            </p>
          </div>
          <button
            type="button"
            onClick={async () => {
              setVoiceFallbackMsg(null);
              await speakText('Welcome to KitchenAI! Let us cook something fresh together.', {
                engineMode: prefs.voiceSettings?.engineMode ?? 'auto',
                geminiQuality: prefs.voiceSettings?.geminiQuality ?? 'fast',
                voicePersona: prefs.voiceSettings?.persona ?? 'neutral',
                rate: prefs.voiceSettings?.rate ?? 1,
                languageCode: prefs.languageCode,
                onEngineChange: (eng) => setVoiceFallbackMsg(`Speaking via ${eng}`),
              });
            }}
            className="rounded-xl border border-[#1B7A43] bg-[#1B7A43]/10 px-3.5 py-2 text-xs font-bold text-[#1B7A43] min-h-[38px]"
          >
            Test Voice
          </button>
        </div>

        {/* 3-Tier TTS Engine Mode & Quality Selector */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 mb-4">
          <div>
            <label className="block text-xs font-semibold text-[#5C6573] mb-1.5">Voice Engine Mode</label>
            <select
              value={prefs.voiceSettings?.engineMode ?? 'auto'}
              onChange={(e) => updateVoicePatch({ engineMode: e.target.value as any })}
              className="w-full rounded-xl border border-[#EFE6D5] bg-white px-3 py-2.5 text-xs font-semibold text-[#1F2937] focus:border-[#1B7A43] focus:outline-none"
            >
              <option value="auto">Auto (Gemini TTS → Offline Kokoro → Device)</option>
              <option value="gemini">Gemini TTS Only (Online)</option>
              <option value="kokoro">Offline Kokoro Neural</option>
              <option value="device">Device Voice Only</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#5C6573] mb-1.5">Gemini TTS Quality</label>
            <div className="flex gap-1.5">
              {[
                { id: 'fast', label: 'Fast (Lite)' },
                { id: 'expressive', label: 'Expressive (Full)' },
              ].map((q) => {
                const active = (prefs.voiceSettings?.geminiQuality ?? 'fast') === q.id;
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => updateVoicePatch({ geminiQuality: q.id as any })}
                    className={`flex-1 rounded-xl px-3 py-2 text-xs font-bold transition ${
                      active ? 'bg-[#1B7A43] text-white' : 'bg-[#FFF8EE] text-[#5C6573]'
                    }`}
                  >
                    {q.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <p className="mb-1.5 text-xs font-semibold text-[#5C6573]">Voice Style</p>
            <div className="flex gap-1.5">
              {(['female', 'male', 'neutral'] as VoicePersona[]).map((p) => {
                const active = (prefs.voiceSettings?.persona ?? 'neutral') === p;
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => updateVoicePatch({persona: p})}
                    className={`flex-1 rounded-xl px-2.5 py-2 text-xs font-bold capitalize min-h-[38px] ${
                      active ? 'bg-[#1B7A43] text-white' : 'bg-[#FFF8EE] text-[#5C6573]'
                    }`}
                  >
                    {p}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <p className="mb-1.5 text-xs font-semibold text-[#5C6573]">Speed</p>
            <div className="flex gap-1.5">
              {[0.8, 1, 1.25].map((r) => {
                const active = (prefs.voiceSettings?.rate ?? 1) === r;
                return (
                  <button
                    key={r}
                    type="button"
                    onClick={() => updateVoicePatch({rate: r})}
                    className={`flex-1 rounded-xl px-2 py-2 text-xs font-bold tabular-nums min-h-[38px] ${
                      active ? 'bg-[#F58220] text-white' : 'bg-[#FFF8EE] text-[#5C6573]'
                    }`}
                  >
                    {r}x
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <p className="mb-1.5 text-xs font-semibold text-[#5C6573]">Tone Pitch</p>
            <div className="flex gap-1.5">
              {[
                {val: 0.85, label: 'Low'},
                {val: 1, label: 'Mid'},
                {val: 1.15, label: 'Bright'},
              ].map((pt) => {
                const active = (prefs.voiceSettings?.pitch ?? 1) === pt.val;
                return (
                  <button
                    key={pt.val}
                    type="button"
                    onClick={() => updateVoicePatch({pitch: pt.val})}
                    className={`flex-1 rounded-xl px-2 py-2 text-xs font-bold min-h-[38px] ${
                      active ? 'bg-[#1B7A43] text-white' : 'bg-[#FFF8EE] text-[#5C6573]'
                    }`}
                  >
                    {pt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Grouped Real OS Voice Picker */}
        <div className="rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 p-3.5 space-y-2">
          <label htmlFor="os-voice-select" className="block text-xs font-bold text-[#1F2937]">
            Detected System Voices ({groupedVoices.all.length} available for {currentLang.nativeName})
          </label>
          <select
            id="os-voice-select"
            value={prefs.voiceSettings?.preferredVoiceURI ?? ''}
            onChange={(e) => updateVoicePatch({preferredVoiceURI: e.target.value || undefined})}
            className="w-full rounded-lg border border-[#EFE6D5] bg-white px-3 py-2 text-xs text-[#1F2937] focus:border-[#1B7A43] focus:outline-none min-h-[38px]"
          >
            <option value="">Auto-Match Best Voice (no silent female switch for Male)</option>
            {groupedVoices.male.length > 0 && (
              <optgroup label={`Male Voices (${groupedVoices.male.length})`}>
                {groupedVoices.male.map((v) => (
                  <option key={v.voiceURI} value={v.voiceURI}>
                    {v.name} ({v.lang})
                  </option>
                ))}
              </optgroup>
            )}
            {groupedVoices.female.length > 0 && (
              <optgroup label={`Female Voices (${groupedVoices.female.length})`}>
                {groupedVoices.female.map((v) => (
                  <option key={v.voiceURI} value={v.voiceURI}>
                    {v.name} ({v.lang})
                  </option>
                ))}
              </optgroup>
            )}
            {groupedVoices.neutral.length > 0 && (
              <optgroup label={`Neutral / Other (${groupedVoices.neutral.length})`}>
                {groupedVoices.neutral.map((v) => (
                  <option key={v.voiceURI} value={v.voiceURI}>
                    {v.name} ({v.lang})
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          {voiceFallbackMsg && (
            <p className="text-[11px] font-medium text-[#B45309]">{voiceFallbackMsg}</p>
          )}
        </div>

        {/* Optional Kokoro-82M Neural Voice Pack (~92 MB offline download) */}
        <div className="rounded-xl border border-[#1B7A43]/25 bg-[#1B7A43]/5 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-bold text-[#1F2937]">
                Natural Neural Voices (Kokoro-82M · Apache-2.0)
              </p>
              <p className="text-[11px] text-[#5C6573]">{kokoroState.message}</p>
            </div>
            {kokoroState.status === 'ready' ? (
              <button
                type="button"
                onClick={() => unloadKokoroModel()}
                className="rounded-xl border border-[#EFE6D5] bg-white px-3.5 py-2 text-xs font-bold text-[#5C6573] min-h-[38px]"
              >
                Unload Pack
              </button>
            ) : (
              <button
                type="button"
                disabled={kokoroState.status === 'loading'}
                onClick={() => void downloadKokoroVoicePack()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#1B7A43] px-3.5 py-2 text-xs font-bold text-white disabled:opacity-60 min-h-[38px]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {kokoroState.status === 'loading'
                    ? `Downloading ${kokoroState.progress}%`
                    : 'Download Natural Voice Pack (~92 MB)'}
                </span>
              </button>
            )}
          </div>

          {kokoroState.status === 'loading' && (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#EFE6D5]">
              <div
                className="h-full bg-[#1B7A43] transition-all duration-300"
                style={{width: `${kokoroState.progress}%`}}
              />
            </div>
          )}

          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {KOKORO_VOICES.map((kv) => {
              const selected = (prefs.voiceSettings?.kokoroVoiceId ?? kokoroState.selectedVoiceId) === kv.id;
              return (
                <button
                  key={kv.id}
                  type="button"
                  onClick={() => {
                    setKokoroSelectedVoice(kv.id);
                    updateVoicePatch({kokoroVoiceId: kv.id, persona: kv.gender});
                  }}
                  className={`rounded-lg border px-3 py-2 text-start text-[11px] font-semibold transition ${
                    selected
                      ? 'border-[#1B7A43] bg-white text-[#1B7A43]'
                      : 'border-[#EFE6D5] bg-white/60 text-[#4B5563]'
                  }`}
                >
                  {kv.label}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Default Kitchen Equipment */}
      <section className="rounded-3xl bg-white p-5 sm:p-6 border border-[#EFE6D5]">
        <EquipmentSelector
          selected={prefs.equipment ?? DEFAULT_EQUIPMENT}
          onChange={(next) => onUpdatePrefs({equipment: next})}
          title="My Kitchen Equipment"
        />
        <p className="mt-2 text-xs text-[#5C6573]">
          Recipes automatically flag missing tools and rewrite steps (e.g., No Oven → Stovetop/Steamer, No Blender → Hand-Mash).
        </p>
      </section>

      {/* Cooking Preferences */}
      <section className="rounded-3xl bg-white p-5 sm:p-6 border border-[#EFE6D5] space-y-5">
        <div>
          <h3 className="text-sm font-bold text-[#1F2937] mb-2">Default Spice Preference</h3>
          <div className="flex flex-wrap gap-2">
            {SPICE_LEVELS.map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => onUpdatePrefs({spiceLevel: lvl})}
                className={`rounded-xl px-4 py-2.5 text-xs font-semibold min-h-[40px] ${
                  prefs.spiceLevel === lvl
                    ? 'bg-[#F58220] text-white'
                    : 'bg-[#FFF8EE] text-[#5C6573]'
                }`}
              >
                {lvl}
              </button>
            ))}
          </div>
        </div>

        <div>
          <h3 className="text-sm font-bold text-[#1F2937] mb-2">Default Nutrition Goal</h3>
          <div className="flex flex-wrap gap-2">
            {GOALS.map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => onUpdatePrefs({mealGoal: g})}
                className={`rounded-xl px-3.5 py-2.5 text-xs font-semibold min-h-[40px] ${
                  prefs.mealGoal === g
                    ? 'bg-[#1B7A43] text-white'
                    : 'bg-[#FFF8EE] text-[#5C6573]'
                }`}
              >
                {g}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-[#EFE6D5] pt-4">
          <div>
            <p className="text-sm font-bold text-[#1F2937]">Reduce Animations</p>
            <p className="text-xs text-[#5C6573]">Honor calm motion when cooking or saving battery.</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.reduceAnimations}
            onClick={() => onUpdatePrefs({reduceAnimations: !prefs.reduceAnimations})}
            className={`relative h-7 w-12 rounded-full transition ${
              prefs.reduceAnimations ? 'bg-[#1B7A43]' : 'bg-[#DFD3BD]'
            }`}
          >
            <span
              className={`absolute top-1 start-1 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                prefs.reduceAnimations ? 'translate-x-5 rtl:-translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        <div className="border-t border-[#EFE6D5] pt-4">
          <h3 className="text-sm font-bold text-[#1F2937] mb-2">Recipe Engine Mode</h3>
          <div className="rounded-xl p-3 text-start border border-[#1B7A43] bg-[#1B7A43]/10 min-h-[48px]">
            <p className="text-xs font-bold text-[#1F2937]">Online AI Engine</p>
            <p className="text-[11px] text-[#5C6573]">Live server-side AI providers with automatic failover.</p>
          </div>

          <div className="mt-4 border-t border-[#EFE6D5] pt-4 space-y-2">
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#1F2937]">
                <Sparkles className="h-4 w-4 text-[#1B7A43]" aria-hidden="true" />
                <span>AI Effort / Thinking Level</span>
              </h3>
              <p className="mt-0.5 text-xs text-[#5C6573]">
                Configure reasoning depth for recipe generation, Live Chef conversation, customizations, and rescues.
              </p>
            </div>
            <AIEffortSelector
              value={prefs.aiEffort ?? 'fast'}
              onChange={(val) => onUpdatePrefs({aiEffort: val})}
              layoutId="settings-tab-ai-effort"
              reduceAnimations={prefs.reduceAnimations}
            />
          </div>

          <p className="mt-3 text-[11px] leading-relaxed text-[#5C6573]">
            Self-Contained 3-Step Grounded Pipeline: <strong>Built-in SQLite FTS5 / IndexedDB</strong> →{' '}
            <strong>Free Live Web Lookup (TheMealDB + Wikipedia + Wikibooks)</strong> →{' '}
            <strong>No-Card Free-Tier AI Failover</strong> (Fast: <strong>Gemini → Groq → Mistral → SambaNova → Cohere</strong>;{' '}
            Multilingual/Deep: <strong>Gemini → Cohere → Groq → SambaNova → Mistral</strong>).
          </p>

          <ErrorBoundary sectionName="Connections & Health" compact>
            <ProviderHealthPanel />
          </ErrorBoundary>

          {/* Crash-Free Memory Guard + Optional Tiny Offline Slot (Disabled) */}
          <div className="mt-4 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/70 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-1.5 text-xs font-bold text-[#1F2937]">
                  <Cpu className="h-3.5 w-3.5 text-[#1B7A43]" aria-hidden="true" />
                  <span>Cloud Qwen3-0.6B &amp; Crash-Free Memory Guard</span>
                  <span className="rounded-md bg-[#1B7A43]/15 px-2 py-0.5 text-[10px] font-bold text-[#1B7A43]">
                    Zero Browser RAM Weights
                  </span>
                </p>
                <p className="mt-0.5 text-[11px] text-[#5C6573]">
                  Heavy in-browser Qwen3 weights were moved to an optional OpenAI-compatible Cloud Endpoint (<code className="font-mono text-[10px]">VITE_QWEN_CLOUD_URL</code> / <code className="font-mono text-[10px]">/api/ai/qwen-cloud</code>) using <code className="font-mono text-[10px]">qwen3:0.6b</code> + <code className="font-mono text-[10px]">/no_think</code>.
                </p>
              </div>
              <button
                type="button"
                disabled={repairingAi}
                onClick={() => void handleClearOldAiCache()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#DC2626]/30 bg-white px-3 py-2 text-[11px] font-bold text-[#B91C1C] hover:bg-[#FEF2F2] disabled:opacity-60 min-h-[38px]"
              >
                <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{repairingAi ? 'Clearing...' : 'Clear Old AI Cache'}</span>
              </button>
            </div>

            {repairNotice && (
              <p className="rounded-lg border border-[#D1FAE5] bg-[#ECFDF5] px-3 py-2 text-[11px] font-semibold text-[#065F46]">
                {repairNotice}
              </p>
            )}

          </div>

          {/* AI Diagnostics Log (shows exact HTTP status / error message from recent calls) */}
          <div className="mt-4 rounded-xl border border-[#EFE6D5] bg-[#FFFDF9] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="flex items-center gap-1.5 text-xs font-bold text-[#1F2937]">
                  <Activity className="h-3.5 w-3.5 text-[#1B7A43]" aria-hidden="true" />
                  <span>AI Diagnostics</span>
                </p>
                <p className="text-[11px] text-[#5C6573]">
                  Exact HTTP status, timeout, or JSON error from recent cloud &amp; lookup calls.
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={testingDiag}
                  onClick={() => void handleRunDiagnosticCheck()}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#1B7A43] bg-[#1B7A43]/10 px-2.5 py-1.5 text-[11px] font-bold text-[#1B7A43] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${testingDiag ? 'animate-spin' : ''}`} aria-hidden="true" />
                  <span>{testingDiag ? 'Testing...' : 'Test AI'}</span>
                </button>
                {diagnostics.length > 0 && (
                  <button
                    type="button"
                    onClick={() => clearAIDiagnostics()}
                    className="rounded-lg border border-[#EFE6D5] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#5C6573]"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            {diagnostics.length === 0 ? (
              <p className="rounded-lg bg-[#FFF8EE]/70 px-3 py-2 text-[11px] text-[#5C6573]">
                No AI calls logged yet. Generate a recipe, chat with Chef, or tap Test AI above.
              </p>
            ) : (
              <ul className="max-h-48 space-y-1.5 overflow-y-auto text-[11px]">
                {diagnostics.slice(0, 8).map((entry) => (
                  <li
                    key={entry.id}
                    className={`flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 ${
                      entry.ok
                        ? 'border-[#D1FAE5] bg-[#ECFDF5]/60 text-[#065F46]'
                        : 'border-[#FEE2E2] bg-[#FEF2F2]/70 text-[#991B1B]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-1 font-bold">
                        {entry.ok ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        )}
                        <span>
                          {entry.tier} ({entry.model})
                          {typeof entry.status === 'number' && entry.status > 0 ? ` · HTTP ${entry.status}` : ''}
                        </span>
                      </p>
                      <p className="mt-0.5 break-words text-[10px] font-medium">{entry.message}</p>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] opacity-75 tabular-nums">
                      {entry.durationMs}ms · {entry.timestamp}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Tier 3 prototyping note & optional open model ID */}
          <div className="mt-4 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/50 p-3.5">
            <label htmlFor="nvidia-model-id" className="block text-xs font-bold text-[#1F2937]">
              Optional NVIDIA NIM Model ID (Proxy Tier)
            </label>
            <input
              id="nvidia-model-id"
              type="text"
              value={prefs.nvidiaModelId || 'nvidia/nemotron-3.5-lightning-30b-a3b'}
              onChange={(e) => onUpdatePrefs({nvidiaModelId: e.target.value})}
              className="mt-1.5 w-full rounded-lg border border-[#EFE6D5] bg-white px-3 py-2 text-xs text-[#1F2937] focus:border-[#1B7A43] focus:outline-none"
            />
            <p className="mt-1.5 text-[11px] text-[#5C6573]">
              Note: NVIDIA NIM free endpoints are for prototyping/testing only. All API keys stay strictly on your backend proxy or Cloudflare Worker.
            </p>
          </div>
        </div>
      </section>

      {/* Storage & Privacy */}
      <section className="rounded-3xl bg-white p-5 sm:p-6 border border-[#EFE6D5] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-[#1F2937]">Storage &amp; Privacy</h3>
            <p className="text-xs text-[#5C6573]">Manage browser preferences, custom prices, and cached AI responses.</p>
          </div>
        </div>

        <div className="flex items-start gap-2.5 border-t border-[#EFE6D5] pt-4 text-xs text-[#5C6573]">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#1B7A43]" aria-hidden="true" />
          <p>
            Privacy first: Zero forced login wall, zero hidden trackers. All meat &amp; poultry dishes include internal temperature reminders (74°C / 165°F) and allergy-safe swap tags.
          </p>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={repairingAi}
            onClick={() => void handleClearOldAiCache()}
            className="inline-flex items-center gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-2.5 text-xs font-bold text-[#92400E] min-h-[42px] disabled:opacity-60"
          >
            <Wrench className="h-4 w-4" aria-hidden="true" />
            <span>{repairingAi ? 'Clearing AI Cache...' : 'Clear Old AI Cache'}</span>
          </button>

          <button
            type="button"
            onClick={onResetStorage}
            className="inline-flex items-center gap-2 rounded-xl border border-[#FEE2E2] bg-[#FEF2F2] px-4 py-2.5 text-xs font-bold text-[#DC2626] min-h-[42px]"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            <span>Reset Local Cache &amp; Custom Prices</span>
          </button>
        </div>
      </section>

      {/* MCP & AI Agents Panel */}
      <section className="rounded-3xl bg-white p-5 sm:p-6 border border-[#EFE6D5] space-y-4">
        <div className="flex items-center gap-2">
          <Bot className="h-5 w-5 text-[#1B7A43]" aria-hidden="true" />
          <div>
            <h3 className="text-base font-bold text-[#1F2937]">MCP &amp; AI Agents</h3>
            <p className="text-xs text-[#5C6573]">
              Connect external assistants to 6 validated KitchenAI tools (zero secrets exposed in configs).
            </p>
          </div>
        </div>

        <div>
          <label htmlFor="mcp-worker-url" className="block text-xs font-bold text-[#1F2937] mb-1">
            MCP Server Endpoint URL
          </label>
          <input
            id="mcp-worker-url"
            type="url"
            value={prefs.mcpWorkerUrl ?? ''}
            placeholder={defaultMcpUrl}
            onChange={(e) => onUpdatePrefs({mcpWorkerUrl: e.target.value})}
            className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-3.5 py-2.5 text-xs text-[#1F2937] focus:border-[#1B7A43] focus:outline-none min-h-[42px]"
          />
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void handleCopyMcpConfig()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#1B7A43] px-3.5 py-2.5 text-xs font-bold text-white min-h-[40px]"
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Copy MCP Config JSON</span>
          </button>
          <button
            type="button"
            onClick={() =>
              downloadJsonFile('kitchenai-mcp-manifest.json', buildMcpManifest(activeMcpUrl))
            }
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-3.5 py-2.5 text-xs font-bold text-[#1F2937] hover:border-[#1B7A43] min-h-[40px]"
          >
            <Download className="h-3.5 w-3.5 text-[#1B7A43]" aria-hidden="true" />
            <span>Download MCP Manifest</span>
          </button>
          <button
            type="button"
            onClick={() =>
              downloadJsonFile('kitchenai-openapi.json', buildOpenApiSpec(activeMcpUrl))
            }
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-3.5 py-2.5 text-xs font-bold text-[#1F2937] hover:border-[#1B7A43] min-h-[40px]"
          >
            <Download className="h-3.5 w-3.5 text-[#1B7A43]" aria-hidden="true" />
            <span>Download OpenAPI 3.1</span>
          </button>
        </div>

        <div className="border-t border-[#EFE6D5] pt-3 space-y-2">
          <p className="text-xs font-semibold text-[#5C6573]">1-Tap Prompt Handoff</p>
          <div className="flex flex-wrap gap-2">
            {(['Claude', 'Gemini', 'ChatGPT', 'Grok'] as const).map((agent) => (
              <button
                key={agent}
                type="button"
                onClick={() => void handleAgentHandoff(agent)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-3 py-2 text-xs font-bold text-[#1F2937] hover:border-[#1B7A43] min-h-[38px]"
              >
                <Copy className="h-3.5 w-3.5 text-[#F58220]" aria-hidden="true" />
                <span>{agent}</span>
              </button>
            ))}
          </div>
        </div>
        {mcpNotice && <p className="text-xs font-semibold text-[#15803D]">{mcpNotice}</p>}
      </section>

      {/* Open-Source Ecosystem Hooks */}
      <section className="rounded-3xl bg-white p-5 sm:p-6 border border-[#EFE6D5] space-y-4">
        <div className="flex items-center gap-2">
          <Database className="h-5 w-5 text-[#1B7A43]" aria-hidden="true" />
          <h3 className="text-base font-bold text-[#1F2937]">Open-Source Data &amp; Voice Packs</h3>
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 text-xs">
          {getEcosystemRecipePacks().map((pack) => (
            <div key={pack.id} className="rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 p-3">
              <p className="font-bold text-[#1F2937]">{pack.title}</p>
              <p className="mt-0.5 text-[11px] text-[#5C6573]">
                {pack.source === 'open-catalog' ? 'Open Catalog' : 'Hugging Face'} · ~{(pack.estimatedRecipes / 1000).toFixed(0)}K recipes
              </p>
            </div>
          ))}
        </div>
        <div className="border-t border-[#EFE6D5] pt-3">
          <p className="mb-2 text-xs font-semibold text-[#5C6573]">
            Pluggable Voice Packs (Piper / Kokoro TTS)
          </p>
          <div className="flex flex-wrap gap-2">
            {getPlannedOpenSourceVoicePacks().map((vp) => (
              <span key={vp.id} className="rounded-lg bg-[#FFF8EE] px-2.5 py-1.5 text-[11px] font-medium text-[#4B5563] border border-[#EFE6D5]">
                {vp.label} (~{vp.approxSizeMb} MB)
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* Account & Role-Based Access */}
      {onOpenAuthModal && (
        <section className="rounded-3xl bg-white p-5 sm:p-6 border border-[#EFE6D5] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#1B7A43]/10 text-[#1B7A43]">
                <UserCheck className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-bold text-[#1F2937]">Account &amp; Role Access</h3>
                  {authCtx && (
                    <span className="rounded-lg border border-[#EFE6D5] bg-[#FFF8EE] px-2 py-0.5 text-[11px] font-bold text-[#1B7A43]">
                      {ROLE_LABELS[authCtx.role]}
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#5C6573]">
                  {authCtx?.user
                    ? `Signed in as ${authCtx.userProfile?.displayName || authCtx.user.email || 'Member'}. Saved bookmarks sync across devices.`
                    : 'Sign in or create a free Member account to sync saved recipes, protected by Cloudflare Turnstile.'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {authCtx?.user ? (
                <button
                  type="button"
                  onClick={() => onOpenAuthModal('signin')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#1B7A43] bg-[#1B7A43]/10 px-4 py-2.5 text-xs font-bold text-[#1B7A43] hover:bg-[#1B7A43] hover:text-white transition min-h-[42px]"
                >
                  <UserCheck className="h-4 w-4" aria-hidden="true" />
                  <span>Manage Account</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => onOpenAuthModal('signin')}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#1B7A43] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#156336] transition min-h-[42px]"
                  >
                    <LogIn className="h-4 w-4" aria-hidden="true" />
                    <span>Sign In</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenAuthModal('signup')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-4 py-2.5 text-xs font-bold text-[#1F2937] hover:border-[#1B7A43] transition min-h-[42px]"
                  >
                    <UserPlus className="h-4 w-4 text-[#1B7A43]" aria-hidden="true" />
                    <span>Create Account</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Staff & Admin Portal Access (Firebase Auth + Firestore Rules) */}
      {onOpenAdminPortal && (
        <section className="rounded-3xl bg-white p-5 sm:p-6 border border-[#EFE6D5] flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#1B7A43]/10 text-[#1B7A43]">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h3 className="text-base font-bold text-[#1F2937]">Staff &amp; Admin Portal</h3>
              <p className="text-xs text-[#5C6573]">
                Store Editors manage catalog items; Administrators manage orders, inquiries, store settings, and user roles.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenAdminPortal}
            className="inline-flex items-center gap-2 rounded-xl border border-[#1B7A43] bg-[#1B7A43]/10 px-4 py-2.5 text-xs font-bold text-[#1B7A43] hover:bg-[#1B7A43] hover:text-white transition min-h-[44px]"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>Open Staff Portal</span>
          </button>
        </section>
      )}
    </div>
  );
}
