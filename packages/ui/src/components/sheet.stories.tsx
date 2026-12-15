import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "./sheet";

const meta = {
  title: "Components/Sheet",
  component: Sheet,
  tags: ["autodocs"],
  argTypes: { defaultOpen: { control: "boolean" } },
} satisfies Meta<typeof Sheet>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => (
    <Sheet {...args}>
      <SheetTrigger asChild>
        <Button intent="neutral" emphasis="stroke">Show details</Button>
      </SheetTrigger>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Comment #12</SheetTitle>
          <SheetDescription>Left by Ana Pérez on /pricing, 4 minutes ago.</SheetDescription>
        </SheetHeader>
        <p className="text-sm text-text-body">The CTA sits below the fold on laptops.</p>
        <SheetFooter>
          <SheetClose asChild>
            <Button intent="neutral" emphasis="stroke">Close</Button>
          </SheetClose>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  ),
};

export const Open: Story = { ...Default, args: { defaultOpen: true } };
