import type { Meta, StoryObj } from "@storybook/react-vite";
import { Pin } from "./pin";

const meta = {
  title: "CRRT Patterns/Pin",
  component: Pin,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof Pin>;

export default meta;

export const Default: StoryObj<typeof meta> = {
  args: { n: 3 },
};
