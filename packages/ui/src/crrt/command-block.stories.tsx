import type { Meta, StoryObj } from "@storybook/react-vite";
import { CommandBlock } from "./command-block";

const meta = {
  title: "CRRT Patterns/CommandBlock",
  component: CommandBlock,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof CommandBlock>;

export default meta;

export const Default: StoryObj = {
  render: () => (
    <CommandBlock
      command="claude mcp add --scope user --transport http crrt https://crrt.ai/mcp"
      steps={["Run it once per machine.", "Restart your agent."]}
    />
  ),
};
