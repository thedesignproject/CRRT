import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import { Kbd } from "./kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

const meta = {
  title: "Components/Tooltip",
  component: Tooltip,
  tags: ["autodocs"],
  argTypes: { defaultOpen: { control: "boolean" } },
} satisfies Meta<typeof Tooltip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => (
    <Tooltip {...args}>
      <TooltipTrigger asChild>
        <Button intent="neutral" emphasis="ghost">Next comment</Button>
      </TooltipTrigger>
      <TooltipContent>
        Next comment <Kbd>J</Kbd>
      </TooltipContent>
    </Tooltip>
  ),
};

export const Open: Story = { ...Default, args: { defaultOpen: true } };
