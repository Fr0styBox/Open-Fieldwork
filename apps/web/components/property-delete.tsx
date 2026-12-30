'use client';

import { useRouter } from 'next/navigation';
import { save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { propertyDeletionCopy, type PropertyDeletion } from '@/lib/property-deletion';
import { toastKey, toastRecord } from '@/lib/toast';
import { Button, ErrorMessage, Form, Loading, Modal } from './ui';

/** Delete an unused property after an explicit confirmation; a property with work is kept. */
export function DeletePropertyDialog({
  property,
  clientId,
  onClose,
  notify,
}: {
  property: { id: string; name?: string; address?: string };
  clientId: string;
  onClose: () => void;
  notify: (message: string) => void;
}) {
  const impact = useResource<PropertyDeletion>(`properties/${property.id}/deletion`);
  const router = useRouter();
  const label = property.name || property.address || 'this property';
  return (
    <Modal title="Delete property" onClose={onClose}>
      {impact.loading && !impact.data ? (
        <Loading />
      ) : impact.error ? (
        <ErrorMessage message={impact.error} retry={impact.reload} />
      ) : (
        impact.data &&
        (impact.data.deletable ? (
          <>
            <p className="confirm-copy">{propertyDeletionCopy(label, impact.data.removes)}</p>
            <Form
              submitLabel="Delete property"
              onCancel={onClose}
              onSubmit={async (data) => {
                if (data.get('confirm') !== 'on') throw new Error('Tick the box to confirm.');
                await save(`properties/${property.id}`, { confirm: true }, 'DELETE');
                // The workspace shows a stored toast after navigating; notify() would first refresh this page and ask for the deleted
                // property again.
                try {
                  sessionStorage.setItem(toastKey, toastRecord('Property deleted.', Date.now()));
                } catch {
                  notify('Property deleted.');
                }
                router.push(`/clients/${clientId}`);
              }}
            >
              <label className="inline-checkbox">
                <input type="checkbox" name="confirm" />I understand this permanently deletes the property
              </label>
            </Form>
          </>
        ) : (
          <>
            <p className="confirm-copy">{impact.data.message}</p>
            <div className="form-footer">
              <Button variant="secondary" onClick={onClose}>
                Close
              </Button>
            </div>
          </>
        ))
      )}
    </Modal>
  );
}
