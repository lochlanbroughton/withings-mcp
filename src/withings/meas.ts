/** Withings measure types (Getmeas `meastype`) and value decoding: `real = value × 10^unit`. */

export interface MeasType {
  type: number;
  key: string;
  label: string;
  unit: string;
  /** Measured by a scale (Body, Body+, Body Comp, Body Cardio, Body Scan…). */
  scale?: boolean;
}

export const MEAS_TYPES: MeasType[] = [
  { type: 1, key: "weight_kg", label: "Weight", unit: "kg", scale: true },
  { type: 4, key: "height_m", label: "Height", unit: "m" },
  { type: 5, key: "fat_free_mass_kg", label: "Fat free mass", unit: "kg", scale: true },
  { type: 6, key: "fat_ratio_pct", label: "Fat ratio", unit: "%", scale: true },
  { type: 8, key: "fat_mass_kg", label: "Fat mass", unit: "kg", scale: true },
  { type: 9, key: "diastolic_mmhg", label: "Diastolic blood pressure", unit: "mmHg" },
  { type: 10, key: "systolic_mmhg", label: "Systolic blood pressure", unit: "mmHg" },
  { type: 11, key: "heart_pulse_bpm", label: "Heart pulse", unit: "bpm", scale: true },
  { type: 12, key: "temperature_c", label: "Temperature", unit: "°C" },
  { type: 54, key: "spo2_pct", label: "SpO2", unit: "%" },
  { type: 71, key: "body_temperature_c", label: "Body temperature", unit: "°C" },
  { type: 73, key: "skin_temperature_c", label: "Skin temperature", unit: "°C" },
  { type: 76, key: "muscle_mass_kg", label: "Muscle mass", unit: "kg", scale: true },
  { type: 77, key: "hydration_kg", label: "Hydration (water mass)", unit: "kg", scale: true },
  { type: 88, key: "bone_mass_kg", label: "Bone mass", unit: "kg", scale: true },
  { type: 91, key: "pulse_wave_velocity_ms", label: "Pulse wave velocity", unit: "m/s", scale: true },
  { type: 123, key: "vo2max", label: "VO2 max", unit: "ml/min/kg" },
  { type: 155, key: "vascular_age", label: "Vascular age", unit: "years", scale: true },
  { type: 168, key: "extracellular_water_kg", label: "Extracellular water", unit: "kg", scale: true },
  { type: 169, key: "intracellular_water_kg", label: "Intracellular water", unit: "kg", scale: true },
  { type: 170, key: "visceral_fat", label: "Visceral fat", unit: "index", scale: true },
  { type: 226, key: "bmr_kcal", label: "Basal metabolic rate", unit: "kcal", scale: true },
  { type: 227, key: "metabolic_age", label: "Metabolic age", unit: "years", scale: true },
];

export const BY_TYPE = new Map(MEAS_TYPES.map((m) => [m.type, m]));
export const BY_KEY = new Map(MEAS_TYPES.map((m) => [m.key, m]));
export const MEAS_KEYS = MEAS_TYPES.map((m) => m.key) as [string, ...string[]];

/** Body composition types a Body+ style scale reports. */
export const BODY_COMP_TYPES = [1, 5, 6, 8, 76, 77, 88] as const;

export function decode(value: number, unit: number): number {
  const v = value * 10 ** unit;
  // Avoid 72.30000000000001 style noise: round to the precision the unit implies (max 6 dp).
  const dp = Math.min(6, Math.max(0, -unit));
  return Number(v.toFixed(dp));
}

/** Getmeas `attrib` → where the value came from. */
export function sourceOf(attrib: number | undefined): "device" | "device_ambiguous" | "manual" | "other" {
  switch (attrib) {
    case 0:
      return "device";
    case 1:
      return "device_ambiguous";
    case 2:
    case 4:
      return "manual";
    default:
      return "other";
  }
}
