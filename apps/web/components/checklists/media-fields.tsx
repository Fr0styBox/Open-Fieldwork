'use client';

import { useEffect, useState } from 'react';
import { CloudOff, Download, Image, Trash2, Upload } from 'lucide-react';
import { useResource } from '@/lib/hooks';
import type { ChecklistField, ChecklistValue } from '@/lib/checklist-types';
import { readFile } from '@/lib/offline-files';
import { isLocalId, itemStatus } from '@/lib/sync-queue';
import { Button, ErrorMessage, Field } from '../ui';
import { useSync } from '../sync-queue';
import { SignaturePad } from './signature-pad';

/**
 * Uploads an image or signature and returns its id. Without a connection the image is kept on this device
 * and gets a local id ("local-…"); answers saved with it sync after the image has uploaded.
 */
function useAssetUpload(instanceId: string, field: ChecklistField) {
  const sync = useSync();
  return async (file: File, signature: boolean) => {
    if (!['image/png', 'image/jpeg'].includes(file.type)) throw new Error('Choose a PNG or JPEG image.');
    if (signature ? file.size > 1024 * 1024 : file.size >= 50000000)
      throw new Error(
        signature ? 'Choose a signature image no larger than 1 MiB.' : 'Choose an image smaller than 50 MB.',
      );
    const localId = `local-${crypto.randomUUID()}`;
    const result = await sync.submit({
      kind: 'checklist.asset',
      label: `${signature ? 'Signature' : 'Image'} for “${field.label}”`,
      path: `checklist-instances/${encodeURIComponent(instanceId)}/assets`,
      body: { fieldId: field.id, fileName: file.name, size: file.size, contentType: file.type },
      localId,
      instanceId,
      file,
    });
    return result.queued ? localId : (result.data as { id: string }).id;
  };
}

