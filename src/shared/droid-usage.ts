export type UsageTotal = { totalCost: number; totalTokens: number };
export type DroidUsage = {
  all: UsageTotal;
  days: (UsageTotal & { date: string })[];
  unpriced: boolean;
};
