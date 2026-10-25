/**
 * Lightweight bridge from the per-room WebSocket hook to the always-mounted
 * sidebar.  FriendList owns loadFriends() and the notice state; keeping this
 * tiny event bus avoids moving WebSocket ownership out of useChat or adding a
 * second socket just for friendship events.  Events are ephemeral and only
 * affect the current tab.
 */
export interface FriendAddedPayload {
  id: number;
  username: string;
}

type FriendAddedListener = (friend: FriendAddedPayload) => void;

const listeners = new Set<FriendAddedListener>();

export function subscribeFriendAdded(
  listener: FriendAddedListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitFriendAdded(friend: FriendAddedPayload): void {
  // Iterate over a snapshot so a listener may unsubscribe during dispatch.
  // One broken listener must not prevent the sidebar from refreshing.
  for (const listener of [...listeners]) {
    try {
      listener(friend);
    } catch (caught) {
      console.error("[friend.added] listener failed", caught);
    }
  }
}
