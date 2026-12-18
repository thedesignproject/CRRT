import type { Meta, StoryObj } from "@storybook/react-vite";
import { SetupChecklist } from "./setup-checklist";

const meta = {
  title: "CRRT Patterns/SetupChecklist",
  component: SetupChecklist,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof SetupChecklist>;

export default meta;

export const Default: StoryObj = {
  render: () => (
    <SetupChecklist
      className="w-56"
      steps={[
        { id: "a", label: "Connect your agent", done: true },
        { id: "w", label: "Install the widget" },
        { id: "t", label: "Invite your team" },
        { id: "s", label: "Connect Storybook", optional: true, href: "#" },
      ]}
    />
  ),
};
