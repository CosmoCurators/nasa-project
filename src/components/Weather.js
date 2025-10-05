import React, { useState, useEffect, useRef } from 'react';
import './Weather.css';
import WeatherChart from './WeatherChart';
import Sparkline from './Sparkline';
import { MapContainer, TileLayer, Marker, Popup, useMap, CircleMarker, Tooltip } from 'react-leaflet';

import 'leaflet/dist/leaflet.css';
import L from 'leaflet';

// Fix Leaflet's default icon path when using CRA
try {
  delete L.Icon.Default.prototype._getIconUrl;
  L.Icon.Default.mergeOptions({
    iconRetinaUrl: require('leaflet/dist/images/marker-icon-2x.png'),
    iconUrl: require('leaflet/dist/images/marker-icon.png'),
    shadowUrl: require('leaflet/dist/images/marker-shadow.png'),
  });
} catch (e) {
  // ignore in non-webpack environments
}

// Helper to build query string from parameters
function buildQuery(params) {
  return Object.entries(params)
    .filter(([, v]) => v !== '' && v !== null && v !== undefined)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

// small sleep helper
async function sleep(ms) {
  return new Promise((res) => setTimeout(res, ms));
}

// fetch with retries helper
async function fetchWithRetries(url, attempts = 3) {
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      await sleep(200 * (i + 1));
    }
  }
  throw lastErr || new Error('Failed to fetch');
}

function weatherCodeToText(code) {
  // basic mapping for common WMO codes used by Open-Meteo
  const map = {
    0: 'Clear sky',
    1: 'Mainly clear',
    2: 'Partly cloudy',
    3: 'Overcast',
    45: 'Fog',
    48: 'Depositing rime fog',
    51: 'Drizzle: Light',
    53: 'Drizzle: Moderate',
    55: 'Drizzle: Dense',
    61: 'Rain: Slight',
    63: 'Rain: Moderate',
    65: 'Rain: Heavy',
    80: 'Rain showers',
    95: 'Thunderstorm',
  };
  return map[code] || `Code ${code}`;
}

