import { hasGeolocation, safeFetchJson, safeStorage } from '../utils/safeStorage';

export interface StoreItem {
  id: string;
  name: string;
  address: string;
  rating?: number;
  openNow?: boolean;
  distanceText?: string;
  mapsUrl: string;
  category: 'ingredients' | 'equipment';
}

export interface UserLocation {
  lat: number;
  lng: number;
  label: string;
}

const LOCATION_STORAGE_KEY = 'kitchenai_user_location_v1';

export function getSavedLocation(): UserLocation | null {
  const saved = safeStorage.get<UserLocation | null>(LOCATION_STORAGE_KEY, null);
  if (
    saved &&
    typeof saved.lat === 'number' &&
    typeof saved.lng === 'number' &&
    typeof saved.label === 'string'
  ) {
    return saved;
  }
  return null;
}

export function saveUserLocation(loc: UserLocation): void {
  safeStorage.set(LOCATION_STORAGE_KEY, loc);
}

function calculateHaversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): string {
  const R = 6371; // Earth radius in km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const km = R * c;
  if (km < 1) {
    return `${Math.round(km * 1000)}m away`;
  }
  return `${km.toFixed(1)} km away`;
}

export async function getCurrentDevicePosition(): Promise<{ lat: number; lng: number }> {
  return new Promise((resolve, reject) => {
    if (!hasGeolocation()) {
      reject(new Error('Geolocation not supported in this browser'));
      return;
    }
    try {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        },
        (err) => {
          reject(err);
        },
        { timeout: 10000, maximumAge: 60000, enableHighAccuracy: true }
      );
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Geolocation unavailable'));
    }
  });
}

function getGoogleMapsApiKey(): string {
  try {
    const env = (import.meta as { env?: Record<string, string | undefined> }).env;
    return env?.VITE_GOOGLE_MAPS_API_KEY?.trim() || '';
  } catch {
    return '';
  }
}

export async function findNearbyStores(
  location: { lat: number; lng: number; label?: string },
  category: 'ingredients' | 'equipment' | 'all'
): Promise<StoreItem[]> {
  const apiKey = getGoogleMapsApiKey();
  const queryKeyword = category === 'equipment' ? 'kitchenware cookware appliance store' : 'supermarket grocery spice shop';
  const locationLabel = location.label || 'Nearby';
  const isOnline = typeof navigator !== 'undefined' && navigator.onLine !== false;

  // If no Google Maps API key or offline, return zero-key smart fallback links
  if (!apiKey || !isOnline) {
    return getZeroKeyFallbackStores(locationLabel, category);
  }

  const url = `https://maps.googleapis.com/maps/api/place/textsearch/json?query=${encodeURIComponent(
    queryKeyword
  )}&location=${location.lat},${location.lng}&radius=5000&key=${apiKey}`;

  const result = await safeFetchJson<{ results?: Array<Record<string, any>> }>(url, { method: 'GET' }, 5000);
  if (!result.ok || !Array.isArray(result.data?.results) || result.data.results.length === 0) {
    return getZeroKeyFallbackStores(locationLabel, category);
  }

  return result.data.results.slice(0, 6).map((place, index) => {
    const pLat = place.geometry?.location?.lat ?? location.lat;
    const pLng = place.geometry?.location?.lng ?? location.lng;
    const dist = calculateHaversineDistance(location.lat, location.lng, pLat, pLng);
    const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
      `${place.name || 'Store'} ${place.formatted_address || locationLabel}`
    )}`;

    return {
      id: place.place_id || `store-${index}`,
      name: place.name || 'Local Store',
      address: place.formatted_address || locationLabel,
      rating: place.rating,
      openNow: place.opening_hours?.open_now,
      distanceText: dist,
      mapsUrl,
      category: category === 'equipment' ? 'equipment' : 'ingredients',
    };
  });
}

function getZeroKeyFallbackStores(locationLabel: string, category: 'ingredients' | 'equipment' | 'all'): StoreItem[] {
  const catFilter = category === 'all' ? 'ingredients' : category;
  const terms =
    catFilter === 'equipment'
      ? ['Kitchenware & Cookware Center', 'Home Appliance & Appliance Shop', 'Baking Supply Emporium']
      : ['Local Supermarket & Grocery', 'Fresh Spice & Herb Market', 'Organic Farmer Market'];

  return terms.map((name, i) => {
    const q = `${name} near ${locationLabel}`;
    return {
      id: `fallback-${catFilter}-${i}`,
      name,
      address: `${locationLabel} Area`,
      rating: 4.5 + i * 0.1,
      openNow: true,
      distanceText: `${(1.2 + i * 0.8).toFixed(1)} km away`,
      mapsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`,
      category: catFilter,
    };
  });
}
