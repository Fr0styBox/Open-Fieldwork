// What the signature dialog accepts. Pure helpers; the API decides.
export const MAX_SIGNATURE_BYTES = 1024 * 1024;

/** A drawn signature (PNG) or an uploaded PNG of at most 1 MiB; JPEG uploads are refused before sending. */
export function signatureFileProblem(file: { type: string; size: number }) {
  if (file.type !== 'image/png') return 'Use a drawn signature or a PNG image.';
  if (file.size > MAX_SIGNATURE_BYTES) return 'The signature image must be at most 1 MiB.';
  if (file.size === 0) return 'The signature image is empty.';
  return null;
}
