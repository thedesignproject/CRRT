import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "../../../src/design-system/components/button";
import { CTAGroup } from "../../../src/design-system/components/cta-group";

const meta = { title: "Landing/CTAGroup", component: CTAGroup, tags: ["autodocs"] } satisfies Meta<typeof CTAGroup>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <CTAGroup>
      <Button>Start trial</Button>
      <Button tone="secondary">Add to Chrome</Button>
    </CTAGroup>
  ),
};
