// assistant/weather.js — Open-Meteo weather for the owner's home location (identity.location), cached. No location
// set: no weather (every reader gets null).

import { homeLocation, timezone } from '../core/identity.js';

const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

let _cache = null;
let _cacheTs = 0;
let _cacheKey = null;

const WMO_CODES = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Foggy',
  48: 'Rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  56: 'Freezing drizzle',
  61: 'Slight rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  71: 'Slight snow',
  73: 'Moderate snow',
  75: 'Heavy snow',
  77: 'Snow grains',
  80: 'Slight showers',
  81: 'Moderate showers',
  82: 'Violent showers',
  85: 'Slight snow showers',
  86: 'Heavy snow showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm w/ hail',
  99: 'Thunderstorm w/ heavy hail',
};

const WMO_EMOJI = {
  0: '☀️',
  1: '🌤️',
  2: '⛅',
  3: '☁️',
  45: '🌫️',
  48: '🌫️',
  51: '🌦️',
  53: '🌦️',
  55: '🌦️',
  56: '🌦️',
  61: '🌧️',
  63: '🌧️',
  65: '🌧️',
  71: '🌨️',
  73: '🌨️',
  75: '🌨️',
  77: '🌨️',
  80: '🌦️',
  81: '🌦️',
  82: '🌦️',
  85: '🌨️',
  86: '🌨️',
  95: '⛈️',
  96: '⛈️',
  99: '⛈️',
};

function wmoDescription(code) {
  return WMO_CODES[code] ?? 'Unknown';
}

function wmoEmoji(code) {
  return WMO_EMOJI[code] ?? '🌡️';
}

// The forecast for `loc`; the cache holds one location's (a changed location reads again).
async function fetchWeather(loc) {
  const now = Date.now();
  const key = `${loc.lat},${loc.lon}`;
  if (_cache && _cacheKey === key && now - _cacheTs < CACHE_TTL_MS) {
    return _cache;
  }

  const params = new URLSearchParams({
    latitude: String(loc.lat),
    longitude: String(loc.lon),
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m',
    daily: 'temperature_2m_max,temperature_2m_min,weather_code',
    timezone: timezone(),
    forecast_days: '1',
  });

  const response = await fetch(
    `https://api.open-meteo.com/v1/forecast?${params}`,
    { signal: AbortSignal.timeout(5000) }
  );

  if (!response.ok) {
    throw new Error(`Open-Meteo responded with ${response.status}`);
  }

  const data = await response.json();
  _cache = data;
  _cacheTs = now;
  _cacheKey = key;
  return data;
}

export async function getWeatherContext() {
  const loc = homeLocation();
  if (!loc) return null;
  try {
    const data = await fetchWeather(loc);
    const c = data.current;
    const temp = Math.round(c.temperature_2m);
    const feels = Math.round(c.apparent_temperature);
    const code = c.weather_code;
    const wind = Math.round(c.wind_speed_10m);
    const emoji = wmoEmoji(code);
    const desc = wmoDescription(code).toLowerCase();
    return `${emoji} ${temp}°C (feels like ${feels}°C), ${desc}, wind ${wind} km/h`;
  } catch (err) {
    console.warn('[weather] getWeatherContext failed:', err.message);
    return null;
  }
}

export async function getWeatherForBriefing() {
  const loc = homeLocation();
  if (!loc) return null;
  try {
    const data = await fetchWeather(loc);
    const c = data.current;
    const d = data.daily;
    const temp = Math.round(c.temperature_2m);
    const code = c.weather_code;
    const emoji = wmoEmoji(code);
    const desc = wmoDescription(code);
    const high = d.temperature_2m_max?.[0] ?? null;
    const low = d.temperature_2m_min?.[0] ?? null;
    const dailyCode = d.weather_code?.[0] ?? code;
    const forecastDesc = wmoDescription(dailyCode);
    const humidity = c.relative_humidity_2m;
    return {
      current: `${emoji} ${temp}°C, ${desc}`,
      high,
      low,
      forecastDesc,
      humidity,
    };
  } catch (err) {
    console.warn('[weather] getWeatherForBriefing failed:', err.message);
    return null;
  }
}

export function clearWeatherCache() {
  _cache = null;
  _cacheTs = 0;
}
