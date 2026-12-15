import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "./select";

const meta = {
  title: "Components/Select",
  component: Select,
  tags: ["autodocs"],
  argTypes: { defaultOpen: { control: "boolean" } },
} satisfies Meta<typeof Select>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { defaultValue: "open" },
  render: (args) => (
    <Select {...args}>
      <SelectTrigger aria-label="Status" className="w-44">
        <SelectValue placeholder="Pick a status" />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectLabel>Status</SelectLabel>
          <SelectItem value="open">Open</SelectItem>
          <SelectItem value="agent">With agent</SelectItem>
          <SelectItem value="testing">Testing</SelectItem>
        </SelectGroup>
        <SelectSeparator />
        <SelectItem value="fixed">Fixed</SelectItem>
      </SelectContent>
    </Select>
  ),
};

export const Open: Story = { ...Default, args: { ...Default.args, defaultOpen: true } };
