'use client';

import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Archive, ArrowDown, ArrowUp, ListPlus, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  addFieldLabel,
  clientFacingNote,
  createdValues,
  enteredValues,
  formatValue,
  mayBeClientFacing,
  parseOptions,
  parseValue,
  targetLabels,
  targetSingular,
  transferNote,
  typeLabels,
  type CustomField,
  type CustomFieldTarget,
  type CustomFieldValue,
  type CustomValueType,
  type FormField,
  type RecordField,
} from '@/lib/custom-fields';
import { Button, Empty, ErrorMessage, Field, Form, Loading, Modal, SectionTitle, Select, value } from './ui';

const targets = Object.keys(targetLabels) as CustomFieldTarget[];
const describe = (field: CustomField) =>
  [
    typeLabels[field.valueType],
    field.options?.join(', '),
    field.defaultValue !== null ? `default ${formatValue(field, field.defaultValue)}` : null,
    field.transferable ? 'transferable' : null,
    field.clientFacing ? 'client-facing' : 'internal',
  ]
    .filter(Boolean)
    .join(' · ');

/** Settings → Custom fields, for administrators. */
export function CustomFieldSettings({ notify }: { notify: (message: string) => void }) {
  const [refresh, setRefresh] = useState(0);
  const resource = useResource<{ items: CustomField[] }>('custom-fields', refresh);
  const [target, setTarget] = useState<CustomFieldTarget>('CLIENT');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<CustomField | null>(null);
  const [deleting, setDeleting] = useState<CustomField | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const all = resource.data?.items ?? [];
  const fields = all.filter((field) => field.target === target);
  const active = fields.filter((field) => !field.archived),
    archived = fields.filter((field) => field.archived);
  const done = (message: string) => {
    setRefresh((current) => current + 1);
    notify(message);
  };
  async function run(action: () => Promise<unknown>, message: string) {
    setError('');
    setBusy(true);
    try {
      await action();
      done(message);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The change could not be saved.');
    } finally {
      setBusy(false);
    }
  }
  const move = (index: number, offset: number) => {
    const ids = active.map((field) => field.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(index + offset, 0, moved);
    return run(
      () => save('custom-fields/reorder', { target, fieldIds: [...ids, ...archived.map((field) => field.id)] }),
      'Field order saved.',
    );
  };
  return (
    <section className="card custom-fields-card">
      <SectionTitle
        title="Custom fields"
        description="Extra details your team tracks on clients, properties, quotes, jobs, invoices and team members. Fields are internal until made client-facing."
        action={
          <Button variant="secondary" onClick={() => setAdding(true)}>
            <Plus size={16} />
            Add field
          </Button>
        }
      />
      <div className="history-tabs" role="group" aria-label="Record type">
        {targets.map((item) => (
          <button
            key={item}
            type="button"
            className={target === item ? 'selected' : ''}
            aria-pressed={target === item}
            onClick={() => setTarget(item)}
          >
            {targetLabels[item]}
            <span>{all.filter((field) => field.target === item && !field.archived).length}</span>
          </button>
        ))}
      </div>
      {error && <ErrorMessage message={error} />}
      {resource.loading && !resource.data ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        <>
          {active.length ? (
            <div className="custom-field-list">
              {active.map((field, index) => (
                <div key={field.id} className="custom-field-row">
                  <div>
                    <strong>{field.name}</strong>
                    <small>{describe(field)}</small>
                  </div>
                  <div className="action-group">
                    <Button
                      variant="ghost"
                      aria-label={`Move ${field.name} up`}
                      disabled={busy || index === 0}
                      onClick={() => void move(index, -1)}
                    >
                      <ArrowUp size={14} />
                    </Button>
                    <Button
                      variant="ghost"
                      aria-label={`Move ${field.name} down`}
                      disabled={busy || index === active.length - 1}
                      onClick={() => void move(index, 1)}
                    >
                      <ArrowDown size={14} />
                    </Button>
                    <Button variant="ghost" onClick={() => setEditing(field)}>
                      <Pencil size={14} />
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () => save(`custom-fields/${field.id}`, { archived: true }, 'PATCH'),
                          `“${field.name}” archived.`,
                        )
                      }
                    >
                      <Archive size={14} />
                      Archive
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <Empty
              title={`No ${targetSingular[target]} fields`}
              text="Add a field to track something specific to your business."
            />
          )}
          {!!archived.length && (
            <details className="archived-fields">
              <summary>Archived ({archived.length})</summary>
              {archived.map((field) => (
                <div key={field.id} className="custom-field-row">
                  <div>
                    <strong>{field.name}</strong>
                    <small>{typeLabels[field.valueType]} · hidden on other records, kept where it has a value</small>
                  </div>
                  <div className="action-group">
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () => save(`custom-fields/${field.id}`, { archived: false }, 'PATCH'),
                          `“${field.name}” restored.`,
                        )
                      }
                    >
                      <RotateCcw size={14} />
                      Unarchive
                    </Button>
                    <Button variant="ghost" onClick={() => setDeleting(field)}>
                      <Trash2 size={14} />
                      Delete
                    </Button>
                  </div>
                </div>
              ))}
            </details>
          )}
        </>
      )}
      {adding && (
        <AddFieldDialog
          target={target}
          onClose={() => setAdding(false)}
          onSaved={(name, savedTarget) => {
            setAdding(false);
            setTarget(savedTarget);
            done(`“${name}” added.`);
          }}
        />
      )}
      {editing && (
        <EditFieldDialog
          field={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            done('Field saved.');
          }}
        />
      )}
      {deleting && (
        <Modal title="Delete field" onClose={() => setDeleting(null)}>
          <p className="confirm-copy">
            Delete “{deleting.name}” and every value recorded in it, on every {targetSingular[deleting.target]}? This
            cannot be undone. Keep it archived instead to retain the values.
          </p>
          <Form
            submitLabel="Delete field"
            onCancel={() => setDeleting(null)}
            onSubmit={async (data) => {
              if (data.get('confirm') !== 'on') throw new Error('Tick the box to confirm.');
              await save(`custom-fields/${deleting.id}`, { confirm: true }, 'DELETE');
              setDeleting(null);
              done('Field deleted.');
            }}
          >
            <label className="inline-checkbox">
              <input type="checkbox" name="confirm" />I understand this permanently deletes the field and its values
            </label>
          </Form>
        </Modal>
      )}
    </section>
  );
}

