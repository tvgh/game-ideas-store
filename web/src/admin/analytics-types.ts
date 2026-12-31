export type TrafficRange = "today" | "yesterday" | "7d" | "30d";
export type DailyTraffic = { date: string; pv: number | null; visits: number | null };
export type Breakdown = { label: string; hits: number }[];
export type TrafficReport = {
  range: TrafficRange;
  start: number;
  end: number;
  queried_at: number;
  daily: DailyTraffic[] | null;
  totals: { pv: number; visits: number } | null;
  sources: Breakdown | null;
  countries: Breakdown | null;
  devices: Breakdown | null;
  browsers: Breakdown | null;
};

export type Usage = { used: number } & (
  | { limit: null }
  | { limit: number; remaining: number; percent: number; excess: number }
);
export type QuotaReport = {
  start: number;
  reset_at: number;
  queried_at: number;
  workers: (Usage & { site: number }) | null;
  reads: Usage | null;
  writes: Usage | null;
};
