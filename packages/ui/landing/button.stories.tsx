import type { Meta, StoryObj } from "@storybook/react-vite";
import { Moon } from "lucide-react";
import { Button, IconButton } from "../../../src/design-system/components/button";

const meta = { title: "Landing/Button", component: Button, subcomponents: { IconButton }, tags: ["autodocs"] } satisfies Meta<typeof Button>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { render: (args) => <Button {...args}>Start 14-day trial</Button> };

export const Tones: Story = {
  render: () => (
    <div style={{ display: "flex", gap: 12 }}>
      <Button>Start 14-day trial</Button>
      <Button tone="secondary">Add to Chrome</Button>
      <Button tone="quiet">See pricing</Button>
    </div>
  ),
};

export const Icon: Story = { render: () => <IconButton label="Switch to dark mode"><Moon aria-hidden="true" size={17} /></IconButton> };
