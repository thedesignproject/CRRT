import type { Meta, StoryObj } from "@storybook/react-vite";
import { ConnectionStatus } from "./connection-status";

const meta = {
  title: "CRRT Patterns/ConnectionStatus",
  component: ConnectionStatus,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof ConnectionStatus>;

export default meta;

export const Default: StoryObj = {
  render: () => (
    <div className="flex flex-col gap-3">
      <ConnectionStatus state="waiting" />
      <ConnectionStatus state="connected" client="Claude Code" />
      <ConnectionStatus state="failed" />
    </div>
  ),
};
