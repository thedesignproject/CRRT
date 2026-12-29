import type { Meta, StoryObj } from "@storybook/react-vite";
import { ShortcutBar } from "./shortcut-bar";

const meta = {
  title: "CRRT Patterns/ShortcutBar",
  component: ShortcutBar,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof ShortcutBar>;

export default meta;

export const Default: StoryObj = {
  render: () => <ShortcutBar shortcuts={[{ keys: ["J", "K"], label: "Move" }, { keys: ["E"], label: "Done" }, { keys: ["R"], label: "Reply" }]} />,
};
