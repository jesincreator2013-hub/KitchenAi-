import type {CountryPricing} from '../types/kitchen';

export const COUNTRIES: CountryPricing[] = [
  {
    countryCode: 'LK',
    countryName: 'Sri Lanka',
    flag: '🇱🇰',
    currencyCode: 'LKR',
    currencySymbol: 'Rs.',
    exchangeMultiplier: 300,
    staplePriceOverrides: {
      egg: 48,
      'coconut-milk': 190,
      coconut: 140,
      'dhal-red': 160,
      onion: 110,
      garlic: 130,
      tomato: 140,
      chicken: 680,
      pasta: 360,
      parmesan: 1450,
      'heavy-cream': 680,
      'olive-oil': 620,
      'fresh-basil': 240,
      'curry-leaves': 40,
      rice: 120,
      roti: 180,
      bread: 220,
      butter: 390,
      lime: 55,
      potato: 110,
      carrot: 120,
      mushroom: 320,
    },
    budgetPresets: [500, 1000, 2000, 3500],
  },
  {
    countryCode: 'IN',
    countryName: 'India',
    flag: '🇮🇳',
    currencyCode: 'INR',
    currencySymbol: '₹',
    exchangeMultiplier: 84,
    staplePriceOverrides: {
      egg: 8,
      'coconut-milk': 55,
      coconut: 38,
      'dhal-red': 42,
      onion: 24,
      garlic: 30,
      tomato: 28,
      chicken: 140,
      pasta: 75,
      parmesan: 320,
      'heavy-cream': 110,
      'olive-oil': 140,
      'fresh-basil': 45,
      'curry-leaves': 10,
      rice: 36,
      roti: 45,
      bread: 50,
      butter: 65,
      lime: 12,
      potato: 22,
      carrot: 26,
      mushroom: 75,
    },
    budgetPresets: [150, 300, 600, 1000],
  },
  {
    countryCode: 'US',
    countryName: 'United States',
    flag: '🇺🇸',
    currencyCode: 'USD',
    currencySymbol: '$',
    exchangeMultiplier: 1,
    staplePriceOverrides: {},
    budgetPresets: [5, 10, 20, 35],
  },
  {
    countryCode: 'GB',
    countryName: 'United Kingdom',
    flag: '🇬🇧',
    currencyCode: 'GBP',
    currencySymbol: '£',
    exchangeMultiplier: 0.79,
    staplePriceOverrides: {
      parmesan: 2.1,
      'olive-oil': 1.2,
      pasta: 0.9,
      chicken: 2.9,
    },
    budgetPresets: [4, 8, 15, 25],
  },
  {
    countryCode: 'CA',
    countryName: 'Canada',
    flag: '🇨🇦',
    currencyCode: 'CAD',
    currencySymbol: 'C$',
    exchangeMultiplier: 1.38,
    staplePriceOverrides: {},
    budgetPresets: [7, 14, 25, 45],
  },
  {
    countryCode: 'AU',
    countryName: 'Australia',
    flag: '🇦🇺',
    currencyCode: 'AUD',
    currencySymbol: 'A$',
    exchangeMultiplier: 1.52,
    staplePriceOverrides: {},
    budgetPresets: [8, 15, 30, 50],
  },
  {
    countryCode: 'SG',
    countryName: 'Singapore',
    flag: '🇸🇬',
    currencyCode: 'SGD',
    currencySymbol: 'S$',
    exchangeMultiplier: 1.34,
    staplePriceOverrides: {
      'curry-leaves': 0.5,
      'coconut-milk': 1.4,
    },
    budgetPresets: [6, 12, 24, 40],
  },
  {
    countryCode: 'MY',
    countryName: 'Malaysia',
    flag: '🇲🇾',
    currencyCode: 'MYR',
    currencySymbol: 'RM',
    exchangeMultiplier: 4.45,
    staplePriceOverrides: {
      egg: 0.65,
      'coconut-milk': 3.2,
      chicken: 7.5,
      'curry-leaves': 0.8,
    },
    budgetPresets: [10, 20, 40, 70],
  },
  {
    countryCode: 'AE',
    countryName: 'United Arab Emirates',
    flag: '🇦🇪',
    currencyCode: 'AED',
    currencySymbol: 'AED ',
    exchangeMultiplier: 3.67,
    staplePriceOverrides: {},
    budgetPresets: [20, 40, 80, 140],
  },
  {
    countryCode: 'EU',
    countryName: 'Eurozone',
    flag: '🇪🇺',
    currencyCode: 'EUR',
    currencySymbol: '€',
    exchangeMultiplier: 0.92,
    staplePriceOverrides: {
      parmesan: 1.9,
      'olive-oil': 1.0,
      pasta: 0.85,
    },
    budgetPresets: [5, 10, 20, 35],
  },
];

export function getCountryByCode(code: string): CountryPricing {
  return COUNTRIES.find((c) => c.countryCode === code) ?? COUNTRIES[0];
}

export function detectDefaultCountry(): string {
  if (typeof navigator === 'undefined') return 'LK';
  const lang = (navigator.language || '').toLowerCase();
  if (lang.includes('lk') || lang.startsWith('si') || lang.startsWith('ta')) return 'LK';
  if (lang.includes('in') || lang.startsWith('hi')) return 'IN';
  if (lang.includes('gb')) return 'GB';
  if (lang.includes('ca')) return 'CA';
  if (lang.includes('au')) return 'AU';
  if (lang.includes('sg')) return 'SG';
  if (lang.includes('my')) return 'MY';
  if (lang.includes('ae') || lang.startsWith('ar')) return 'AE';
  if (
    lang.includes('de') ||
    lang.includes('fr') ||
    lang.includes('it') ||
    lang.includes('es') ||
    lang.includes('nl')
  ) {
    return 'EU';
  }
  return 'LK';
}
