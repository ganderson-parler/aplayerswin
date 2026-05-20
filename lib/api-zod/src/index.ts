// Barrel re-exports the zod schemas from ./generated/api.
// We intentionally do NOT re-export ./generated/types — orval emits TS types
// for every operation body/params there using the same names as the zod
// schemas in api.ts (e.g. AppleIapNotificationsBody), and re-exporting both
// causes TS2308 ambiguity errors. Consumers that need a raw TS type can
// import it directly from "@workspace/api-zod/src/generated/types/<name>".
export * from "./generated/api";
