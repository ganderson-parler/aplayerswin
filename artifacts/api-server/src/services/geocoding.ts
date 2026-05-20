/**
 * Geocoding service using OpenStreetMap Nominatim API.
 * Free, no API key required. Rate-limited to 1 request/second.
 * Returns city-level coordinates only for privacy.
 */

interface GeocodingResult {
  latitude: number;
  longitude: number;
  displayName: string;
}

export async function geocodeLocation(location: string): Promise<GeocodingResult | null> {
  if (!location || location.trim().length < 2) return null;

  try {
    const params = new URLSearchParams({
      q: location.trim(),
      format: "json",
      limit: "1",
      addressdetails: "0",
    });

    // 5-second timeout to prevent slow profile saves from blocking on external API
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);

    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?${params}`,
      {
        headers: {
          "User-Agent": "LionsNotSheep/1.0 (community-platform)",
          Accept: "application/json",
        },
        signal: controller.signal,
      }
    );

    clearTimeout(timeout);

    if (!res.ok) return null;

    const results = (await res.json()) as Array<{
      lat: string;
      lon: string;
      display_name: string;
    }>;

    if (!results.length) return null;

    const first = results[0];
    return {
      latitude: parseFloat(first.lat),
      longitude: parseFloat(first.lon),
      displayName: first.display_name,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown geocoding error";
    console.error(`Geocoding failed for "${location}": ${message}`);
    return null;
  }
}
