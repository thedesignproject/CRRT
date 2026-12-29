import type { Meta, StoryObj } from "@storybook/react-vite";
import { PinnedPreview } from "./pinned-preview";

const meta = {
  title: "CRRT Patterns/PinnedPreview",
  component: PinnedPreview,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof PinnedPreview>;

export default meta;

export const Default: StoryObj = {
  render: () => <PinnedPreview url="app.acme.com/pricing" pin={2} />,
};
