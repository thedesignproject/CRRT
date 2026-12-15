import type { Meta, StoryObj } from "@storybook/react-vite";
import { Thread } from "./thread";

const meta = {
  title: "CRRT Patterns/Thread",
  component: Thread,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof Thread>;

export default meta;

export const Default: StoryObj = {
  render: () => (
    <Thread
      onReply={() => {}}
      messages={[
        { id: "1", author: "Leo Park", body: "Use the brand orange on the badge.", time: "12m" },
        { id: "2", author: "Claude Code", body: "Swapped .plan-badge to the carrot token. Ready to test.", time: "3m", agent: true },
      ]}
    />
  ),
};
