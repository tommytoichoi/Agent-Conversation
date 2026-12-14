/**
 * The models offered in the model picker. The id goes to `claude --model` as it is.
 *
 * Full ids, not the CLI's aliases: an alias means "the newest one this Claude Code version
 * knows", which on an older install is an older and sometimes pricier model.
 * Any other id can still be typed in by hand.
 */
export interface ModelChoice {
  id: string;
  name: string;
  /** What it is good for, shown next to the name. */
  note: string;
  /** List price next to the most expensive choice, as a rough guide to how fast it uses up the plan. */
  cost: string;
}

export const MODELS: ModelChoice[] = [
  { id: "claude-haiku-5-5", name: "Haiku 5.5", note: "nhanh nhất, hợp hỏi tiến độ", cost: "giá ≈ 1/80 Fable" },
  { id: "claude-sonnet-5-5", name: "Sonnet 5.5", note: "cân bằng, hợp tranh luận thường ngày", cost: "giá ≈ 1/4 Fable" },
  { id: "claude-opus-5-5", name: "Opus 5.5", note: "mạnh, hợp soi code và kiến trúc", cost: "giá ≈ 1/2 Fable" },
  { id: "claude-fable-5-2", name: "Fable 5.2", note: "mạnh nhất", cost: "đắt nhất" },
];
