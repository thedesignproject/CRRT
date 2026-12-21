import type { Meta, StoryObj } from "@storybook/react-vite";
import { DemoFrame } from "../../../src/design-system/components/demo-frame";

const meta = { title: "Landing/DemoFrame", component: DemoFrame, tags: ["autodocs"] } satisfies Meta<typeof DemoFrame>;
export default meta;
type Story = StoryObj;

export const Default: Story = {
  render: () => (
    <DemoFrame title="Homepage review" status="Ready for review">
      <p>Pin a comment on any element, then send it to your issue tracker.</p>
    </DemoFrame>
  ),
};
