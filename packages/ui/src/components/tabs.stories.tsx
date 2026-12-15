import type { Meta, StoryObj } from "@storybook/react-vite";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";

const meta = {
  title: "Components/Tabs",
  component: Tabs,
  tags: ["autodocs"],
} satisfies Meta<typeof Tabs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { defaultValue: "comments" },
  render: (args) => (
    <Tabs {...args} className="w-96">
      <TabsList>
        <TabsTrigger value="comments">Comments</TabsTrigger>
        <TabsTrigger value="activity">Activity</TabsTrigger>
      </TabsList>
      <TabsContent value="comments" className="text-sm text-text-body">4 open comments on /pricing.</TabsContent>
      <TabsContent value="activity" className="text-sm text-text-body">Leo moved comment #2 to testing.</TabsContent>
    </Tabs>
  ),
};

export const Underline: Story = {
  args: { defaultValue: "comments" },
  render: (args) => (
    <Tabs {...args} className="w-96">
      <TabsList variant="underline">
        <TabsTrigger value="comments">Comments</TabsTrigger>
        <TabsTrigger value="activity">Activity</TabsTrigger>
      </TabsList>
      <TabsContent value="comments" className="text-sm text-text-body">4 open comments on /pricing.</TabsContent>
      <TabsContent value="activity" className="text-sm text-text-body">Leo moved comment #2 to testing.</TabsContent>
    </Tabs>
  ),
};