export function ChecklistAsset({ id, label, onRemove }: { id: string; label: string; onRemove?: () => void }) {
  const { resolve } = useSync();
  const shown = resolve(id);
  return isLocalId(shown) ? (
    <LocalChecklistAsset id={shown} label={label} onRemove={onRemove} />
  ) : (
    <ServerChecklistAsset id={shown} label={label} onRemove={onRemove} />
  );
}
function ServerChecklistAsset({ id, label, onRemove }: { id: string; label: string; onRemove?: () => void }) {
  const download = useResource<{ url: string }>(`checklist-assets/${id}/download`);
  return (
    <div className="checklist-asset">
      {download.data ? (
        <a href={download.data.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${label}`}>
          <img src={download.data.url} alt={label} />
        </a>
      ) : (
        <div className="checklist-asset-placeholder">
          <Image size={23} />
          <span>{download.loading ? 'Loading image…' : 'Image unavailable'}</span>
        </div>
      )}
      <div>
        <span>{label}</span>
        <Button
          type="button"
          variant="ghost"
          onClick={() => void download.reload()}
          aria-label={`Refresh ${label} link`}
        >
          <Download size={14} />
        </Button>
        {onRemove && (
          <button type="button" className="icon-button" aria-label={`Remove ${label}`} onClick={onRemove}>
            <Trash2 size={14} />
          </button>
        )}
      </div>
      {download.error && <ErrorMessage message={download.error} retry={download.reload} />}
    </div>
  );
}
/** An image kept on this device, shown from the device's file store until it uploads. */
function LocalChecklistAsset({ id, label, onRemove }: { id: string; label: string; onRemove?: () => void }) {
  const { queue, online } = useSync();
  const item = queue.find((row) => row.localId === id);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!item) return;
    let created: string | null = null,
      live = true;
    void readFile(item.id).then((file) => {
      if (file && live) {
        created = URL.createObjectURL(file);
        setUrl(created);
      }
    });
    return () => {
      live = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [item?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="checklist-asset waiting-sync">
      {url ? (
        <img src={url} alt={label} />
      ) : (
        <div className="checklist-asset-placeholder">
          <CloudOff size={23} />
          <span>{item ? 'Saved on this device' : 'Image not available on this device'}</span>
        </div>
      )}
      <div>
        <span>
          {label}
          <small className="muted">{item ? itemStatus(item, online) : 'Not synced'}</small>
        </span>
        {onRemove && (
          <button type="button" className="icon-button" aria-label={`Remove ${label}`} onClick={onRemove}>
            <Trash2 size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

export function ChecklistMediaField({
  instanceId,
  field,
  answer,
  disabled,
  remainingImages,
  onChange,
  onBusy,
}: {
  instanceId: string;
  field: ChecklistField;
  answer: ChecklistValue | undefined;
  disabled: boolean;
  remainingImages: number;
  onChange: (answer: ChecklistValue) => void;
  onBusy?: (busy: boolean) => void;
}) {
  const signature = field.type === 'SIGNATURE';
  const imageIds = answer && typeof answer === 'object' && 'assetIds' in answer ? answer.assetIds : [];
  const signed = answer && typeof answer === 'object' && 'assetId' in answer ? answer : null;
  const [signerName, setSignerName] = useState(signed?.signerName || '');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const uploadAsset = useAssetUpload(instanceId, field);
  return (
    <div className="checklist-media-field">
      <div className="checklist-answer-label">
        {field.label}
        {field.required && <span className="required"> *</span>}
      </div>
      {field.description && <p className="checklist-help">{field.description}</p>}
      {signature ? (
        <>
          <Field label="Signer name">
            <input
              value={signerName}
              maxLength={200}
              disabled={disabled}
              onChange={(event) => {
                setSignerName(event.target.value);
                if (signed) onChange({ ...signed, signerName: event.target.value });
              }}
            />
          </Field>
          {signed && (
            <ChecklistAsset
              id={signed.assetId}
              label={`Signature of ${signed.signerName || 'signer'}`}
              onRemove={disabled ? undefined : () => onChange(null)}
            />
          )}
          {!disabled && (
            <SignaturePad
              onUpload={async (file) => {
                if (!signerName.trim()) throw new Error('Enter the signer’s name before uploading or using a drawing.');
                onBusy?.(true);
                try {
                  const assetId = await uploadAsset(file, true);
                  onChange({ assetId, signerName: signerName.trim() });
                } finally {
                  onBusy?.(false);
                }
              }}
            />
          )}
          <p className="checklist-help">Submitted signature image and signer name · PNG or JPEG up to 1 MiB.</p>
        </>
      ) : (
        <>
          <div className="checklist-image-grid">
            {imageIds.map((id, index) => (
              <ChecklistAsset
                key={id}
                id={id}
                label={`${field.label} image ${index + 1}`}
                onRemove={
                  disabled || busy
                    ? undefined
                    : () => onChange({ assetIds: imageIds.filter((assetId) => assetId !== id) })
                }
              />
            ))}
          </div>
          {!imageIds.length && disabled && <p className="checklist-help">No images saved.</p>}
          {!disabled && (
            <label className={`button secondary upload-button ${busy || !remainingImages ? 'disabled' : ''}`}>
              <Upload size={15} />
              {busy ? 'Uploading…' : 'Add images'}
              <input
                aria-label={`Upload images for ${field.label}`}
                type="file"
                accept="image/png,image/jpeg"
                multiple
                disabled={busy || !remainingImages}
                onChange={async (event) => {
                  const files = Array.from(event.target.files || []);
                  event.target.value = '';
                  if (!files.length) return;
                  setBusy(true);
                  onBusy?.(true);
                  setError('');
                  const nextIds = [...imageIds];
                  try {
                    if (files.length > remainingImages)
                      throw new Error(
                        `A checklist supports up to 10 images in total. You can add ${remainingImages} more.`,
                      );
                    for (const file of files) {
                      nextIds.push(await uploadAsset(file, false));
                      onChange({ assetIds: [...nextIds] });
                    }
                  } catch (error) {
                    setError(error instanceof Error ? error.message : 'Unable to upload image.');
                  } finally {
                    setBusy(false);
                    onBusy?.(false);
                  }
                }}
              />
            </label>
          )}
          <p className="checklist-help">
            PNG or JPEG under 50 MB per image. Up to 10 images per checklist; saved media must total 100 MiB or less.
          </p>
        </>
      )}
      {error && <ErrorMessage message={error} />}
    </div>
  );
}
