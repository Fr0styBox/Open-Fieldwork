'use client';

import { useState } from 'react';
import { BookmarkPlus, Check } from 'lucide-react';
import { save } from '@/lib/api';
import { canAddToCatalog, catalogItemFromLine } from '@/lib/catalog';

type Line = {
  name: string;
  unitPriceCents: number;
  unitCostCents?: number;
  taxable?: boolean;
  imageId?: string | null;
};

/**
 * A line typed with a new name offers an option to add it to the catalog, which saves it (and a quote line's image)
 * to the catalog for next time. Leaving it keeps a custom line that appears only on this document.
 */
export function AddToCatalog({
  line,
  catalog,
  onAdded,
}: {
  line: Line;
  catalog: { name: string }[];
  onAdded: () => void;
}) {
  const [state, setState] = useState<{ busy: boolean; saved: string | null; error: string }>({
    busy: false,
    saved: null,
    error: '',
  });
  if (state.saved && state.saved === line.name)
    return (
      <span className="add-to-catalog saved">
        <Check size={13} />
        Saved to products & services
      </span>
    );
  if (!canAddToCatalog(line, catalog)) return null;
  async function add() {
    setState({ busy: true, saved: null, error: '' });
    try {
      await save('products', catalogItemFromLine(line));
      setState({ busy: false, saved: line.name, error: '' });
      onAdded();
    } catch (caught) {
      setState({
        busy: false,
        saved: null,
        error: caught instanceof Error ? caught.message : 'The item could not be saved.',
      });
    }
  }
  return (
    <span className="add-to-catalog">
      <button type="button" className="text-button" disabled={state.busy} onClick={() => void add()}>
        <BookmarkPlus size={13} />
        {state.busy ? 'Saving…' : 'Add to Products & Services'}
      </button>
      {state.error && <small className="field-error">{state.error}</small>}
    </span>
  );
}
