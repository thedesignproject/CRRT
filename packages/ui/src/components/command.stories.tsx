import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "./command";

const meta = {
  title: "Components/Command",
  component: Command,
  tags: ["autodocs"],
} satisfies Meta<typeof Command>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => (
    <Command {...args} className="w-96 rounded-12 ring-1 ring-soft-200">
      <CommandInput placeholder="Search commands" aria-label="Search commands" />
      <CommandList>
        <CommandEmpty>No matching commands.</CommandEmpty>
        <CommandGroup heading="Go to">
          <CommandItem>
            Inbox <CommandShortcut>G I</CommandShortcut>
          </CommandItem>
          <CommandItem>
            Agent runs <CommandShortcut>G A</CommandShortcut>
          </CommandItem>
        </CommandGroup>
        <CommandSeparator />
        <CommandGroup heading="Project">
          <CommandItem>Copy install snippet</CommandItem>
          <CommandItem>Invite a teammate</CommandItem>
        </CommandGroup>
      </CommandList>
    </Command>
  ),
};
