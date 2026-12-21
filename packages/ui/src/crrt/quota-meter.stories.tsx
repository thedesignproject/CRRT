import type { Meta, StoryObj } from "@storybook/react-vite";
import { QuotaMeter } from "./quota-meter";

const meta = {
  title: "CRRT Patterns/QuotaMeter",
  component: QuotaMeter,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof QuotaMeter>;

export default meta;

export const Default: StoryObj = {
  render: () => (
    <div className="flex flex-col gap-4">
      <QuotaMeter plan="Free" used={2} limit={25} />
      <QuotaMeter plan="Free" used={18} limit={25} upgradeHref="#" />
    </div>
  ),
};
