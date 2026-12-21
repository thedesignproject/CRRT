import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "../../../src/design-system/components/button";
import { PricingCard } from "../../../src/design-system/components/pricing-card";

const meta = { title: "Landing/PricingCard", component: PricingCard, tags: ["autodocs"] } satisfies Meta<typeof PricingCard>;
export default meta;
type Story = StoryObj;

export const Default: Story = {
  render: () => (
    <div style={{ maxWidth: 360 }}>
      <PricingCard name="Pro" price="$19" suffix="/ month" description="For product teams" recommended action={<Button>Start trial</Button>}>
        <ul>
          <li>Unlimited projects</li>
          <li>Issue tracker sync</li>
        </ul>
      </PricingCard>
    </div>
  ),
};
