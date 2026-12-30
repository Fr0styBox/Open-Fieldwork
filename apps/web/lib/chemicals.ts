// How treatment records read and what the form sends. Pure helpers; the API validates.
export type Chemical = {
  id: string;
  name: string;
  registrationNo: string | null;
  defaultPest: string | null;
  active: boolean;
  inUse: boolean;
};
export type TankMixture = {
  id: string;
  name: string;
  active: boolean;
  items: { chemicalId: string; concentration: string | null; name: string; active: boolean }[];
};
export type Applicator = { id: string; name: string; role: string; active: boolean; licenseNo: string | null };
export type ChemicalTracking = {
  enabled: boolean;
  companyLicenseNo: string | null;
  canManage: boolean;
  applicators: Applicator[];
  chemicals: Chemical[];
  mixtures: TankMixture[];
};
export type TreatmentItem = {
  id?: string;
  chemicalId: string | null;
  name: string;
  registrationNo: string | null;
  concentration: string | null;
};
export const treatmentTextFields = [
  ['targetedPest', 'Targeted pest', 120],
  ['totalApplied', 'Total chemical applied', 60],
  ['units', 'Unit', 60],
  ['applicationArea', 'Application area', 120],
  ['applicationRate', 'Application rate', 120],
  ['windDirection', 'Wind direction', 60],
  ['windVelocity', 'Wind velocity', 60],
  ['temperature', 'Temperature', 60],
  ['apparatusInfo', 'Apparatus info', 5000],
  ['notes', 'Additional notes', 5000],
] as const;
export type TreatmentText = Record<(typeof treatmentTextFields)[number][0], string | null>;
export type Treatment = TreatmentText & {
  id: string;
  clientId: string;
  propertyId: string | null;
  jobId: string | null;
  applicatorId: string | null;
  appliedOn: string;
  startTime: string | null;
  endTime: string | null;
  applicatorLicenseNo: string | null;
  companyLicenseNo: string | null;
  /** `email` fills the record email's recipient. */
  client: { id: string; name: string; email?: string | null };
  property: { id: string; name: string; address: string } | null;
  job: { id: string; number: number; title: string } | null;
  applicator: { id: string; name: string } | null;
  items: TreatmentItem[];
  recordedBy: string;
  createdAt: string;
};
export type TreatmentSort = 'date' | 'client' | 'applicator';
export type ChemicalRow = { chemicalId: string; concentration: string };

/** "Glyphosate 41% 2%, Neem oil". */
export const chemicalsLine = (items: Pick<TreatmentItem, 'name' | 'concentration'>[]) =>
  items.map((item) => [item.name, item.concentration].filter(Boolean).join(' ')).join(', ');

/** "09:00–09:45", "from 09:00", "until 09:45" or nothing. */
export function timeRange(start: string | null, end: string | null) {
  if (start && end) return `${start}–${end}`;
  if (start) return `from ${start}`;
  return end ? `until ${end}` : '';
}

/** Tank mixtures fill the chemical rows: the mixture's active chemicals with their concentrations, in order. */
export const mixtureRows = (mixture: TankMixture): ChemicalRow[] =>
  mixture.items
    .filter((item) => item.active)
    .map((item) => ({ chemicalId: item.chemicalId, concentration: item.concentration ?? '' }));

/** The targeted pest a new treatment suggests: the default pest of the first chosen chemical that has one. */
export function suggestedPest(rows: ChemicalRow[], chemicals: Chemical[]) {
  for (const row of rows) {
    const pest = chemicals.find((chemical) => chemical.id === row.chemicalId)?.defaultPest;
    if (pest) return pest;
  }
  return '';
}

/** Chemicals a treatment may choose: active ones, plus any already on the record being edited. */
export const choosableChemicals = (chemicals: Chemical[], kept: (string | null)[] = []) =>
  chemicals.filter((chemical) => chemical.active || kept.includes(chemical.id));

/** What the API takes from the form: empty choices are none, rows without a chemical are left out. */
export function treatmentBody(values: Record<string, string>, rows: ChemicalRow[]) {
  const choice = (key: string) => (values[key] ? values[key] : null);
  return {
    propertyId: choice('propertyId'),
    jobId: choice('jobId'),
    applicatorId: choice('applicatorId'),
    appliedOn: values.appliedOn ?? '',
    startTime: choice('startTime'),
    endTime: choice('endTime'),
    items: rows
      .filter((row) => row.chemicalId)
      .map((row) => ({ chemicalId: row.chemicalId, concentration: row.concentration.trim() || null })),
    ...Object.fromEntries(treatmentTextFields.map(([key]) => [key, (values[key] ?? '').trim() || null])),
  };
}
