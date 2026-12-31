import {useEffect, useMemo, useState} from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  DEDICATED_TTS_MODELS,
  PROVIDER_POOLS,
  type ModelHealthResult,
  type ModelHealthStatus,
  type ProviderHealthSnapshot,
} from '../services/aiProviderConfig';
import {
  clearAIAnswerCache,
  clearByokKeys,
  fetchProviderHealth,
  getAiProxyBaseUrl,
  getByokKeys,
  getCachedAIAnswerCount,
  loadSavedHealthSnapshot,
  saveByokKeys,
  testByokProviderKey,
  verifyAllProvidersAndModels,
  type ByokKeys,
  type ByokProviderId,
} from '../services/geminiRouter';

const BYOK_FIELDS: Array<{id: ByokProviderId; label: string; placeholder: string}> = [
  {id: 'gemini', label: 'Google AI Studio (Gemini)', placeholder: 'AIza... (optional personal key)'},
  {id: 'groq', label: 'Groq', placeholder: 'gsk_... (optional personal key)'},
  {id: 'sambanova', label: 'SambaNova Cloud', placeholder: 'Optional personal key'},
  {id: 'cohere', label: 'Cohere', placeholder: 'Optional personal trial key'},
  {id: 'mistral', label: 'Mistral Free Mode', placeholder: 'Optional personal key'},
];

const OPTIONAL_SEARCH_SECRETS: Array<{
  key: 'TAVILY_API_KEY' | 'EXA_API_KEY' | 'SERPER_API_KEY';
  label: string;
  quotaNote: string;
  field: 'tavily' | 'exa' | 'serper';
}> = [
  {key: 'TAVILY_API_KEY', label: 'Tavily', quotaNote: '1,000 credits/mo', field: 'tavily'},
  {key: 'EXA_API_KEY', label: 'Exa', quotaNote: '$10/mo free credits', field: 'exa'},
  {key: 'SERPER_API_KEY', label: 'Serper', quotaNote: '2,500 free queries', field: 'serper'},
];

function getStatusBadge(status: ModelHealthStatus, latencyMs?: number, retryAfter?: number) {
  switch (status) {
    case 'OK':
      return {
        label: latencyMs ? `Working · ${latencyMs}ms` : 'Working',
        className: 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0]',
        icon: CheckCircle2,
      };
    case 'RATE_LIMITED':
      return {
        label: retryAfter ? `Rate Limited (${retryAfter}s)` : 'Rate Limited',
        className: 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]',
        icon: AlertTriangle,
      };
    case 'INVALID_KEY':
      return {
        label: 'Invalid Key',
        className: 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]',
        icon: XCircle,
      };
    case 'MODEL_UNAVAILABLE':
      return {
        label: 'Model Not Found',
        className: 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]',
        icon: XCircle,
      };
    case 'TIMEOUT':
      return {
        label: 'Timeout',
        className: 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]',
        icon: XCircle,
      };
    case 'ERROR':
      return {
        label: 'Error',
        className: 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]',
        icon: XCircle,
      };
    default:
      return {
        label: 'Missing Secret',
        className: 'bg-[#F3F4F6] text-[#4B5563] border-[#E5E7EB]',
        icon: Activity,
      };
  }
}

