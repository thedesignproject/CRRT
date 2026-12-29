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

/** `copyLabel` names the button for text that isn't a prompt, such as a script tag. */
export const ScriptTag: StoryObj = {
  render: () => (
    <PromptBlock
      header={<span className="px-1.5 font-medium text-text-body">Paste this into your site’s &lt;head&gt;</span>}
      prompt={'<script src="https://cdn.jsdelivr.net/npm/@thedesignproject/crrt@0/dist/crrt.js" data-project="proj_acme" defer></script>'}
      highlight={["proj_acme"]}
      copyLabel="Copy tag"
    />
  ),
};
