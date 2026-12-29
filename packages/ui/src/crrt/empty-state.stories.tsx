import type { Meta, StoryObj } from "@storybook/react-vite";
import { Inbox } from "lucide-react";
import { EmptyState } from "./empty-state";

const meta = {
  title: "CRRT Patterns/EmptyState",
  component: EmptyState,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof EmptyState>;

export default meta;

export const Default: StoryObj = {
  render: () => (
    <EmptyState icon={<Inbox />} title="No pins yet">
      Pins land here when someone comments on your app with the widget.
    </EmptyState>
  ),
};
