import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Button } from "./button";

const meta = {
  title: "Components/Button",
  component: Button,
  args: { children: "Button", onClick: fn() },
  argTypes: {
    intent: { control: "select", options: ["primary", "neutral", "error"] },
    emphasis: { control: "select", options: ["filled", "stroke", "lighter", "ghost", "link"] },
    size: { control: "select", options: ["xs", "sm", "md", "lg"] },
  },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

// Named after Studio's former variants, so each maps onto its earlier snapshot.
export const Default: Story = { args: { intent: "primary", emphasis: "filled" } };
export const Secondary: Story = { args: { intent: "neutral", emphasis: "lighter" } };
export const Outline: Story = { args: { intent: "neutral", emphasis: "stroke" } };
export const Ghost: Story = { args: { intent: "neutral", emphasis: "ghost" } };
export const Destructive: Story = { args: { intent: "error", emphasis: "lighter" } };
export const Link: Story = { args: { intent: "primary", emphasis: "link" } };
export const Loading: Story = { args: { loading: true, children: "Saving" } };
export const Sizes: Story = {
  render: (args) => (
    <div className="flex items-center gap-2">
      {(["xs", "sm", "md", "lg"] as const).map((size) => (
        <Button key={size} {...args} size={size}>
          {size}
        </Button>
      ))}
    </div>
  ),
};
