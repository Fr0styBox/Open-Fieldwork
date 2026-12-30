'use client';

import { useEffect, useState } from 'react';
import { Pencil, Plus, Trash2, Users } from 'lucide-react';
import { humanize, save, type User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { crewNameProblem, crewOf, memberSummary, movingMembers, type Crew } from '@/lib/crews';
import { Button, Empty, ErrorMessage, Field, Form, Loading, Modal, Select } from './ui';

/** Crews in an assignment field; each chosen crew adds its current members (sent as `crewIds`). */
export function CrewChoices() {
  const crews = useResource<Crew[]>('crews');
  if (crews.loading || crews.error || !crews.data?.length) return null;
  return (
    <div className="field crew-choices">
      <span>Crews</span>
      <div className="checkbox-list">
        {crews.data.map((crew) => (
          <label key={crew.id}>
            <input type="checkbox" name="crewIds" value={crew.id} />
            <span>
              {crew.name}
              <small>{memberSummary(crew)}</small>
            </span>
          </label>
        ))}
      </div>
      <small>A crew adds everyone in it now; later crew changes do not change this visit.</small>
    </div>
  );
}

/** Crews chosen in a form, for the request body. */
export const chosenCrews = (data: FormData) => {
  const crewIds = data.getAll('crewIds').map(String);
  return crewIds.length ? { crewIds } : {};
};

/** "Manage crews": create, rename, change members, delete. */
export function ManageCrewsDialog({ onClose, notify }: { onClose: () => void; notify: (message: string) => void }) {
  const crews = useResource<Crew[]>('crews');
  const team = useResource<User[]>('team');
  const [editing, setEditing] = useState<Crew | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Crew | null>(null);
  const done = (message: string) => {
    setEditing(null);
    setDeleting(null);
    crews.reload();
    notify(message);
  };
  return (
    <Modal
      title="Manage crews"
      subtitle="Group your team to assign work and filter the schedule by crew."
      onClose={onClose}
      wide
    >
      {crews.loading ? (
        <Loading />
      ) : crews.error ? (
        <ErrorMessage message={crews.error} retry={crews.reload} />
      ) : (
        <>
          <div className="crew-list">
            {crews.data?.length ? (
              crews.data.map((crew) => (
                <div className="crew-row" key={crew.id}>
                  <span className="square-icon">
                    <Users size={17} />
                  </span>
                  <div>
                    <strong>{crew.name}</strong>
                    <small>
                      {crew.members.length} {crew.members.length === 1 ? 'member' : 'members'} ·{' '}
                      {memberSummary(crew, 5)}
                    </small>
                  </div>
                  <Button variant="ghost" onClick={() => setEditing(crew)}>
                    <Pencil size={14} />
                    Edit
                  </Button>
                  <Button variant="ghost" aria-label={`Delete ${crew.name}`} onClick={() => setDeleting(crew)}>
                    <Trash2 size={14} />
                  </Button>
                </div>
              ))
            ) : (
              <Empty title="No crews yet" text="Create a crew to schedule a group of team members in one step." />
            )}
          </div>
          <div className="form-footer">
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
            <Button onClick={() => setEditing('new')}>
              <Plus size={15} />
              Create crew
            </Button>
          </div>
        </>
      )}
      {editing && crews.data && (
        <CrewEditor
          crew={editing === 'new' ? null : editing}
          crews={crews.data}
          team={team.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={done}
        />
      )}
      {deleting && (
        <Modal title={`Delete ${deleting.name}`} onClose={() => setDeleting(null)}>
          <p className="confirm-copy">
            Deleting a crew removes only the crew. Anyone already assigned to a visit through it stays assigned.
          </p>
          <Form
            submitLabel="Delete crew"
            onCancel={() => setDeleting(null)}
            onSubmit={async () => {
              await save(`crews/${deleting.id}`, {}, 'DELETE');
              done('Crew deleted.');
            }}
          >
            <span />
          </Form>
        </Modal>
      )}
    </Modal>
  );
}

function CrewEditor({
  crew,
  crews,
  team,
  onClose,
  onSaved,
}: {
  crew: Crew | null;
  crews: Crew[];
  team: User[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState(crew?.name ?? '');
  const [members, setMembers] = useState<string[]>(crew?.members.map((member) => member.id) ?? []);
  const [moveConfirmed, setMoveConfirmed] = useState(false);
  const moving = movingMembers(crews, crew?.id ?? null, members);
  const problem = crewNameProblem(name, crews, crew?.id ?? null);
  const people = team.filter((member) => member.active !== false || members.includes(member.id));
  return (
    <Modal
      title={crew ? `Edit ${crew.name}` : 'Create crew'}
      subtitle="A team member belongs to one crew at a time."
      onClose={onClose}
    >
      <Form
        submitLabel={crew ? 'Save crew' : 'Create crew'}
        onCancel={onClose}
        onSubmit={async () => {
          if (problem) throw new Error(problem);
          if (moving.length && !moveConfirmed) throw new Error('Confirm moving team members from their current crew.');
          await save(
            crew ? `crews/${crew.id}` : 'crews',
            { name: name.trim(), memberIds: members, ...(moving.length ? { moveFromOtherCrews: true } : {}) },
            crew ? 'PATCH' : 'POST',
          );
          onSaved(crew ? 'Crew updated.' : 'Crew created.');
        }}
      >
        <Field label="Crew name" required>
          <input
            value={name}
            maxLength={80}
            required
            onChange={(event) => setName(event.target.value)}
            placeholder="North crew"
          />
        </Field>
        <div className="field">
          <span>Members</span>
          <div className="checkbox-list">
            {people.map((member) => {
              const other = crewOf(crews, member.id);
              return (
                <label key={member.id}>
                  <input
                    type="checkbox"
                    checked={members.includes(member.id)}
                    onChange={(event) =>
                      setMembers((current) =>
                        event.target.checked ? [...current, member.id] : current.filter((id) => id !== member.id),
                      )
                    }
                  />
                  <span>
                    {member.name}
                    <small>
                      {humanize(member.role)}
                      {other && other.id !== crew?.id ? ` · in ${other.name}` : ''}
                    </small>
                  </span>
                </label>
              );
            })}
          </div>
        </div>
        {moving.length > 0 && (
          <label className="inline-checkbox crew-move">
            <input
              type="checkbox"
              checked={moveConfirmed}
              onChange={(event) => setMoveConfirmed(event.target.checked)}
            />
            Move{' '}
            {moving.length === 1
              ? `${team.find((member) => member.id === moving[0].userId)?.name ?? 'this member'} from ${moving[0].crew.name}`
              : `${moving.length} members from their current crews`}
          </label>
        )}
        <p className="confirm-copy">
          Crew changes apply to work scheduled from now on. Visits already scheduled keep their team.
        </p>
      </Form>
    </Modal>
  );
}

/** The schedule's team filter: everyone, or a crew's work. */
export function CrewFilter({
  value,
  onChange,
  refresh,
}: {
  value: string;
  onChange: (crewId: string) => void;
  refresh: number;
}) {
  // Reloads with the page, so a crew created in Manage crews appears at once.
  const crews = useResource<Crew[]>('crews', refresh);
  // A deleted crew stops filtering the schedule.
  useEffect(() => {
    if (value && crews.data && !crews.data.some((crew) => crew.id === value)) onChange('');
  }, [value, crews.data, onChange]);
  if (!crews.data?.length) return null;
  return (
    <Select aria-label="Filter the schedule by crew" value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">All team members</option>
      {crews.data.map((crew) => (
        <option key={crew.id} value={crew.id}>
          {crew.name}
        </option>
      ))}
    </Select>
  );
}
