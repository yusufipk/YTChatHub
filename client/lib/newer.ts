import type { ChatMessage } from '@shared/chat';
import { MAX_REGULAR } from './useEvents';

/** Place in a list: the id of its last message, or null when the list was empty. */
export type Mark = string | null;

export const markEnd = (messages: ChatMessage[]): Mark => messages.at(-1)?.id ?? null;

/**
 * Label for how many of `messages` arrived after `mark`, null for none. `all` is the same list before the search filter.
 * Old messages leave a busy list. Once the marked one is gone, or a list that was empty at the mark is full,
 * more may have arrived than the list still holds, so the count gets a plus.
 */
export function countNewer(messages: ChatMessage[], all: ChatMessage[], mark: Mark): string | null {
  const end = all.findIndex((message) => message.id === mark);
  const older = new Set(all.slice(0, end + 1).map((message) => message.id));
  const count = messages.filter((message) => !older.has(message.id)).length;
  if (!count) return null;
  const dropped = mark === null ? all.length >= MAX_REGULAR : end < 0;
  return dropped ? `${count}+` : String(count);
}
