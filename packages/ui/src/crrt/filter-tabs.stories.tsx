import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { FilterTabs } from "./filter-tabs";

const meta = {
  title: "CRRT Patterns/FilterTabs",
  component: FilterTabs,
  tags: ["autodocs"],
  decorators: [(Story) => <div className="max-w-170 bg-surface-2 p-6 font-sans text-sm text-text-strong">{Story()}</div>],
} satisfies Meta<typeof FilterTabs>;

export default meta;

export const Default: StoryObj = {
  render: function Render() {
    const [v, setV] = useState<"all" | "open" | "agent" | "testing" | "fixed">("all");
    return (
      <FilterTabs
        label="Status"
        value={v}
        onChange={setV}
        options={[
          { id: "all", label: "All", count: 4 },
          { id: "open", label: "Open", count: 1 },
          { id: "agent", label: "Agent", count: 1 },
          { id: "testing", label: "Testing", count: 1 },
          { id: "fixed", label: "Done", count: 0 },
        ]}
      />
    );
  },
};
