import type { AgentChatState, ChatItem } from '../shared/agent-chat-types.js';

/** Both providers build an ordered transcript one item at a time. Index it as it
 *  grows so replay and streaming don't search all earlier messages on each update. */
export class ChatItems {
  private readonly positions = new Map<string, number>();

  constructor(private readonly state: AgentChatState) {}

  get(id: string): ChatItem | undefined {
    const index = this.positions.get(id);
    return index === undefined ? undefined : this.state.items[index];
  }

  upsert(item: ChatItem): void {
    const index = this.positions.get(item.id);
    if (index === undefined) {
      this.positions.set(item.id, this.state.items.length);
      this.state.items.push(item);
    } else this.state.items[index] = item;
  }

  /** Claude repeats superseded IDs on later messages. Only rebuild on an actual removal. */
  remove(ids: ReadonlySet<string>): boolean {
    if (![...ids].some((id) => this.positions.has(id))) return false;
    this.state.items = this.state.items.filter((item) => !ids.has(item.id));
    this.positions.clear();
    this.state.items.forEach((item, index) => this.positions.set(item.id, index));
    return true;
  }
}
