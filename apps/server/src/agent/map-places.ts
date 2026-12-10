import data from "./data/places.json";

type PlaceRow = [name: string, ascii: string | null, aliases: string | null, country: string, iso2: string, region: string | null, longitude: number, latitude: number];
const rows = data as unknown as PlaceRow[];

function normalize(value: string): string {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function lookupMapPlace(name: string, country?: string, region?: string) {
  const key = normalize(name);
  const countryKey = country ? normalize(country) : undefined;
  const regionKey = region ? normalize(region) : undefined;
  if (!key) return [];
  return rows.filter(([name, ascii, aliases, country, iso2, region]) => {
    if (countryKey && countryKey !== normalize(country) && countryKey !== normalize(iso2)) return false;
    if (regionKey && (!region || regionKey !== normalize(region))) return false;
    return [name, ascii, ...(aliases?.split(/[;|]/) ?? [])].some((value) => value && normalize(value) === key);
  }).map(([name, , , country, countryCode, region, longitude, latitude]) => ({ name, country, countryCode, region, longitude, latitude }));
}
