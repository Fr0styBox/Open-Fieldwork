'use client';
import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Bell, SlidersHorizontal } from 'lucide-react';
import { date, money, save, time, type User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { mentionHref, mentionsReadEvent, type MentionFeed, type MentionItem } from '@/lib/note-mentions';
import {
  bellLabel,
  feedDetails,
  feedLine,
  feedTypeLabels,
  seesActivityFeed,
  toggledHidden,
  type ActivityFeed,
  type FeedItem,
  type FeedType,
} from '@/lib/activity-feed';

/**
 * The bell in the top bar opens the person's mentions feed, the notes where they were tagged, newest first, with the
 * unread count on the bell. Opening one marks it read and goes to its page. People who may view clients also get the
 * Activity tab, the account's latest activity; entries newer than their last look mark the bell, and Customize hides
 * notification types for them only. It checks again when the page changes and every minute.
 */
export function MentionsBell({ user }: { user?: User | null }) {
  const pathname = usePathname(),
    router = useRouter();
  const feedOn = seesActivityFeed(user);
  const [tick, setTick] = useState(0),
    [open, setOpen] = useState(false),
    [error, setError] = useState('');
  const [chosen, setTab] = useState<'activity' | 'mentions'>('activity');
  const tab = feedOn ? chosen : 'mentions';
  const [customizing, setCustomizing] = useState(false),
    [seenAt, setSeenAt] = useState<string | null>(null);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const feed = useResource<MentionFeed>('mentions', tick + pathname.length);
  const activity = useResource<ActivityFeed>(feedOn ? 'activity-feed' : null, tick + pathname.length);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !panel.current?.contains(event.target as Node))
        setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  // Looking at the activity tab clears the bell's marker; the entries keep their "new" look until the next check.
  const newActivity =
    activity.data && !(seenAt && activity.data.items.every((item) => !item.isNew || item.at <= seenAt))
      ? activity.data.newCount
      : 0;
  useEffect(() => {
    const newest = activity.data?.items[0]?.at;
    if (!open || tab !== 'activity' || !activity.data?.newCount || !newest) return;
    let live = true;
    // Up to the newest entry shown, so one arriving after this check stays new.
    save<{ seenAt: string }>('activity-feed/seen', { through: newest })
      .then((result) => {
        if (live) setSeenAt(result.seenAt);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [open, tab, activity.data]);
  const unread = feed.data?.unread ?? 0;
  async function openItem(item: MentionItem) {
    setError('');
    try {
      if (!item.readAt) {
        await save('mentions/read', { ids: [item.id] });
        window.dispatchEvent(new Event(mentionsReadEvent));
      }
      setOpen(false);
      setTick((value) => value + 1);
      router.push(mentionHref(item.record));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to open the mention.');
    }
  }
  async function readAll() {
    setError('');
    try {
      await save('mentions/read', { all: true });
      window.dispatchEvent(new Event(mentionsReadEvent));
      setTick((value) => value + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to mark the mentions read.');
    }
  }
  function openActivity(item: FeedItem) {
    if (!item.href) return;
    setOpen(false);
    router.push(item.href);
  }
  async function toggle(type: FeedType, shown: boolean) {
    if (!activity.data) return;
    setError('');
    try {
      await save(
        'activity-feed/settings',
        { hidden: toggledHidden(activity.data.types, activity.data.hidden, type, shown) },
        'PUT',
      );
      await activity.reload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to save your feed choices.');
    }
  }
  const label = bellLabel(unread, newActivity, feedOn);
  return (
    <div className="mentions-bell" ref={panel}>
      <button
        type="button"
        className="icon-button bell-button"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
      >
        <Bell size={18} />
        {unread > 0 ? (
          <span className="bell-count" aria-hidden="true">
            {unread > 99 ? '99+' : unread}
          </span>
        ) : (
          newActivity > 0 && <span className="bell-dot" aria-hidden="true" />
        )}
      </button>
      {open && (
        <div className="mentions-panel" role="dialog" aria-label={feedOn ? 'Notifications' : 'Mentions'}>
          {feedOn && (
            <div className="bell-tabs" role="tablist" aria-label="Notifications">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'activity'}
                className={tab === 'activity' ? 'selected' : ''}
                onClick={() => setTab('activity')}
              >
                Activity{newActivity > 0 && <span className="bell-tab-dot" aria-label="new" />}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'mentions'}
                className={tab === 'mentions' ? 'selected' : ''}
                onClick={() => setTab('mentions')}
              >
                Mentions{unread > 0 && <span className="bell-tab-count">{unread > 99 ? '99+' : unread}</span>}
              </button>
            </div>
          )}
          {error && (
            <p className="mentions-error" role="alert">
              {error}
            </p>
          )}
          {tab === 'activity' && feedOn ? (
            <>
              <div className="mentions-head">
                <strong>Activity</strong>
                <button
                  type="button"
                  className="text-link"
                  aria-expanded={customizing}
                  onClick={() => setCustomizing((value) => !value)}
                >
                  <SlidersHorizontal size={13} />
                  {customizing ? 'Done' : 'Customize'}
                </button>
              </div>
              {customizing && activity.data && (
                <fieldset className="feed-customize">
                  <legend>Show in your feed</legend>
                  {activity.data.types.map((type) => (
                    <label key={type} className="inline-checkbox">
                      <input
                        type="checkbox"
                        checked={!activity.data!.hidden.includes(type)}
                        onChange={(event) => void toggle(type, event.target.checked)}
                      />
                      {feedTypeLabels[type]}
                    </label>
                  ))}
                  <small>Only you see these choices. The feed lists the latest 100 notifications.</small>
                </fieldset>
              )}
              {activity.error ? (
                <p className="muted">{activity.error}</p>
              ) : !activity.data ? (
                <p className="muted">Loading…</p>
              ) : activity.data.items.length ? (
                <ul>
                  {activity.data.items.map((item) => (
                    <li key={item.id} className={item.isNew ? 'unread' : undefined}>
                      <button type="button" onClick={() => openActivity(item)} aria-disabled={!item.href}>
                        <small>
                          {feedTypeLabels[item.type]}
                          {item.isNew ? ' · New' : ''}
                        </small>
                        <span>{feedLine(item)}</span>
                        {feedDetails(item, money, date) && <small>{feedDetails(item, money, date)}</small>}
                        <small className="muted">
                          {date(item.at)} · {time(item.at)}
                        </small>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">
                  {activity.data.hidden.length
                    ? 'Nothing to show for the types you chose. Use Customize to show more.'
                    : 'No activity yet. Work your team does shows here as it happens.'}
                </p>
              )}
            </>
          ) : (
            <>
              <div className="mentions-head">
                <strong>Mentions</strong>
                {unread > 0 && (
                  <button type="button" className="text-link" onClick={() => void readAll()}>
                    Mark all read
                  </button>
                )}
              </div>
              {feed.error ? (
                <p className="muted">{feed.error}</p>
              ) : !feed.data ? (
                <p className="muted">Loading…</p>
              ) : feed.data.items.length ? (
                <ul>
                  {feed.data.items.map((item) => (
                    <li key={item.id} className={item.readAt ? undefined : 'unread'}>
                      <button type="button" onClick={() => void openItem(item)}>
                        <small>
                          {item.mentionedBy ?? 'Someone'} mentioned {item.viaAdmins ? '@admins' : 'you'} ·{' '}
                          {item.record.label}
                          {item.record.clientName ? ` · ${item.record.clientName}` : ''}
                        </small>
                        <span>{item.preview}</span>
                        <small className="muted">
                          {date(item.createdAt)} · {time(item.createdAt)}
                        </small>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">No mentions yet. When a teammate tags you in a note, it shows here.</p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
