import type { Meta, StoryObj } from "@storybook/react-vite";
import { AgentRunCard } from "./agent-run-card";

const meta = {
  title: "CRRT Patterns/AgentRunCard",
  component: AgentRunCard,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof AgentRunCard>;

export default meta;

export const Default: StoryObj = {
  render: () => (
    <AgentRunCard
      agent="Claude Code"
      state="working"
      title="Swap the plan badge to the carrot token"
      steps={[
        { t: "0:04", tool: "read_comment", detail: "#2 on /pricing", state: "done" },
        { t: "0:11", tool: "edit_file", detail: "src/pricing/PlanBadge.tsx", state: "done" },
        { t: "0:19", tool: "run_tests", state: "running" },
      ]}
    />
  ),
};
