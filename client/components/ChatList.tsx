'use client';

import { ArrowDown, type LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ChatMessage } from '@shared/chat';
import { useStrings } from '../lib/i18n';
import { countNewer, markEnd, type Mark } from '../lib/newer';

type Props = {
  icon: LucideIcon;
  title: string;
  note?: string;
  messages: ChatMessage[];
  /** The same list before the search filter. */
  all: ChatMessage[];
  /** That filter, for the list a pause has frozen. */
  matches: (message: ChatMessage) => boolean;
  paused?: boolean;
  render: (message: ChatMessage) => ReactNode;
  empty: string;
};

const BOTTOM_THRESHOLD = 80;

/**
 * Panel heading and a scroll container that follows new messages while the user is at the bottom.
 * Scrolling up stops following and shows a jump button with the unseen count.
 * While paused the list is frozen at its current contents, which a search still narrows.
 */
export function ChatList({ icon: Icon, title, note, messages, all, matches, paused = false, render, empty }: Props) {
  const t = useStrings();
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  /** Where the list ended when the user scrolled up; undefined while following. */
  const [leftAt, setLeftAt] = useState<Mark>();
  const [frozen, setFrozen] = useState<ChatMessage[] | null>(null);

  useEffect(() => {
    setFrozen(paused ? all : null);
    // Only the pause flag should snapshot; message updates while paused must not refresh the snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused]);

  const frozenMatches = useMemo(() => frozen?.filter(matches), [frozen, matches]);
  const shown = frozenMatches ?? messages;
  const shownAll = frozen ?? all;
  const unseen = leftAt === undefined ? null : countNewer(shown, shownAll, leftAt);
  const waiting = frozen && countNewer(messages, all, markEnd(frozen));

  const follow = (on: boolean) => {
    if (on === following.current) return;
    following.current = on;
    setLeftAt(on ? undefined : markEnd(shownAll));
  };

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    // An emptied list (another stream) has nothing left to scroll back to.
    if (!shown.length) {
      following.current = true;
      setLeftAt(undefined);
    }
    if (following.current) node.scrollTop = node.scrollHeight;
  }, [shown]);

  const onScroll = () => {
    const node = scroller.current;
    if (!node) return;
    follow(node.scrollHeight - node.scrollTop - node.clientHeight <= BOTTOM_THRESHOLD);
  };

  const jump = () => {
    const node = scroller.current;
    if (!node) return;
    follow(true);
    node.scrollTop = node.scrollHeight;
  };

  return (
    <>
      <div className="panel__head">
        <Icon size={13} />
        {title}
        {note && <span className="panel__note">{note}</span>}
        {waiting && <span className="panel__note panel__note--paused">{t.pausedWaiting(waiting)}</span>}
      </div>
      <div className="list">
        <div className="list__scroll" ref={scroller} onScroll={onScroll}>
          {shown.length ? shown.map(render) : <p className="list__empty">{empty}</p>}
        </div>
        {unseen && (
          <button type="button" className="list__jump" onClick={jump}>
            <ArrowDown size={14} />
            {t.newMessages(unseen)}
          </button>
        )}
      </div>
    </>
  );
}
