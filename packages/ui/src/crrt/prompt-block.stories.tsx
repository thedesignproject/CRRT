import type { Meta, StoryObj } from "@storybook/react-vite";
import { PromptBlock } from "./prompt-block";

const meta = {
  title: "CRRT Patterns/PromptBlock",
  component: PromptBlock,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof PromptBlock>;

export default meta;

export const Default: StoryObj = {
  render: () => (
    <PromptBlock
      header="Paste this into your agent"
      prompt="Install the CRRT widget on acme.io with project key K7F-29Q, then open a pull request."
      highlight={["acme.io", "K7F-29Q"]}
    />
  ),
};
