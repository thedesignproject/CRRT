import type { Meta, StoryObj } from "@storybook/react-vite";
import { CarrotMark } from "./carrot-mark";

const meta = {
  title: "CRRT Patterns/CarrotMark",
  component: CarrotMark,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof CarrotMark>;

export default meta;

export const Default: StoryObj<typeof meta> = {
  args: { size: 32 },
};