function DefaultInput({ type, current }: { type: CustomValueType; current?: CustomFieldValue }) {
  if (type === 'BOOLEAN')
    return (
      <label className="inline-checkbox">
        <input type="checkbox" name="defaultChecked" defaultChecked={current === true} />
        Checked by default
      </label>
    );
  if (type === 'AREA') {
    const area = current && typeof current === 'object' ? current : null;
    return (
      <div className="form-row">
        <Field label="Default length">
          <input name="defaultLength" type="number" min="0" step="any" defaultValue={area?.length ?? ''} />
        </Field>
        <Field label="Default width">
          <input name="defaultWidth" type="number" min="0" step="any" defaultValue={area?.width ?? ''} />
        </Field>
      </div>
    );
  }
  return (
    <Field
      label="Default value"
      hint={
        type === 'DROPDOWN'
          ? 'One of the options, or empty for none.'
          : 'Optional. Shows on records until a value is entered.'
      }
    >
      <input
        name="default"
        type={type === 'NUMBER' ? 'number' : 'text'}
        step="any"
        maxLength={2000}
        defaultValue={current === null || current === undefined ? '' : String(current)}
      />
    </Field>
  );
}
// A true/false field defaults to checked only when ticked; other types default to whatever was entered.
const defaultFrom = (type: CustomValueType, data: FormData) =>
  type === 'BOOLEAN'
    ? data.get('defaultChecked') === 'on'
      ? true
      : null
    : parseValue(type, {
        text: value(data, 'default'),
        length: value(data, 'defaultLength'),
        width: value(data, 'defaultWidth'),
      });

