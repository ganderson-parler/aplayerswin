const US_STATES: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA",
  colorado: "CO", connecticut: "CT", delaware: "DE", florida: "FL", georgia: "GA",
  hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA",
  kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD",
  massachusetts: "MA", michigan: "MI", minnesota: "MN", mississippi: "MS",
  missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV",
  "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY",
  "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK",
  oregon: "OR", pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC",
  "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT",
  virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
  "district of columbia": "DC",
};

const US_ABBRS = new Set(Object.values(US_STATES));

export function shortenLocation(raw: string): string {
  const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length <= 2) return raw;

  const city = parts[0];
  const lower = parts.map((p) => p.toLowerCase());

  if (lower.includes("united states") || lower.includes("usa") || lower.includes("us")) {
    for (let i = 1; i < parts.length; i++) {
      const upper = parts[i].toUpperCase();
      if (US_ABBRS.has(upper)) return `${city}, ${upper}`;
      const mapped = US_STATES[parts[i].toLowerCase()];
      if (mapped) return `${city}, ${mapped}`;
    }
    return `${city}, ${parts[1]}`;
  }

  const country = parts[parts.length - 1];
  const region = parts.length > 2 ? parts[parts.length - 2] : null;
  if (region) return `${city}, ${region}`;
  return `${city}, ${country}`;
}
