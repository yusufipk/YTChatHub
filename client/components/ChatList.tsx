'use client';

import { ArrowDown } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ChatMessage } from '@shared/chat';
import { useStrings } from '../lib/i18n';
import { countNewer, markEnd, type Mark } from '../lib/newer';

type Props = {
  messages: ChatMessage[];
  /** The same list before the search filter. */
  all: ChatMessage[];
  paused?: boolean;
  render: (message: ChatMessage) => ReactNode;
  empty: string;
};

const BOTTOM_THRESHOLD = 80;

/**
 * Scroll container that follows new messages while the user is at the bottom.
 * Scrolling up stops following and shows a jump button with the unseen count.
 * While paused the list is frozen at its current contents.
 */
export function ChatList({ messages, all, paused = false, render, empty }: Props) {
  const t = useStrings();
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  /** Where the list ended when the user scrolled up; undefined while following. */
  const [leftAt, setLeftAt] = useState<Mark>();
  const [frozen, setFrozen] = useState<{ messages: ChatMessage[]; all: ChatMessage[] } | null>(null);

  useEffect(() => {
    setFrozen(paused ? { messages, all } : null);
    // Only the pause flag should snapshot; message updates while paused must not refresh the snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused]);

  const { messages: shown, all: shownAll } = frozen ?? { messages, all };
  const unseen = leftAt === undefined ? null : countNewer(shown, shownAll, leftAt);
  const waiting = frozen && countNewer(messages, all, markEnd(frozen.all));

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
      {waiting && <span className="list__paused">{t.pausedWaiting(waiting)}</span>}
    </div>
  );
}