/** `fixed`: added from a record or a form, so it applies to that record type. */
function AddFieldDialog({
  target,
  fixed = false,
  onClose,
  onSaved,
}: {
  target: CustomFieldTarget;
  fixed?: boolean;
  onClose: () => void;
  onSaved: (name: string, target: CustomFieldTarget) => void;
}) {
  const [type, setType] = useState<CustomValueType>('TEXT');
  const [applies, setApplies] = useState<CustomFieldTarget>(target);
  return (
    <Modal
      title={fixed ? addFieldLabel(target) : 'Add custom field'}
      subtitle={`${fixed ? `It shows on every ${targetSingular[target]} from now on. ` : ''}The record type, value type and transferable choice cannot be changed later.`}
      onClose={onClose}
    >
      <Form
        submitLabel="Add field"
        onCancel={onClose}
        onSubmit={async (data) => {
          const options = type === 'DROPDOWN' ? parseOptions(value(data, 'options')) : undefined;
          const defaultValue = defaultFrom(type, data);
          const name = value(data, 'name').trim();
          await save('custom-fields', {
            target: applies,
            name,
            valueType: type,
            ...(options ? { options } : {}),
            ...(defaultValue !== null ? { defaultValue } : {}),
            transferable: data.get('transferable') === 'on' && !!transferNote[applies],
          });
          onSaved(name, applies);
        }}
      >
        <div className="form-row">
          {!fixed && (
            <Field label="Applies to" required>
              <Select value={applies} onChange={(event) => setApplies(event.target.value as CustomFieldTarget)}>
                {targets.map((item) => (
                  <option key={item} value={item}>
                    {targetLabels[item]}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Value type" required>
            <Select value={type} onChange={(event) => setType(event.target.value as CustomValueType)}>
              {(Object.keys(typeLabels) as CustomValueType[]).map((item) => (
                <option key={item} value={item}>
                  {typeLabels[item]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Name" required>
          <input name="name" required maxLength={100} placeholder="e.g. Gate code" />
        </Field>
        {type === 'DROPDOWN' && (
          <Field label="Options" required hint="One per line, up to 50.">
            <textarea name="options" rows={3} required />
          </Field>
        )}
        <DefaultInput key={type} type={type} />
        {transferNote[applies] && (
          <label className="inline-checkbox">
            <input type="checkbox" name="transferable" />
            Transferable: {transferNote[applies]}
          </label>
        )}
      </Form>
    </Modal>
  );
}

function EditFieldDialog({
  field,
  onClose,
  onSaved,
}: {
  field: CustomField;
  onClose: () => void;
  onSaved: () => void;
}) {
  const facing = mayBeClientFacing(field);
  return (
    <Modal
      title={`Edit “${field.name}”`}
      subtitle={`${targetLabels[field.target]} · ${typeLabels[field.valueType]}${field.transferable ? ' · transferable' : ''}. The type and transferable choice are fixed.`}
      onClose={onClose}
    >
      <Form
        submitLabel="Save field"
        onCancel={onClose}
        onSubmit={async (data) => {
          const addOptions =
            field.valueType === 'DROPDOWN' && value(data, 'addOptions').trim()
              ? parseOptions(value(data, 'addOptions'))
              : undefined;
          await save(
            `custom-fields/${field.id}`,
            {
              name: value(data, 'name').trim(),
              ...(addOptions ? { addOptions } : {}),
              defaultValue: defaultFrom(field.valueType, data),
              ...(facing ? { clientFacing: data.get('clientFacing') === 'on' } : {}),
            },
            'PATCH',
          );
          onSaved();
        }}
      >
        <Field label="Name" required>
          <input name="name" required maxLength={100} defaultValue={field.name} />
        </Field>
        {field.valueType === 'DROPDOWN' && (
          <Field
            label="Add options"
            hint={`Current: ${field.options?.join(', ')}. One per line; options cannot be removed.`}
          >
            <textarea name="addOptions" rows={2} />
          </Field>
        )}
        <DefaultInput type={field.valueType} current={field.defaultValue} />
        {facing && (
          <label className="inline-checkbox">
            <input type="checkbox" name="clientFacing" defaultChecked={field.clientFacing} />
            Client-facing: show it {clientFacingNote(field)}
          </label>
        )}
      </Form>
    </Modal>
  );
}

/** One field's input, named `cf-<id>` (area fields add `-length` and `-width`). */
function FieldInput({
  field,
  current,
}: {
  field: Pick<CustomField, 'id' | 'name' | 'valueType' | 'options'>;
  current: CustomFieldValue;
}) {
  const name = `cf-${field.id}`;
  if (field.valueType === 'BOOLEAN')
    return (
      <label className="inline-checkbox">
        <input type="checkbox" name={name} defaultChecked={current === true} />
        {field.name}
      </label>
    );
  if (field.valueType === 'AREA') {
    const area = current && typeof current === 'object' ? current : null;
    return (
      <div className="form-row">
        <Field label={`${field.name}: length`}>
          <input name={`${name}-length`} type="number" min="0" step="any" defaultValue={area?.length ?? ''} />
        </Field>
        <Field label={`${field.name}: width`}>
          <input name={`${name}-width`} type="number" min="0" step="any" defaultValue={area?.width ?? ''} />
        </Field>
      </div>
    );
  }
  if (field.valueType === 'DROPDOWN')
    return (
      <Field label={field.name}>
        <Select name={name} defaultValue={typeof current === 'string' ? current : ''}>
          <option value="">Not set</option>
          {field.options?.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </Select>
      </Field>
    );
  return (
    <Field label={field.name}>
      <input
        name={name}
        type={field.valueType === 'NUMBER' ? 'number' : 'text'}
        step="any"
        maxLength={2000}
        defaultValue={current === null || current === undefined ? '' : String(current)}
      />
    </Field>
  );
}

// The add dialog has its own form, so inside another form it renders in the page body and keeps its submit to itself.
const OwnForm = ({ children }: { children: ReactNode }) =>
  createPortal(<div onSubmit={(event) => event.stopPropagation()}>{children}</div>, document.body);

/** A record's custom fields, with Edit for users who may change the record and Add field for administrators. */
export function CustomFieldsCard({
  entityType,
  entityId,
  canEdit,
  canAddField = false,
}: {
  entityType: CustomFieldTarget;
  entityId: string;
  canEdit: boolean;
  canAddField?: boolean;
}) {
  const [refresh, setRefresh] = useState(0);
  const resource = useResource<{ items: RecordField[] }>(
    `custom-fields/values?entityType=${entityType}&entityId=${encodeURIComponent(entityId)}`,
    refresh,
  );
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const items = resource.data?.items ?? [];
  if (!resource.loading && !resource.error && !items.length && !canAddField) return null;
  const shown = items.filter((field) => formatValue(field, field.value) !== null);
  const editable = items.filter((field) => !field.archived);
  return (
    <section className="card custom-values-card">
      <SectionTitle
        title="Custom fields"
        action={
          <div className="action-group">
            {canAddField && (
              <Button variant="ghost" aria-label={addFieldLabel(entityType)} onClick={() => setAdding(true)}>
                <Plus size={15} />
                Add field
              </Button>
            )}
            {canEdit && !!editable.length && (
              <Button variant="ghost" onClick={() => setEditing(true)}>
                <ListPlus size={15} />
                Edit
              </Button>
            )}
          </div>
        }
      />
      {resource.loading && !resource.data ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : shown.length ? (
        <dl className="custom-values">
          {shown.map((field) => (
            <div key={field.id}>
              <dt>
                {field.name}
                {field.inherited && <small className="cell-note">from {field.target.toLowerCase()}</small>}
              </dt>
              <dd>
                {formatValue(field, field.value)}
                {field.isDefault && <small className="cell-note">default</small>}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="muted">{items.length ? 'No values yet.' : `No ${targetSingular[entityType]} fields yet.`}</p>
      )}
      {editing && (
        <Modal title="Edit custom fields" onClose={() => setEditing(false)}>
          <Form
            submitLabel="Save fields"
            onCancel={() => setEditing(false)}
            onSubmit={async (data) => {
              const values = enteredValues(
                editable,
                (name) => value(data, name),
                (name) => data.get(name) === 'on',
              );
              if (Object.keys(values).length)
                await save('custom-fields/values', { entityType, entityId, values }, 'PUT');
              setEditing(false);
              setRefresh((current) => current + 1);
            }}
          >
            {editable.map((field) => (
              <FieldInput key={field.id} field={field} current={field.value} />
            ))}
          </Form>
        </Modal>
      )}
      {adding && (
        <AddFieldDialog
          target={entityType}
          fixed
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            setRefresh((current) => current + 1);
          }}
        />
      )}
    </section>
  );
}

type Carried = { create: boolean; fields: FormField[] };
/**
 * A form's custom fields. On a create form (no `entityId`) inputs start on each field's default; on a team member's
 * edit form they start on the member's values. `customFieldsFrom` reads what changed. Administrators can add a field
 * without leaving the form.
 */
export function CustomFieldInputs({
  target,
  entityId,
  canAddField = false,
}: {
  target: CustomFieldTarget;
  entityId?: string;
  canAddField?: boolean;
}) {
  const [refresh, setRefresh] = useState(0);
  const [adding, setAdding] = useState(false);
  const definitions = useResource<{ items: CustomField[] }>(
    entityId ? null : `custom-fields?target=${target}`,
    refresh,
  );
  const current = useResource<{ items: RecordField[] }>(
    entityId ? `custom-fields/values?entityType=${target}&entityId=${encodeURIComponent(entityId)}` : null,
    refresh,
  );
  const resource = entityId ? current : definitions;
  const fields = entityId
    ? (current.data?.items ?? []).filter((field) => !field.archived)
    : (definitions.data?.items ?? [])
        .filter((field) => !field.archived)
        .map((field) => ({ ...field, value: field.defaultValue }));
  // Others see nothing while it first loads or when there are no fields.
  const nothing = resource.loading && !resource.data ? true : !resource.error && !fields.length;
  if (!canAddField && nothing) return null;
  const carried: Carried = {
    create: !entityId,
    fields: fields.map(({ id, valueType, value }) => ({ id, valueType, value })),
  };
  return (
    <fieldset className="form-custom-fields">
      <legend>Custom fields</legend>
      {resource.loading && !resource.data ? (
        <small className="muted">Loading custom fields…</small>
      ) : resource.error ? (
        <ErrorMessage
          message={`Custom fields could not load (${resource.error}). Retry, or fill them in after saving.`}
          retry={resource.reload}
        />
      ) : (
        <>
          <input type="hidden" name="cf-definitions" value={JSON.stringify(carried)} />
          {fields.map((field) => (
            <FieldInput key={field.id} field={field} current={field.value} />
          ))}
          {!fields.length && <small className="muted">No {targetSingular[target]} fields yet.</small>}
        </>
      )}
      {canAddField && (
        <div>
          <Button type="button" variant="ghost" onClick={() => setAdding(true)}>
            <Plus size={15} />
            Add custom field
          </Button>
        </div>
      )}
      {adding && (
        <OwnForm>
          <AddFieldDialog
            target={target}
            fixed
            onClose={() => setAdding(false)}
            onSaved={() => {
              setAdding(false);
              setRefresh((count) => count + 1);
            }}
          />
        </OwnForm>
      )}
    </fieldset>
  );
}

/** The custom field values a form's `CustomFieldInputs` changed; a create form leaves out emptied inputs, so defaults apply. */
export function customFieldsFrom(data: FormData) {
  const raw = data.get('cf-definitions');
  if (!raw) return {};
  const carried = JSON.parse(String(raw)) as Carried;
  const read = (name: string) => value(data, name),
    checked = (name: string) => data.get(name) === 'on';
  return carried.create
    ? createdValues(
        carried.fields.map(({ id, valueType, value: start }) => ({ id, valueType, defaultValue: start })),
        read,
        checked,
      )
    : enteredValues(carried.fields, read, checked);
}

/** `{ customFields }` for a create request body, or nothing when no value was entered. */
export function customFieldsBody(data: FormData) {
  const values = customFieldsFrom(data);
  return Object.keys(values).length ? { customFields: values } : {};
}
