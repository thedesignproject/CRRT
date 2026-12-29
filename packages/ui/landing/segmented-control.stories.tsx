import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { SegmentedControl } from "../../../src/design-system/components/segmented-control";

const meta = { title: "Landing/SegmentedControl", component: SegmentedControl, tags: ["autodocs"] } satisfies Meta<typeof SegmentedControl>;
export default meta;
type Story = StoryObj;

const options = [
  { value: "monthly", label: "Monthly" },
  { value: "yearly", label: "Yearly", note: "2 months free" },
] as const;

function BillingCycle() {
  const [cycle, setCycle] = useState<"monthly" | "yearly">("yearly");
  return <SegmentedControl label="Billing cycle" value={cycle} options={options} onChange={setCycle} />;
}

export const Default: Story = { render: () => <BillingCycle /> };
