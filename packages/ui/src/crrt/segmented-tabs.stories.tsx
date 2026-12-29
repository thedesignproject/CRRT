import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { SegmentedTabs } from "./segmented-tabs";

const meta = {
  title: "CRRT Patterns/SegmentedTabs",
  component: SegmentedTabs,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof SegmentedTabs>;

export default meta;

export const Default: StoryObj = {
  render: function Render() {
    const [v, setV] = useState("Claude Code");
    return <SegmentedTabs label="Agent client" options={["Claude Code", "Codex", "Cursor", "Claude", "Other"]} value={v} onChange={setV} />;
  },
};
