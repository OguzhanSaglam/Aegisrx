export const MISSION_STATES = [
  "draft", "planning", "awaiting_approval", "researching", "implementing", "testing", "evaluating",
  "checkpointing", "continuing", "completed", "paused", "blocked", "failed", "cancelled",
] as const;
export type MissionState = (typeof MISSION_STATES)[number];

export const ACTIVE: MissionState[] = [
  "planning", "researching", "implementing", "testing", "evaluating", "checkpointing", "continuing",
];
export const TERMINAL: MissionState[] = ["completed", "failed", "cancelled"];

const interruptions: MissionState[] = ["paused", "blocked", "failed", "cancelled"];

const NEXT: Record<MissionState, MissionState[]> = {
  draft: ["planning", "cancelled"],
  planning: ["awaiting_approval", ...interruptions],
  awaiting_approval: ["draft", "researching", "checkpointing", "continuing", "completed", ...interruptions],
  researching: ["implementing", "continuing", ...interruptions],
  implementing: ["testing", "evaluating", "researching", ...interruptions],
  testing: ["evaluating", "implementing", "researching", ...interruptions],
  evaluating: ["checkpointing", "awaiting_approval", "researching", ...interruptions],
  checkpointing: ["continuing", "researching", ...interruptions],
  continuing: ["researching", "implementing", "testing", "evaluating", "checkpointing", "awaiting_approval", "completed", ...interruptions],
  paused: ["draft", "awaiting_approval", ...ACTIVE, "cancelled"],
  blocked: ["continuing", "planning", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
};

export const canTransition = (from: MissionState, to: MissionState): boolean => NEXT[from].includes(to);

/** Mission state shown while a task of this kind runs. */
export const TASK_STATE: Record<string, MissionState | null> = {
  plan: "planning",
  survey: "researching",
  baseline: "researching",
  hypothesize: "researching",
  implement: "implementing",
  review: "implementing",
  test: "testing",
  benchmark: "testing",
  evaluate: "evaluating",
  checkpoint: "checkpointing",
  rerun: null,
};
