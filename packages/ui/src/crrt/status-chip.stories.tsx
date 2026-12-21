import type { Meta, StoryObj } from "@storybook/react-vite";
import { StatusChip } from "./status-chip";

const meta = {
  title: "CRRT Patterns/StatusChip",
  component: StatusChip,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof StatusChip>;

export default meta;

export const Default: StoryObj = {
  render: () => (
    <div className="flex gap-2">
      {(["open", "agent", "testing", "fixed"] as const).map((s) => (
        <StatusChip key={s} status={s} />
      ))}
    </div>
  ),
};
