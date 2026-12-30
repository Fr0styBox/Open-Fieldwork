// Pure helpers for item images.
export const itemImageTypes = ['image/png', 'image/jpeg'] as const;
export const maxItemImageBytes = 10 * 1024 * 1024;
export const itemImageAccept = itemImageTypes.join(',');

/** Why a chosen file cannot be an item image, or null when it can (the server checks the bytes too). */
export function itemImageProblem(file: { type: string; size: number }) {
  if (!(itemImageTypes as readonly string[]).includes(file.type)) return 'Choose a PNG or JPG image.';
  if (!file.size) return 'The image file is empty.';
  if (file.size > maxItemImageBytes) return 'Choose an image of 10 MB or less.';
  return null;
}

/** Staff pages read images through the signed-in API. */
export const itemImageSrc = (imageId: string) => `/api/v1/item-images/${encodeURIComponent(imageId)}`;
/** The client hub reads a quote item's image with its link token. */
export const portalItemImageSrc = (quoteId: string, itemId: string) =>
  `/api/v1/portal/quotes/${encodeURIComponent(quoteId)}/items/${encodeURIComponent(itemId)}/image`;

/** A new line item from a catalog item keeps the item's image on quotes only. */
export function catalogLine<
  P extends {
    name: string;
    unitPriceCents: number;
    unitCostCents?: number;
    taxable?: boolean;
    imageId?: string | null;
  },
>(product: P, kind: string) {
  return {
    name: product.name,
    quantity: 1,
    unitPriceCents: product.unitPriceCents,
    unitCostCents: product.unitCostCents || 0,
    taxable: product.taxable !== false,
    ...(kind === 'quotes' && product.imageId ? { imageId: product.imageId } : {}),
  };
}

/**
 * The client's files that can become an item image (PNG or JPG of at most 10 MB: their files, their jobs' files and
 * their checklist images), and the request that copies one.
 */
export function itemImageChoices<F extends { kind: string; id: string; contentType: string; size: number }>(
  files: F[],
) {
  return files.filter(
    (file) =>
      (itemImageTypes as readonly string[]).includes(file.contentType) &&
      file.size > 0 &&
      file.size <= maxItemImageBytes,
  );
}
export const itemImageCopyBody = (file: { kind: string; id: string }) => ({ kind: file.kind, id: file.id });
