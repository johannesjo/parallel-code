/** Child updates that wait on a coordinator task until its agent is told. */
export interface StagedNotification {
  batchId: string;
  notificationIds: string[];
  text: string;
  autoFireAt: number;
  userEdited: boolean;
  hiddenCompletionCount?: number;
}

/** One batch of child updates as it was sent, whatever is staged since. */
export type SentChildUpdate = Pick<StagedNotification, 'batchId' | 'notificationIds' | 'text'>;