export function ProviderHealthPanel() {
  const [snapshot, setSnapshot] = useState<ProviderHealthSnapshot>(() => loadSavedHealthSnapshot());
  const [verifyingAll, setVerifyingAll] = useState(false);
  const [verifyNotice, setVerifyNotice] = useState<string | null>(null);
  const [needsAdminToken, setNeedsAdminToken] = useState(false);
  const [adminToken, setAdminToken] = useState('');
  const [copiedSecret, setCopiedSecret] = useState<string | null>(null);
  const [byok, setByok] = useState<ByokKeys>(() => getByokKeys());
  const [showKey, setShowKey] = useState<Record<ByokProviderId, boolean>>({
    gemini: false,
    groq: false,
    sambanova: false,
    cohere: false,
    mistral: false,
  });
  const [testingByok, setTestingByok] = useState<ByokProviderId | null>(null);
  const [byokResults, setByokResults] = useState<Partial<Record<ByokProviderId, ModelHealthResult[]>>>({});
  const [byokNotices, setByokNotices] = useState<Partial<Record<ByokProviderId, string>>>({});
  const [answerCacheCount, setAnswerCacheCount] = useState<number>(() => getCachedAIAnswerCount());

  const proxyBaseUrl = getAiProxyBaseUrl();

  // Only read boolean configuration flags on load — NEVER run live model pings automatically.
  useEffect(() => {
    let active = true;
    void fetchProviderHealth().then((next) => {
      if (active) setSnapshot(next);
    });
    return () => {
      active = false;
    };
  }, []);

  const resultsByProvider = useMemo(() => {
    const map = new Map<string, ModelHealthResult[]>();
    for (const pool of PROVIDER_POOLS) {
      map.set(pool.provider, []);
    }
    for (const r of snapshot.results) {
      const bucket = map.get(r.provider) ?? [];
      bucket.push(r);
      map.set(r.provider, bucket);
    }
    return map;
  }, [snapshot.results]);

  const isProviderConfigured = (provider: ByokProviderId): boolean => {
    if (provider === 'gemini') return snapshot.configured.GEMINI_API_KEY;
    if (provider === 'groq') return snapshot.configured.GROQ_API_KEY;
    if (provider === 'sambanova') return snapshot.configured.SAMBANOVA_API_KEY;
    if (provider === 'cohere') return snapshot.configured.COHERE_API_KEY;
    return snapshot.configured.MISTRAL_API_KEY;
  };

  const handleCopySecretName = async (secretName: string) => {
    try {
      await navigator.clipboard.writeText(secretName);
      setCopiedSecret(secretName);
      window.setTimeout(() => {
        setCopiedSecret((prev) => (prev === secretName ? null : prev));
      }, 2200);
    } catch {
      setVerifyNotice(`Copy this secret name manually: ${secretName}`);
    }
  };

  const handleTestAll = async () => {
    if (verifyingAll) return;
    setVerifyingAll(true);
    setVerifyNotice(null);
    try {
      const next = await verifyAllProvidersAndModels(adminToken || undefined);
      setSnapshot(next);
      setNeedsAdminToken(false);
      if (next.throttled) {
        setVerifyNotice(
          `Showing last check (throttled to protect free quota — retry in ${next.retryAfterSeconds ?? 60}s).`
        );
      } else {
        setVerifyNotice(`Verified ${next.readyCount} / ${next.totalCount} models ready.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to verify providers.';
      if (/unauthorized|token/i.test(msg)) {
        setNeedsAdminToken(true);
        setVerifyNotice('Enter your ADMIN_VERIFY_TOKEN below to run live model pings.');
      } else {
        setVerifyNotice(msg);
      }
    } finally {
      setVerifyingAll(false);
    }
  };

  const handleByokChange = (provider: ByokProviderId, value: string) => {
    const updated = saveByokKeys({[provider]: value});
    setByok(updated);
    setByokNotices((prev) => ({...prev, [provider]: value.trim() ? 'Saved locally in browser' : 'Cleared'}));
  };

  const handleTestByok = async (provider: ByokProviderId) => {
    const apiKey = byok[provider]?.trim();
    if (!apiKey) {
      setByokNotices((prev) => ({...prev, [provider]: 'Enter a key first.'}));
      return;
    }
    setTestingByok(provider);
    setByokNotices((prev) => ({...prev, [provider]: 'Testing models...'}));
    try {
      const res = await testByokProviderKey(provider, apiKey);
      setByokResults((prev) => ({...prev, [provider]: res.results}));
      setByokNotices((prev) => ({
        ...prev,
        [provider]: `${res.readyCount} / ${res.totalCount} models ready`,
      }));
    } catch (err) {
      setByokNotices((prev) => ({
        ...prev,
        [provider]: err instanceof Error ? err.message : 'Key test failed.',
      }));
    } finally {
      setTestingByok(null);
    }
  };

  const handleClearAllByok = () => {
    clearByokKeys();
    setByok({gemini: '', groq: '', sambanova: '', cohere: '', mistral: ''});
    setByokResults({});
    setByokNotices({});
  };

  const handleClearAnswerCache = () => {
    clearAIAnswerCache();
    setAnswerCacheCount(0);
  };

  const hasAnyByok = Boolean(
    byok.gemini || byok.groq || byok.sambanova || byok.cohere || byok.mistral
  );
  const dbStatus = snapshot.db;
  const dbIsSqlite = dbStatus?.engine === 'sqlite' && dbStatus?.status === 'ready';
  const webLookup = snapshot.webLookup ?? {
    themealdb: true,
    wikipedia: true,
    wikibooks: true,
    tavily: Boolean(snapshot.configured.TAVILY_API_KEY),
    exa: Boolean(snapshot.configured.EXA_API_KEY),
    serper: Boolean(snapshot.configured.SERPER_API_KEY),
  };

  return (
    <div className="mt-4 rounded-2xl border border-[#EFE6D5] bg-[#FFFDF9] p-4 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#1F2937]">
            <ShieldCheck className="h-4 w-4 text-[#1B7A43]" aria-hidden="true" />
            <span>Connections &amp; Health</span>
          </h3>
          <p className="mt-0.5 text-[11px] text-[#5C6573]">
            Built-in SQLite DB, free live web lookup, and 5 no-credit-card AI providers (1 key per provider).
            {proxyBaseUrl ? ' Connected via external proxy URL.' : ' Running on built-in server routes.'}
          </p>
        </div>

        <button
          type="button"
          disabled={verifyingAll}
          onClick={() => void handleTestAll()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#1B7A43] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#156336] disabled:opacity-60 min-h-[38px]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${verifyingAll ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>{verifyingAll ? 'Testing Models...' : 'Test All Keys & Models'}</span>
        </button>
      </div>

      {/* Built-in Database & Live Web Lookup cards */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="rounded-xl border border-[#EFE6D5] bg-white p-3 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-bold text-[#1F2937]">
              <Database className="h-4 w-4 text-[#1B7A43]" aria-hidden="true" />
              <span>Built-in SQLite DB</span>
            </span>
            <span
              className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                dbIsSqlite
                  ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
                  : 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]'
              }`}
            >
              {dbIsSqlite
                ? `SQLite Ready — ${dbStatus.recipeCount} recipes`
                : 'IndexedDB Fallback'}
            </span>
          </div>
          <p className="text-[11px] text-[#5C6573]">
            {dbIsSqlite
              ? `Auto-seeded local SQLite with FTS5 full-text search${
                  typeof dbStatus.savedCount === 'number' ? ` · ${dbStatus.savedCount} saved` : ''
                }${typeof dbStatus.courseDoneCount === 'number' ? ` · ${dbStatus.courseDoneCount}/30 course days` : ''}.`
              : 'Static/offline mode active. Recipes, bookmarks, and progress persist in browser IndexedDB.'}
          </p>
        </div>

        <div className="rounded-xl border border-[#EFE6D5] bg-white p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-bold text-[#1F2937]">
              <Globe className="h-4 w-4 text-[#1B7A43]" aria-hidden="true" />
              <span>Live Web Lookup</span>
            </span>
            <span className="rounded-md border border-[#A7F3D0] bg-[#ECFDF5] px-2 py-0.5 text-[10px] font-bold text-[#065F46]">
              TheMealDB + Wikipedia Active
            </span>
          </div>
          <p className="text-[11px] text-[#5C6573]">
            Zero-key grounding via TheMealDB, Wikipedia, and Wikibooks (30-min SQLite cache). Optional no-card search upgrades:
          </p>
          <div className="space-y-1.5">
            {OPTIONAL_SEARCH_SECRETS.map((item) => {
              const active = Boolean(webLookup[item.field] || snapshot.configured[item.key]);
              const isCopied = copiedSecret === item.key;
              return (
                <div
                  key={item.key}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[10px] ${
                    active
                      ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
                      : 'border-[#E5E7EB] bg-[#F9FAFB] text-[#4B5563]'
                  }`}
                >
                  <div className="min-w-0">
                    <span className="font-bold text-[#1F2937]">{item.label}</span>
                    <span className="mx-1 text-[#9CA3AF]">·</span>
                    <span className="font-mono font-semibold">{item.key}</span>
                    <span className="ms-1.5 text-[#6B7280]">({item.quotaNote})</span>
                  </div>
                  {active ? (
                    <span className="font-bold">Active</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleCopySecretName(item.key)}
                      className="inline-flex shrink-0 items-center gap-0.5 rounded bg-white px-1.5 py-0.5 font-sans font-bold text-[#1F2937] border border-[#D1D5DB] hover:border-[#1B7A43]"
                      title={`Copy ${item.key}`}
                    >
                      {isCopied ? <Check className="h-2.5 w-2.5 text-[#1B7A43]" /> : <Copy className="h-2.5 w-2.5" />}
                      <span>{isCopied ? 'Copied' : 'Copy Secret Name'}</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Summary strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/70 px-3 py-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-3 font-semibold text-[#1F2937]">
          <span className="tabular-nums">
            <strong className="text-[#1B7A43]">{snapshot.readyCount} / {snapshot.totalCount}</strong> AI models ready
          </span>
          <span className="text-[#5C6573]">
            Last verified:{' '}
            {snapshot.verifiedAt
              ? new Date(snapshot.verifiedAt).toLocaleString([], {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })
              : 'Manual check only'}
          </span>
        </div>
        <button
          type="button"
          onClick={handleClearAnswerCache}
          className="font-semibold text-[#5C6573] hover:text-[#1F2937] tabular-nums"
        >
          Answer cache: {answerCacheCount}/50 · Clear
        </button>
      </div>

      {verifyNotice && (
        <p className="rounded-lg border border-[#EFE6D5] bg-white px-3 py-2 text-[11px] font-semibold text-[#1F2937]">
          {verifyNotice}
        </p>
      )}

      {needsAdminToken && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2">
          <label htmlFor="admin-verify-token" className="text-[11px] font-bold text-[#92400E]">
            ADMIN_VERIFY_TOKEN:
          </label>
          <input
            id="admin-verify-token"
            type="password"
            autoComplete="off"
            value={adminToken}
            onChange={(e) => setAdminToken(e.target.value)}
            placeholder="Enter session token to run live ping"
            className="flex-1 min-w-[160px] rounded-lg border border-[#FDE68A] bg-white px-2.5 py-1.5 text-xs font-mono text-[#1F2937] focus:border-[#1B7A43] focus:outline-none"
          />
          <button
            type="button"
            disabled={verifyingAll || !adminToken.trim()}
            onClick={() => void handleTestAll()}
            className="rounded-lg bg-[#1B7A43] px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-50"
          >
            Run Verify
          </button>
        </div>
      )}

      {/* Compact status table grouped by no-credit-card AI provider */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {PROVIDER_POOLS.map((pool) => {
          const configured = isProviderConfigured(pool.provider);
          const poolResults = resultsByProvider.get(pool.provider) ?? [];
          const displayModels =
            poolResults.length > 0
              ? Array.from(new Set([...pool.models, ...poolResults.map((r) => r.model)]))
              : pool.models;
          const isCopied = copiedSecret === pool.secretName;

          return (
            <div key={pool.provider} className="rounded-xl border border-[#EFE6D5] bg-white p-3 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-[#1F2937]">{pool.label}</p>
                  <p className="text-[10px] text-[#5C6573]">
                    {pool.endpointLabel} · {pool.quotaNote}
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                    configured
                      ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
                      : 'border-[#E5E7EB] bg-[#F3F4F6] text-[#4B5563]'
                  }`}
                >
                  {configured ? 'Key Set' : 'Missing Secret'}
                </span>
              </div>

              {!configured && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-[#E5E7EB] bg-[#F9FAFB] px-2.5 py-1.5 text-[10px]">
                  <span className="font-mono font-semibold text-[#374151]">{pool.secretName}</span>
                  <button
                    type="button"
                    onClick={() => void handleCopySecretName(pool.secretName)}
                    className="inline-flex items-center gap-1 rounded border border-[#D1D5DB] bg-white px-2 py-0.5 font-bold text-[#1F2937] hover:border-[#1B7A43]"
                  >
                    {isCopied ? <Check className="h-3 w-3 text-[#1B7A43]" aria-hidden="true" /> : <Copy className="h-3 w-3" aria-hidden="true" />}
                    <span>{isCopied ? 'Copied' : 'Copy Secret Name'}</span>
                  </button>
                </div>
              )}

              <ul className="space-y-1">
                {displayModels.map((modelId) => {
                  const found = poolResults.find((r) => r.model === modelId);
                  const status: ModelHealthStatus = found?.status ?? 'NOT_CONFIGURED';
                  const badge = getStatusBadge(status, found?.latencyMs, found?.retryAfterSeconds);
                  const Icon = badge.icon;
                  return (
                    <li
                      key={modelId}
                      className="flex items-center justify-between gap-2 rounded-lg bg-[#FFF8EE]/50 px-2 py-1.5 text-[10px]"
                    >
                      <span className="truncate font-mono font-medium text-[#1F2937]" title={modelId}>
                        {modelId}
                      </span>
                      <span
                        title={found?.message || badge.label}
                        className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 font-semibold ${badge.className}`}
                      >
                        <Icon className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>{found ? badge.label : configured ? 'Unverified' : 'Missing Secret'}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>

      {/* Dedicated Audio/TTS note */}
      <p className="text-[10px] text-[#5C6573]">
        Audio/TTS models stay separate from text failover:{' '}
        <code className="font-mono">{DEDICATED_TTS_MODELS.join(' · ')}</code> · Kokoro-82M offline pack.
      </p>

      {/* Optional BYOK Keys (strictly browser localStorage, never logged) */}
      <div className="border-t border-[#EFE6D5] pt-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="flex items-center gap-1.5 text-xs font-bold text-[#1F2937]">
              <KeyRound className="h-3.5 w-3.5 text-[#F58220]" aria-hidden="true" />
              <span>Optional Bring Your Own Key (Local Only)</span>
            </h4>
            <p className="text-[10px] text-[#5C6573]">
              Stored strictly in your browser&apos;s localStorage. Sent over HTTPS only when you run a request or click Test This Key. Never logged.
            </p>
          </div>
          {hasAnyByok && (
            <button
              type="button"
              onClick={handleClearAllByok}
              className="inline-flex items-center gap-1 rounded-lg border border-[#FEE2E2] bg-[#FEF2F2] px-2.5 py-1 text-[10px] font-bold text-[#B91C1C]"
            >
              <Trash2 className="h-3 w-3" aria-hidden="true" />
              <span>Clear Local Keys</span>
            </button>
          )}
        </div>

        <div className="space-y-2.5">
          {BYOK_FIELDS.map((field) => {
            const fieldResults = byokResults[field.id];
            const isTesting = testingByok === field.id;
            return (
              <div key={field.id} className="rounded-xl border border-[#EFE6D5] bg-white p-2.5 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor={`byok-${field.id}`} className="w-full sm:w-44 text-[11px] font-bold text-[#1F2937]">
                    {field.label}
                  </label>
                  <div className="relative flex-1 min-w-[160px]">
                    <input
                      id={`byok-${field.id}`}
                      type={showKey[field.id] ? 'text' : 'password'}
                      autoComplete="off"
                      spellCheck={false}
                      value={byok[field.id]}
                      placeholder={field.placeholder}
                      onChange={(e) => handleByokChange(field.id, e.target.value)}
                      className="w-full rounded-lg border border-[#EFE6D5] bg-[#FFF8EE]/60 pe-8 ps-2.5 py-1.5 text-xs font-mono text-[#1F2937] focus:border-[#1B7A43] focus:outline-none"
                    />
                    <button
                      type="button"
                      aria-label={showKey[field.id] ? 'Hide key' : 'Show key'}
                      onClick={() => setShowKey((prev) => ({...prev, [field.id]: !prev[field.id]}))}
                      className="absolute end-2 top-1/2 -translate-y-1/2 text-[#5C6573] hover:text-[#1F2937]"
                    >
                      {showKey[field.id] ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={isTesting || !byok[field.id].trim()}
                    onClick={() => void handleTestByok(field.id)}
                    className="shrink-0 rounded-lg border border-[#1B7A43] bg-[#1B7A43]/10 px-2.5 py-1.5 text-[11px] font-bold text-[#1B7A43] disabled:opacity-50"
                  >
                    {isTesting ? 'Testing...' : 'Test This Key'}
                  </button>
                </div>

                {byokNotices[field.id] && (
                  <p className="text-[10px] font-medium text-[#5C6573]">{byokNotices[field.id]}</p>
                )}

                {fieldResults && fieldResults.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {fieldResults.map((r) => {
                      const badge = getStatusBadge(r.status, r.latencyMs, r.retryAfterSeconds);
                      return (
                        <span
                          key={r.model}
                          title={r.message || badge.label}
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${badge.className}`}
                        >
                          {r.model}: {badge.label}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
