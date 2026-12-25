import type { Db, Row } from "@aegis/core";

export interface Context {
  mission: Row;
  repository: Row;
  profile: Row;
  task: Row;
  actor: string;
  signal: AbortSignal;
  /** Open runs of this task; the heartbeat checks them for cancel requests. */
  runs: Set<string>;
}

export interface Outcome {
  result: Row;
  /** The work finished but its acceptance condition did not hold. Downstream steps are skipped, evaluation still runs. */
  rejected?: string;
  /** Runs in the transaction that closes the task, before its status changes. */
  apply?: (db: Db, mission: Row) => Promise<void>;
  /** Runs in the same transaction, after the task is closed. */
  after?: (db: Db, mission: Row) => Promise<void>;
}

/** Retrying cannot help; the mission is blocked with this reason. */
export class FatalTask extends Error {}
export class BudgetExhausted extends FatalTask {}
