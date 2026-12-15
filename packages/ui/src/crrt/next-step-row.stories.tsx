import type { Meta, StoryObj } from "@storybook/react-vite";
import { NextStepRow } from "./next-step-row";

const meta = {
  title: "CRRT Patterns/NextStepRow",
  component: NextStepRow,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof NextStepRow>;

export default meta;

export const Default: StoryObj = {
  render: () => (
    <ul>
      <NextStepRow step={{ id: "s1", title: "Shorten the hero headline", requesters: ["Ana Pérez", "Bo Li"], comments: 2, tag: "copy" }} />
    </ul>
  ),
};
