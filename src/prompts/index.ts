import type { McpServer, GetPromptResult } from "@modelcontextprotocol/server";

const user = (text: string): GetPromptResult => ({ messages: [{ role: "user", content: { type: "text", text } }] });

const NOTE = "Don't give medical diagnoses. Judge progress on trend weight, not single weigh-ins.";

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "weight_check_in",
    { title: "Weight check-in", description: "How is my weight and body composition trending?" },
    () =>
      user(
        [
          "Give me a weight check-in.",
          "1. Call withings_overview for the latest weigh-in, trend changes, goal distance and flags.",
          '2. Call withings_body_composition_get with range "last_90_days" for the longer trend.',
          "Report: where my trend weight is now and how fast it is moving (kg per week), how fat mass and muscle mass changed, how far I am from my goal and roughly when I'd reach it at this rate, and anything flagged.",
          NOTE,
        ].join("\n"),
      ),
  );

  server.registerPrompt(
    "body_composition_review",
    { title: "Body composition review", description: "A longer look at fat, muscle and water over the past year" },
    () =>
      user(
        [
          "Review my body composition over the past year.",
          '1. Call withings_body_composition_get with range "last_365_days".',
          "Describe the trend in weight, fat mass, muscle mass and water mass, split into phases if the direction changed, and say what the changes suggest (fat loss vs water or muscle).",
          "Mention that scale bioimpedance readings are noisy and vary with hydration, so trends over weeks matter more than single days.",
          NOTE,
        ].join("\n"),
      ),
  );
}
