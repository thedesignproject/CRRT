import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import { Input } from "./input";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

const meta = {
  title: "Components/Popover",
  component: Popover,
  tags: ["autodocs"],
  argTypes: { defaultOpen: { control: "boolean" } },
} satisfies Meta<typeof Popover>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => (
    <Popover {...args}>
      <PopoverTrigger asChild>
        <Button intent="neutral" emphasis="stroke">Filter by page</Button>
      </PopoverTrigger>
      <PopoverContent className="grid gap-2">
        <label className="grid gap-1.5 text-sm">
          Page path
          <Input placeholder="/pricing" />
        </label>
      </PopoverContent>
    </Popover>
  ),
};

export const Open: Story = { ...Default, args: { defaultOpen: true } };