export default function Weather() {
  // sensible defaults
  const [latitude, setLatitude] = useState('52.52');
  const [longitude, setLongitude] = useState('13.41');
  const [hourly] = useState('temperature_2m,relativehumidity_2m,windspeed_10m');
  const [daily] = useState('weathercode,temperature_2m_max,temperature_2m_min,precipitation_sum');
  const [timezone, setTimezone] = useState('auto');
  const [forecast_days] = useState('1');
  const [currentWeather] = useState(true);
  const [response, setResponse] = useState(null);
  const [aqResponse, setAqResponse] = useState(null);
  const [loading, setLoading] = useState(false);
  const [aqLoading, setAqLoading] = useState(false);
  const [error, setError] = useState(null);
  const [aqError, setAqError] = useState(null);
  const [showAqOnMap, setShowAqOnMap] = useState(false);
  const [aqTimeIndex, setAqTimeIndex] = useState(null);
  const [aqPlaying, setAqPlaying] = useState(false);
  const [aqGridSize, setAqGridSize] = useState(3);
  const [aqGridSpacing, setAqGridSpacing] = useState(0.06);
  const [aqGridOn, setAqGridOn] = useState(false);
  const [nominatimBox, setNominatimBox] = useState(null);
  const [hoursToShow, setHoursToShow] = useState(48);
  // Nominatim search state
  const [searchQuery, setSearchQuery] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [locationSelected, setLocationSelected] = useState(false);
  const searchTimer = useRef(null);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const floatRef = useRef(null);
  const [panelPos, setPanelPos] = useState({ left: 12, top: 12 });

  // favorites removed (we'll keep search-only flow per user request)
  async function fetchWeather(e, overrides = {}) {
    e && e.preventDefault();
    setLoading(true);
    setError(null);
    setResponse(null);

    try {
      const params = {
        latitude: overrides.latitude || latitude,
        longitude: overrides.longitude || longitude,
        hourly: overrides.hourly || hourly,
        daily: overrides.daily || daily,
        timezone: overrides.timezone || timezone,
        forecast_days: overrides.forecast_days || forecast_days,
        current_weather: currentWeather ? 'true' : undefined,
      };

      // caching key
      const cacheKey = `om_${latitude}_${longitude}_${hourly}_${daily}_${timezone}_${forecast_days}_${currentWeather}`;
      const cached = localStorage.getItem(cacheKey);
      if (cached) {
        try {
          const obj = JSON.parse(cached);
          // use cached if fresh (<5 minutes)
          if (Date.now() - obj.t < 5 * 60 * 1000) {
            setResponse(obj.payload);
            setLoading(false);
            return;
          }
        } catch (e) {
          // ignore parse errors
        }
      }

      const qs = buildQuery(params);
      const url = `https://api.open-meteo.com/v1/forecast?${qs}`;

      // use helper with retries
      const data = await fetchWithRetries(url, 3);
      const payload = { url, data };
      setResponse(payload);
      try { localStorage.setItem(cacheKey, JSON.stringify({ t: Date.now(), payload })); } catch (e) {}
      // automatically fetch air quality for the same coords after weather loads
      try {
        fetchAirQuality({ latitude: params.latitude, longitude: params.longitude }).catch(() => {});
      } catch (e) {}
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  // Fetch air quality from Open-Meteo Air Quality API
  async function fetchAirQuality(overrides = {}) {
    setAqLoading(true);
    setAqError(null);
    setAqResponse(null);
    try {
  // build params; support grid mode (multiple lat/lon comma lists) or bounding_box
  const centerLat = parseFloat(overrides.latitude || latitude);
  const centerLon = parseFloat(overrides.longitude || longitude);
  const bbox = overrides.bounding_box || overrides.boundingBox || null;
      const gridOn = overrides.grid || aqGridOn;
      let latParam = String(centerLat);
      let lonParam = String(centerLon);
      let locations = [{ lat: centerLat, lon: centerLon }];
      if (gridOn) {
        // create a square grid of size aqGridSize centered on point with spacing aqGridSpacing degrees
        const n = Number(overrides.gridSize || aqGridSize);
        const spacing = Number(overrides.gridSpacing || aqGridSpacing);
        const half = Math.floor(n/2);
        const latList = [];
        const lonList = [];
        for (let i=-half;i<=half;i++) for (let j=-half;j<=half;j++) {
          latList.push(centerLat + i*spacing);
          lonList.push(centerLon + j*spacing);
          locations.push({ lat: centerLat + i*spacing, lon: centerLon + j*spacing });
        }
        latParam = latList.join(',');
        lonParam = lonList.join(',');
      }

      const params = {};
      if (bbox) {
        // API expects bounding_box=min_lat,min_lon,max_lat,max_lon
        params.bounding_box = bbox;
      } else {
        params.latitude = latParam;
        params.longitude = lonParam;
        params.domains = overrides.domains || 'auto';
      }
      // common useful AQ variables
      params.hourly = overrides.hourly || 'pm2_5,pm10,us_aqi';
      params.timezone = overrides.timezone || timezone;
      params.forecast_days = overrides.forecast_days || 5;

      // When requesting bounding_box, the API doesn't support timezone=auto — fallback to GMT
      if (params.bounding_box && params.timezone === 'auto') {
        params.timezone = 'GMT';
      }
  // caching key for AQ (include grid flag)
  const cacheKey = `aq_${params.bounding_box || params.latitude}_${params.longitude || ''}_${params.hourly}_${params.domains || ''}_${params.forecast_days}_${params.timezone}_grid${gridOn}`;
      const cached = localStorage.getItem(cacheKey);
      if (cached) {
        try {
          const obj = JSON.parse(cached);
          if (Date.now() - obj.t < 5 * 60 * 1000) {
            setAqResponse(obj.payload);
            setAqLoading(false);
            return;
          }
        } catch (e) {}
      }

      // Attempt fetch, but read response body for helpful error messages.
      console.log(params);
      const qs = buildQuery(params);
      let url = `https://air-quality-api.open-meteo.com/v1/air-quality?${qs}`;

      let res = await fetch(url);
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        // If 400 and we used the full set, retry with a minimal variable list
        if (res.status === 400 && (!overrides.hourly || overrides.hourly.indexOf('pm2_5') !== -1)) {
          const fallbackParams = { ...params, hourly: 'pm2_5,pm10' };
          const fqs = buildQuery(fallbackParams);
          const furl = `https://air-quality-api.open-meteo.com/v1/air-quality?${fqs}`;
          console.warn('AQ fetch 400, retrying with minimal variables...', txt || res.statusText);
          res = await fetch(furl);
          if (!res.ok) {
            const ftxt = await res.text().catch(() => '');
            throw new Error(`AQ API error ${res.status}: ${ftxt || res.statusText}`);
          }
          const fdata = await res.json();
          setAqResponse({ url: furl, data: fdata });
          setAqLoading(false);
          return;
        }
        throw new Error(`AQ API error ${res.status}: ${txt || res.statusText}`);
      }
  const data = await res.json();
  const payload = { url, data, locations };
  setAqResponse(payload);
  try { localStorage.setItem(cacheKey, JSON.stringify({ t: Date.now(), payload })); } catch (e) {}
    } catch (err) {
      console.error('fetchAirQuality error', err);
      setAqError(err.message || String(err));
    } finally {
      setAqLoading(false);
    }
  }

  function aqCategory(pm25) {
    if (pm25 === null || pm25 === undefined) return 'N/A';
    if (pm25 <= 12) return 'Good';
    if (pm25 <= 35) return 'Moderate';
    if (pm25 <= 55) return 'Unhealthy (sensitive)';
    return 'Unhealthy';
  }



  function getHourlySubset(hourlyObj, hours) {
    // Return a sliced hourly object starting from the current time index
    if (!hourlyObj || !hourlyObj.time) return hourlyObj;
    const len = hourlyObj.time.length;
    if (!hours || hours <= 0 || hours === null) return hourlyObj;
    // allow 'all' to be passed in as a string by callers
    if (hours === 'all' || hours === 'All') return hourlyObj;

    const sliceCount = Math.min(Number(hours), len);

    // convert times to ms and find the first index >= now
    const timesMs = hourlyObj.time.map((t) => new Date(t).getTime());
    const nowMs = Date.now();
    let startIdx = timesMs.findIndex((t) => t >= nowMs);
    // fallback: if not found (all times in past), pick the last window
    if (startIdx === -1) startIdx = Math.max(0, len - sliceCount);

    const endIdx = Math.min(len, startIdx + sliceCount);
    const out = {};
    Object.keys(hourlyObj).forEach((k) => {
      out[k] = Array.isArray(hourlyObj[k]) ? hourlyObj[k].slice(startIdx, endIdx) : hourlyObj[k];
    });
    return out;
  }

  // Debounced Nominatim search for suggestions
  useEffect(() => {
    // clear previous timer
    if (searchTimer.current) {
      clearTimeout(searchTimer.current);
      searchTimer.current = null;
    }

    if (!searchQuery || searchQuery.length < 2) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }

    setSuggestionsLoading(true);
    searchTimer.current = setTimeout(async () => {
      try {
        const q = encodeURIComponent(searchQuery);
        const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=6&q=${q}`;
        const res = await fetch(url);
        if (!res.ok) throw new Error('Search error');
        const data = await res.json();
        setSuggestions(data || []);
        setShowSuggestions(true);
      } catch (err) {
        setSuggestions([]);
      } finally {
        setSuggestionsLoading(false);
      }
    }, 300);

    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
  }, [searchQuery]);

  // reset highlighted index when suggestions change
  useEffect(() => {
    setHighlightedIndex(-1);
  }, [suggestions]);

  // keyboard navigation for suggestions
  function onSearchKeyDown(e) {
    if (!showSuggestions) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((i) => Math.min((suggestions?.length || 0) - 1, Math.max(0, i + 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const idx = highlightedIndex >= 0 ? highlightedIndex : 0;
      if (suggestions && suggestions[idx]) chooseSuggestion(suggestions[idx]);
    } else if (e.key === 'Escape') {
      setShowSuggestions(false);
      setHighlightedIndex(-1);
    }
  }

  // drag-to-move for the float-search panel
  function startDrag(e) {
    // don't start drag when interacting with form controls
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'BUTTON' || e.target.closest('.suggestions')) return;
    const startX = e.touches ? e.touches[0].clientX : e.clientX;
    const startY = e.touches ? e.touches[0].clientY : e.clientY;
    const orig = { left: panelPos.left, top: panelPos.top };

    function onMove(ev) {
      const clientX = ev.touches ? ev.touches[0].clientX : ev.clientX;
      const clientY = ev.touches ? ev.touches[0].clientY : ev.clientY;
      const dx = clientX - startX;
      const dy = clientY - startY;
      setPanelPos({ left: Math.max(6, orig.left + dx), top: Math.max(6, orig.top + dy) });
    }

    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onUp);
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onUp);
  }

  function chooseSuggestion(s) {
    if (!s) return;
    setLatitude(s.lat);
    setLongitude(s.lon);
    setSearchQuery(s.display_name);
    setShowSuggestions(false);
    // optionally set timezone to auto so API returns local times
    setTimezone('auto');
    // capture nominatim bounding box if present: [south, north, west, east] or [south, north, west, east]? Nominatim returns [south, north, west, east]
    if (s.boundingbox && s.boundingbox.length === 4) {
      // convert strings to numbers and normalise ordering using min/max
      const a = parseFloat(s.boundingbox[0]);
      const b = parseFloat(s.boundingbox[1]);
      const c = parseFloat(s.boundingbox[2]);
      const d = parseFloat(s.boundingbox[3]);
      // assume nominatim returns two lat-like values and two lon-like values
      const south = Math.min(a, b);
      const north = Math.max(a, b);
      const west = Math.min(c, d);
      const east = Math.max(c, d);
      setNominatimBox([[south, west], [north, east]]);
    } else {
      setNominatimBox(null);
    }
    // mark that a location was explicitly selected and fetch
    setLocationSelected(true);
    fetchWeather(null, { latitude: s.lat, longitude: s.lon }).catch(() => {});
    // also fetch AQ for the bounding box if available
    if (s.boundingbox && s.boundingbox.length === 4) {
      // open-meteo air-quality supports bounding_box parameter with min_lat,min_lon,max_lat,max_lon
      const south = parseFloat(s.boundingbox[0]);
      const north = parseFloat(s.boundingbox[1]);
      const west = parseFloat(s.boundingbox[2]);
      const east = parseFloat(s.boundingbox[3]);
      fetchAirQuality({ bounding_box: `${south},${west},${north},${east}` }).catch(() => {});
    } else {
      fetchAirQuality({ latitude: s.lat, longitude: s.lon }).catch(() => {});
    }
  }

  // loadFavorite removed along with favorites feature

  // Map controller to smoothly fly to new coords without remounting map
  function MapController({ lat, lon, zoom = 8 }) {
    const map = useMap();
    useEffect(() => {
      if (!map) return;
      try {
        if (Array.isArray(lat)) {
          // lat was passed as bounds
          map.fitBounds(lat, { padding: [20, 20] });
          return;
        }
        if (lat && lon) {
          map.flyTo([parseFloat(lat), parseFloat(lon)], zoom, { duration: 1.2 });
        }
      } catch (e) {}
    }, [lat, lon, map, zoom]);
    return null;
  }

  const panelVisible = Boolean(response);
  const [searchCollapsed, setSearchCollapsed] = useState(false);

  // handle submit: if suggestions visible use first suggestion, else fetch with current lat/lon
  async function handleSubmit(e) {
    e && e.preventDefault();
    if (showSuggestions && suggestions && suggestions.length) {
      const s = suggestions[0];
      chooseSuggestion(s);
      await fetchWeather(null, { latitude: s.lat, longitude: s.lon });
      return;
    }
    await fetchWeather();
  }

  return (
    <div className="weather">
      {/* Full-screen map */}
      <div className="map-full">
        <MapContainer
          center={[parseFloat(latitude) || 0, parseFloat(longitude) || 0]}
          zoom={8}
          style={{ height: '100vh', width: '100%' }}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          {/* Map legend (absolute positioned in map) */}
          <div className="map-legend" aria-hidden>
            <div className="legend-title">PM2.5</div>
            <div className="legend-row"><span className="legend-swatch" style={{background:'#2e7d32'}}></span><span>0-12 Good</span></div>
            <div className="legend-row"><span className="legend-swatch" style={{background:'#f9a825'}}></span><span>13-35 Moderate</span></div>
            <div className="legend-row"><span className="legend-swatch" style={{background:'#ef6c00'}}></span><span>36-55 Unhealthy (sensitive)</span></div>
            <div className="legend-row"><span className="legend-swatch" style={{background:'#b71c1c'}}></span><span>56+ Unhealthy</span></div>
          </div>
          <MapController lat={nominatimBox || latitude} lon={longitude} zoom={8} />
          <Marker position={[parseFloat(latitude) || 0, parseFloat(longitude) || 0]}>
            <Popup>
              <div style={{minWidth: 220}}>
                <strong>Location</strong>
                <div>{searchQuery || `${latitude}, ${longitude}`}</div>
              </div>
            </Popup>
          </Marker>
          {/* AQ overlay markers (single location response) */}
          {nominatimBox && (
            <>
              <CircleMarker center={nominatimBox[0]} radius={5} pathOptions={{ color: 'blue' }}>
                <Tooltip>SW: {nominatimBox[0][0]}, {nominatimBox[0][1]}</Tooltip>
              </CircleMarker>
              <CircleMarker center={[nominatimBox[1][0], nominatimBox[0][1]]} radius={5} pathOptions={{ color: 'blue' }}>
                <Tooltip>NW: {nominatimBox[1][0]}, {nominatimBox[0][1]}</Tooltip>
              </CircleMarker>
              <CircleMarker center={nominatimBox[1]} radius={5} pathOptions={{ color: 'blue' }}>
                <Tooltip>NE: {nominatimBox[1][0]}, {nominatimBox[1][1]}</Tooltip>
              </CircleMarker>
              <CircleMarker center={[nominatimBox[0][0], nominatimBox[1][1]]} radius={5} pathOptions={{ color: 'blue' }}>
                <Tooltip>SE: {nominatimBox[0][0]}, {nominatimBox[1][1]}</Tooltip>
              </CircleMarker>
            </>
          )}
          {showAqOnMap && aqResponse && aqResponse.data && aqResponse.data.hourly && (() => {
            const data = aqResponse.data;
            const locs = aqResponse.locations || [{ lat: parseFloat(latitude), lon: parseFloat(longitude) }];
            const colorFor = (val) => {
              if (val === null || val === undefined) return '#999';
              if (val <= 12) return '#2e7d32';
              if (val <= 35) return '#f9a825';
              if (val <= 55) return '#ef6c00';
              return '#b71c1c';
            };
            // if multiple locations, API returns arrays per location as arrays of arrays; handle both formats
            const pmArr = data.hourly.pm2_5;
            const isMulti = Array.isArray(pmArr) && Array.isArray(pmArr[0]);
            return locs.map((L, idx) => {
              const pmSeries = isMulti ? pmArr[idx] : pmArr;
              const latest = pmSeries && pmSeries.length ? pmSeries[pmSeries.length - 1] : null;
              return (
                <CircleMarker key={`aq-${idx}`} center={[L.lat, L.lon]} radius={8} pathOptions={{ color: colorFor(latest), fillOpacity: 0.75 }}>
                  <Popup>
                    <div style={{minWidth:220}}>
                      <strong>Air Quality (PM2.5)</strong>
                      <div style={{marginTop:6}}>Latest: {latest ?? 'N/A'} µg/m³</div>
                      <div style={{marginTop:8}}>
                        {pmSeries && pmSeries.length ? <Sparkline points={pmSeries.slice(-48)} width={200} height={36} stroke={colorFor(latest)} /> : <div>No hourly PM data</div>}
                      </div>
                    </div>
                  </Popup>
                  <Tooltip direction="top" permanent>{latest ?? 'N/A'}</Tooltip>
                </CircleMarker>
              );
            });
          })()}
        </MapContainer>
      </div>

      {/* Persistent search box in the top-left corner (always visible) */}
      <div className={`search-top ${searchCollapsed ? 'collapsed' : ''}`} role="search" aria-label="Location search">
        <div style={{display:'flex', gap:8, alignItems:'center'}}>
          {!searchCollapsed && (
            <form onSubmit={handleSubmit} style={{display:'flex', gap:8, alignItems:'center', flex:1}}>
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={onSearchKeyDown}
                onFocus={() => { if (suggestions.length) setShowSuggestions(true); }}
                placeholder="Search place (city, address)"
                style={{flex:1}}
              />
              <button className="btn" type="submit">Go</button>
            </form>
          )}
          <button className="btn btn-secondary" onClick={() => setSearchCollapsed((s) => !s)} style={{padding:'6px 8px'}}>
            {searchCollapsed ? '▸' : '▾'}
          </button>
        </div>
        <div style={{position:'relative'}}>
          {showSuggestions && (
            <div className="suggestions">
              {suggestionsLoading && <div className="s-item">Searching…</div>}
              {!suggestionsLoading && suggestions.length === 0 && (
                <div className="s-item">No results</div>
              )}
              {!suggestionsLoading && suggestions.map((s, idx) => (
                <div
                  key={s.place_id}
                  className={`s-item ${highlightedIndex === idx ? 'highlight' : ''}`}
                  role="option"
                  aria-selected={highlightedIndex === idx}
                  onMouseDown={() => { chooseSuggestion(s); fetchWeather(null, { latitude: s.lat, longitude: s.lon }); }}
                >
                  <div className="s-title">{s.display_name}</div>
                  <div className="s-sub">{s.type} • {s.lat}, {s.lon}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

  {/* float-search is rendered only after a location is selected and data is available */}
  <div ref={floatRef} style={{left: panelPos.left, top: panelPos.top}} className={`float-search ${panelVisible && locationSelected ? 'visible' : 'hidden'}`} onMouseDown={startDrag} onTouchStart={startDrag} role="region" aria-label="Weather panel">
    <div className="weather-form">
            <form onSubmit={handleSubmit}>
              <div className="row">
                <label>Search</label>
                <div style={{position: 'relative', flex: 1}}>
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onFocus={() => { if (suggestions.length) setShowSuggestions(true); }}
                    placeholder="Search place (city, address)"
                  />
                  {showSuggestions && (
                    <div className="suggestions">
                      {suggestionsLoading && <div className="s-item">Searching…</div>}
                      {!suggestionsLoading && suggestions.length === 0 && (
                        <div className="s-item">No results</div>
                      )}
                      {!suggestionsLoading && suggestions.map((s) => (
                        <div key={s.place_id} className="s-item" onMouseDown={() => { chooseSuggestion(s); fetchWeather(null, { latitude: s.lat, longitude: s.lon }); }}>
                          <div className="s-title">{s.display_name}</div>
                          <div className="s-sub">{s.type} • {s.lat}, {s.lon}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </form>

            <div className="controls">
              <button type="button" disabled={loading} className="btn" onClick={() => fetchWeather()}>
                {loading ? 'Fetching...' : 'Fetch'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  // collapse back to initial state
                  setResponse(null);
                  setError(null);
                  setSearchQuery('');
                }}
              >
                Close
              </button>
            </div>

            {/* favorites were removed per user request */}
          </div>

        {/* Results area merged into left panel */}
        <div className="result" style={{marginTop:12}}>
          <h3>Forecast</h3>
          {error && <pre className="error">{error}</pre>}

          {!response && !error && <div className="placeholder">No response yet. Search a place to load data.</div>}

          {response && response.data && (
            <div>

              {/* Current weather card */}
              {response.data.current_weather && (
                <div className="current-card">
                  <div className="cc-left">
                    <div className="cc-temp">{response.data.current_weather.temperature}°</div>
                    <div className="cc-desc">{weatherCodeToText(response.data.daily?.weathercode?.[0] ?? response.data.current_weather.weathercode ?? '')}</div>
                  </div>
                  <div className="cc-right">
                    <div>Wind: {response.data.current_weather.windspeed} {response.data.hourly_units?.windspeed_10m || 'km/h'}</div>
                    <div>Dir: {response.data.current_weather.winddirection}°</div>
                    <div>Time: {response.data.current_weather.time}</div>
                  </div>
                </div>
              )}

              <div className="controls" style={{marginTop:8}}>
                <div style={{display:'flex', gap:8, alignItems:'center'}}>
                  <div style={{fontWeight:600}}>Hours</div>
                  {[24,48,72].map((h) => (
                    <button key={h} className={`btn ${hoursToShow===h? 'btn-active':''}`} onClick={() => setHoursToShow(h)}>{h}</button>
                  ))}
                  <button className={`btn ${hoursToShow==='all'? 'btn-active':''}`} onClick={() => setHoursToShow('all')}>All</button>
                </div>
              </div>

              <div style={{marginTop:12}}>
                <WeatherChart key={String(hoursToShow)} hourly={getHourlySubset(response.data.hourly, hoursToShow==='all'? null : hoursToShow)} units={response.data.hourly_units} />
              </div>

              <div style={{marginTop:8, display:'flex', gap:8, alignItems:'center'}}>
                <div style={{fontWeight:600}}>Air quality</div>
                <button className="btn" onClick={() => fetchAirQuality()} disabled={aqLoading}>{aqLoading ? 'Loading AQ...' : 'Load AQ'}</button>
                <button className={`btn btn-secondary ${showAqOnMap ? 'btn-active' : ''}`} onClick={() => setShowAqOnMap(s => !s)} style={{padding:'6px 8px'}}>{showAqOnMap ? 'Hide on map' : 'Show on map'}</button>
              </div>

              <div style={{marginTop:8}}>
                {aqError && <div className="error">{aqError}</div>}
                {aqResponse && aqResponse.data && (
                  <div style={{display:'flex', gap:8, alignItems:'center'}}>
                    <div style={{flex:'0 0 120px'}}>
                      <div style={{fontSize:12, color:'#444', fontWeight:700}}>PM2.5</div>
                        <div style={{fontSize:20, fontWeight:800}}>{(() => { const pm = aqResponse?.data?.hourly?.pm2_5 ?? []; return pm.length ? pm[pm.length-1] : 'N/A'; })()}</div>
                        <div style={{fontSize:12, color:'#666'}}>{(() => { const pm = aqResponse?.data?.hourly?.pm2_5 ?? []; return pm.length ? aqCategory(pm[pm.length-1]) : ''; })()}</div>
                    </div>
                    <div style={{flex:1}}>
                      {/* show compact sparkline */}
                      {aqResponse?.data?.hourly?.pm2_5?.length ? <Sparkline points={aqResponse.data.hourly.pm2_5.slice(-72)} width={200} height={36} stroke="#c62828" /> : null}
                      {/* small legend inline */}
                      <div style={{display:'flex', gap:6, marginTop:6, alignItems:'center'}}>
                        <div className="legend-inline"><span className="legend-swatch" style={{background:'#2e7d32'}}></span><small>Good</small></div>
                        <div className="legend-inline"><span className="legend-swatch" style={{background:'#f9a825'}}></span><small>Moderate</small></div>
                        <div className="legend-inline"><span className="legend-swatch" style={{background:'#ef6c00'}}></span><small>Unhealthy*</small></div>
                      </div>
                    </div>
                    <div style={{flex:'0 0 160px', textAlign:'right'}}>
                      <div style={{display:'flex', gap:8, alignItems:'center', justifyContent:'flex-end'}}>
                        <button className="btn" onClick={() => setShowAqOnMap(s => !s)}>{showAqOnMap ? 'Hide on map' : 'Show on map'}</button>
                        <button className={`btn btn-secondary ${aqGridOn ? 'btn-active' : ''}`} onClick={() => setAqGridOn(s => !s)} style={{padding:'6px 8px'}}>{aqGridOn ? 'Grid On' : 'Grid Off'}</button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* AQ time controls and grid params */}
              {aqResponse && aqResponse.data && (
                <div style={{marginTop:8, display:'flex', flexDirection:'column', gap:6}}>
                  <div style={{display:'flex', gap:8, alignItems:'center'}}>
                    <div style={{fontSize:12, color:'#444', fontWeight:600}}>Time</div>
                    <input type="range" min={0} max={((aqResponse?.data?.hourly?.time?.length) ?? 1)-1} value={aqTimeIndex ?? (((aqResponse?.data?.hourly?.time?.length) ?? 1)-1)} onChange={(e)=>setAqTimeIndex(Number(e.target.value))} style={{flex:1}} />
                    <button className="btn" onClick={() => setAqPlaying(p => { if (!p) { setAqTimeIndex(0); } return !p; })}>{aqPlaying ? 'Pause' : 'Play'}</button>
                  </div>
                  <div style={{display:'flex', gap:8, alignItems:'center'}}>
                    <div style={{fontSize:12}}>Grid size</div>
                    <input type="number" value={aqGridSize} min={1} max={7} onChange={(e)=>setAqGridSize(Number(e.target.value))} style={{width:64}} />
                    <div style={{fontSize:12}}>Spacing (deg)</div>
                    <input type="number" value={aqGridSpacing} step={0.01} onChange={(e)=>setAqGridSpacing(Number(e.target.value))} style={{width:80}} />
                    <button className="btn" onClick={() => fetchAirQuality({ grid: true, gridSize: aqGridSize, gridSpacing: aqGridSpacing })}>Refresh Grid</button>
                  </div>
                </div>
              )}

              {/* Daily summary cards */}
              {response.data.daily && (
                <div className="daily-cards">
                  {response.data.daily.time.map((dateStr, idx) => (
                    <div key={dateStr} className="daily-card">
                      <div className="d-date">{new Date(dateStr).toLocaleDateString()}</div>
                      <div className="d-weathercode">{weatherCodeToText(response.data.daily.weathercode[idx])}</div>
                      <div className="d-temps">{response.data.daily.temperature_2m_min[idx]}° / {response.data.daily.temperature_2m_max[idx]}°</div>
                      <div className="d-precip">Precip: {response.data.daily.precipitation_sum[idx]} {response.data.daily_units?.precipitation_sum || 'mm'}</div>
                      {/* sparkline for hourly temps within that day */}
                      <div style={{marginTop:8}}>
                        {(() => {
                          const day = dateStr;
                          const times = response.data.hourly.time;
                          const temps = response.data.hourly.temperature_2m;
                          const points = [];
                          for (let i=0;i<times.length;i++){
                            if (times[i].startsWith(day)) points.push(temps[i]);
                          }
                          if (!points.length) return null;
                          return <Sparkline points={points} width={140} height={36} />;
                        })()}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
