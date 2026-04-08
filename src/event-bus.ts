type ConversationListener = (payload: unknown) => void;

export class ConversationEventBus {
  listeners: Map<string, Set<ConversationListener>>;

  constructor() {
    this.listeners = new Map();
  }

  subscribe(conversationId: string, send: ConversationListener) {
    const set = this.listeners.get(conversationId) || new Set();
    set.add(send);
    this.listeners.set(conversationId, set);
    return () => {
      const current = this.listeners.get(conversationId);
      if (!current) {
        return;
      }
      current.delete(send);
      if (current.size === 0) {
        this.listeners.delete(conversationId);
      }
    };
  }

  publish(conversationId: string, payload: unknown) {
    const set = this.listeners.get(conversationId);
    if (!set) {
      return;
    }
    for (const send of set) {
      send(payload);
    }
  }
}
