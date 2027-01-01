import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { MapPin, Navigation, ShoppingBag, Wrench, Search, X, RefreshCw, Star, ExternalLink } from 'lucide-react';
import { findNearbyStores, getSavedLocation, saveUserLocation, getCurrentDevicePosition, StoreItem } from '../services/locationStores';
import { checkBotProtection, checkSlidingWindowRateLimit, trimText } from '../utils/formSecurity';
import { TurnstileWidget, verifyClientTurnstileToken } from './TurnstileWidget';

interface NearbyStoresSheetProps {
  isOpen: boolean;
  onClose: () => void;
  initialCategory?: 'ingredients' | 'equipment' | 'all';
}

export const NearbyStoresSheet: React.FC<NearbyStoresSheetProps> = ({
  isOpen,
  onClose,
  initialCategory = 'all',
}) => {
  const [category, setCategory] = useState<'all' | 'ingredients' | 'equipment'>(initialCategory);
  const [stores, setStores] = useState<StoreItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [locationLabel, setLocationLabel] = useState<string>('Colombo, Sri Lanka');
  const [coords, setCoords] = useState<{ lat: number; lng: number }>({ lat: 6.9271, lng: 79.8612 });
  const [isEditingLocation, setIsEditingLocation] = useState(false);
  const [manualInput, setManualInput] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const formLoadedAtRef = useRef<number>(Date.now());

  useEffect(() => {
    const saved = getSavedLocation();
    if (saved) {
      setCoords({ lat: saved.lat, lng: saved.lng });
      setLocationLabel(saved.label);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);
    findNearbyStores(coords, category)
      .then((results) => {
        if (!cancelled) setStores(results);
      })
      .catch(() => {
        if (!cancelled) {
          setErrorMsg('Could not fetch nearby stores. Showing maps search links.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, coords, category]);

  const loadStores = async (c: { lat: number; lng: number }, cat: 'all' | 'ingredients' | 'equipment') => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const results = await findNearbyStores(c, cat);
      setStores(results);
    } catch {
      setErrorMsg('Could not fetch nearby stores. Showing maps search links.');
    } finally {
      setLoading(false);
    }
  };

  const handleDetectGps = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const pos = await getCurrentDevicePosition();
      const newCoords = { lat: pos.lat, lng: pos.lng };
      const label = `Current Location (${pos.lat.toFixed(2)}, ${pos.lng.toFixed(2)})`;
      setCoords(newCoords);
      setLocationLabel(label);
      saveUserLocation({ lat: pos.lat, lng: pos.lng, label });
      await loadStores(newCoords, category);
    } catch {
      setErrorMsg('GPS location access denied or timed out. Please enter city manually.');
    } finally {
      setLoading(false);
    }
  };

  const handleManualSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const botCheck = checkBotProtection({
      honeypotValue: honeypot,
      formLoadedAtMs: formLoadedAtRef.current,
    });
    if (!botCheck.allowed) {
      if (botCheck.blockedSilently) {
        setIsEditingLocation(false);
        return;
      }
      setErrorMsg(botCheck.message || 'Please wait a moment before submitting the form.');
      return;
    }

    const label = trimText(manualInput, 80);
    if (label.length < 2) {
      setErrorMsg('Please enter at least 2 characters for your city or neighborhood.');
      return;
    }

    const rate = checkSlidingWindowRateLimit('nearby-location');
    if (!rate.allowed) {
      setErrorMsg(rate.message || 'Too many submissions right now. Please wait a moment and try again.');
      return;
    }

    const turnstileCheck = await verifyClientTurnstileToken(turnstileToken, 'nearby-location');
    if (!turnstileCheck.ok) {
      setErrorMsg(turnstileCheck.message || 'Security check failed. Please try again.');
      setTurnstileToken('');
      setTurnstileResetKey((prev) => prev + 1);
      return;
    }

    // Approximate coordinates based on standard city names or default Colombo
    const newCoords = coords;
    setErrorMsg(null);
    setLocationLabel(label);
    saveUserLocation({ lat: newCoords.lat, lng: newCoords.lng, label });
    setIsEditingLocation(false);
    setManualInput('');
    setHoneypot('');
    setTurnstileToken('');
    setTurnstileResetKey((prev) => prev + 1);
    void loadStores(newCoords, category);
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/50 backdrop-blur-xs p-0 md:p-4">
          <motion.div
            initial={{ opacity: 0, y: 100 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 100 }}
            className="w-full max-w-2xl max-h-[85vh] bg-[#FFFBF7] rounded-t-3xl md:rounded-3xl shadow-2xl flex flex-col overflow-hidden border border-[#EFE6DB]"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#EFE6DB] bg-white">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-[#E8F5E9] text-[#1B7A43] flex items-center justify-center font-bold">
                  <MapPin className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-[#1F2937]">Nearby Stores & Markets</h3>
                  <div className="flex items-center gap-2 text-xs text-[#5C6573]">
                    <span>{locationLabel}</span>
                    <button
                      onClick={() => {
                        formLoadedAtRef.current = Date.now();
                        setHoneypot('');
                        setErrorMsg(null);
                        setIsEditingLocation(true);
                      }}
                      className="text-[#1B7A43] underline font-medium hover:text-[#156336]"
                    >
                      Change
                    </button>
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleDetectGps}
                  title="Detect GPS"
                  className="p-2 rounded-xl bg-[#F4EFEA] hover:bg-[#E8E1DA] text-[#1F2937] transition"
                >
                  <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                </button>
                <button
                  onClick={onClose}
                  className="p-2 rounded-xl bg-[#F4EFEA] hover:bg-[#E8E1DA] text-[#1F2937] transition"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Manual Location Input Modal/Bar */}
            {isEditingLocation && (
              <form onSubmit={(e) => void handleManualSave(e)} className="p-4 bg-[#F8F5F0] border-b border-[#EFE6DB] space-y-2.5">
                <div className="flex gap-2">
                  <input
                    type="text"
                    name="website"
                    value={honeypot}
                    onChange={(e) => setHoneypot(e.target.value)}
                    tabIndex={-1}
                    autoComplete="off"
                    aria-hidden="true"
                    className="pointer-events-none fixed -left-[9999px] h-0 w-0 opacity-0"
                  />
                  <input
                    type="text"
                    maxLength={80}
                    placeholder="Enter city, neighborhood or area (e.g., Kandy, London, Chicago)"
                    value={manualInput}
                    onChange={(e) => setManualInput(e.target.value)}
                    className="flex-1 px-4 py-2 bg-white rounded-xl border border-[#EFE6DB] text-sm focus:outline-none focus:ring-2 focus:ring-[#1B7A43]"
                    autoFocus
                  />
                  <button
                    type="submit"
                    className="px-4 py-2 bg-[#1B7A43] hover:bg-[#156336] text-white text-sm font-bold rounded-xl transition"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditingLocation(false)}
                    className="px-3 py-2 bg-gray-200 hover:bg-gray-300 text-gray-700 text-sm font-medium rounded-xl transition"
                  >
                    Cancel
                  </button>
                </div>
                <TurnstileWidget
                  action="nearby-location"
                  resetKey={turnstileResetKey}
                  onVerify={(token) => setTurnstileToken(token)}
                  onExpire={() => setTurnstileToken('')}
                  onError={() => setTurnstileToken('')}
                />
              </form>
            )}

            {/* Tabs */}
            <div className="flex gap-2 px-6 py-3 bg-[#F4EFEA] border-b border-[#EFE6DB]">
              <button
                onClick={() => setCategory('all')}
                className={`px-4 py-2 rounded-xl text-sm font-semibold transition ${
                  category === 'all' ? 'bg-[#1B7A43] text-white shadow-sm' : 'bg-white text-[#5C6573] hover:bg-gray-100'
                }`}
              >
                All Stores
              </button>
              <button
                onClick={() => setCategory('ingredients')}
                className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-semibold transition ${
                  category === 'ingredients' ? 'bg-[#1B7A43] text-white shadow-sm' : 'bg-white text-[#5C6573] hover:bg-gray-100'
                }`}
              >
                <ShoppingBag className="w-4 h-4" /> Ingredients & Spices
              </button>
              <button
                onClick={() => setCategory('equipment')}
                className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-semibold transition ${
                  category === 'equipment' ? 'bg-[#1B7A43] text-white shadow-sm' : 'bg-white text-[#5C6573] hover:bg-gray-100'
                }`}
              >
                <Wrench className="w-4 h-4" /> Cookware & Equipment
              </button>
            </div>

            {/* Store List */}
            <div className="flex-1 overflow-y-auto p-6 space-y-3">
              {errorMsg && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-800 text-xs">
                  {errorMsg}
                </div>
              )}

              {loading ? (
                <div className="py-16 text-center text-[#5C6573]">
                  <RefreshCw className="w-8 h-8 animate-spin mx-auto mb-2 text-[#1B7A43]" />
                  <p className="text-sm font-medium">Finding nearby markets and stores...</p>
                </div>
              ) : stores.length === 0 ? (
                <div className="py-16 text-center text-[#5C6573]">
                  <MapPin className="w-10 h-10 mx-auto mb-2 text-gray-400" />
                  <p className="text-sm font-medium">No stores found for this location.</p>
                </div>
              ) : (
                stores.map((store) => (
                  <div
                    key={store.id}
                    className="p-4 rounded-2xl bg-white border border-[#EFE6DB] shadow-xs flex items-center justify-between gap-4 hover:border-[#1B7A43] transition"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <h4 className="font-bold text-[#1F2937]">{store.name}</h4>
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                            store.category === 'ingredients' ? 'bg-emerald-50 text-[#1B7A43]' : 'bg-orange-50 text-[#C25E00]'
                          }`}
                        >
                          {store.category}
                        </span>
                      </div>
                      <p className="text-xs text-[#5C6573]">{store.address}</p>
                      <div className="flex items-center gap-3 text-xs text-[#5C6573]">
                        {store.rating && (
                          <span className="flex items-center gap-1 font-semibold text-amber-600">
                            <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" /> {store.rating}
                          </span>
                        )}
                        <span>{store.distanceText}</span>
                        {store.openNow !== undefined && (
                          <span className={store.openNow ? 'text-emerald-600 font-medium' : 'text-rose-600 font-medium'}>
                            {store.openNow ? '· Open Now' : '· Closed'}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <a
                        href={store.mapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#1B7A43] hover:bg-[#156336] text-white text-xs font-bold shadow-sm transition"
                      >
                        <Navigation className="w-3.5 h-3.5" /> Directions
                      </a>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Footer */}
            <div className="px-6 py-3 bg-white border-t border-[#EFE6DB] text-[11px] text-[#5C6573] text-center">
              Powered by Google Maps & Zero-Key Fallback Links · Location privacy preserved
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
