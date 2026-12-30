export const checklistFieldTypes = [
  'SHORT_TEXT',
  'LONG_TEXT',
  'DROPDOWN',
  'CHECKBOX',
  'NUMBER',
  'IMAGE',
  'DATE',
  'SIGNATURE',
] as const;
export type ChecklistFieldType = (typeof checklistFieldTypes)[number];
export const checklistFieldLabels: Record<ChecklistFieldType, string> = {
  SHORT_TEXT: 'Short text',
  LONG_TEXT: 'Long text',
  DROPDOWN: 'Dropdown',
  CHECKBOX: 'Checkbox',
  NUMBER: 'Number',
  IMAGE: 'Images',
  DATE: 'Date',
  SIGNATURE: 'Signature',
};
export type ChecklistField = {
  id: string;
  type: ChecklistFieldType;
  label: string;
  description?: string;
  required: boolean;
  options?: string[];
};
export type ChecklistSection = { id: string; title: string; fields: ChecklistField[] };
export type ChecklistDefinition = { sections: ChecklistSection[] };
export type ChecklistTemplate = {
  id: string;
  name: string;
  description?: string;
  active: boolean;
  version: number;
  autoAttachJobs: boolean;
  autoAttachAssessments: boolean;
  definition?: ChecklistDefinition;
  createdAt?: string;
  updatedAt?: string;
};
export type ChecklistValue =
  string | number | boolean | null | { assetIds: string[] } | { assetId: string; signerName: string };
export type ChecklistInstance = {
  id: string;
  version: number;
  templateId: string;
  templateRevisionId: string;
  templateName: string;
  targetType: 'VISIT' | 'ASSESSMENT';
  visitId: string | null;
  assessmentId: string | null;
  jobId: string | null;
  definition: ChecklistDefinition;
  answers: Record<string, ChecklistValue>;
  savedAt: string | null;
  savedBy?: { id: string; name: string } | null;
  progress: {
    requiredCount: number;
    answeredRequiredCount: number;
    missingRequired: { fieldId: string; label: string }[];
  };
  canEdit: boolean;
};
export type ChecklistStatus = {
  complete: boolean;
  checklists: (ChecklistInstance['progress'] & { id: string; templateName: string })[];
};
export type ChecklistSubmission = {
  id: string;
  version: number;
  savedAt: string;
  savedBy: { id: string; name: string } | null;
  answers: Record<string, ChecklistValue>;
  progress: ChecklistInstance['progress'];
};
