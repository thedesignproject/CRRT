import type { Meta, StoryObj } from "@storybook/react-vite";
import { ThemeToggle } from "../../../src/design-system/components/theme-toggle";

const meta = { title: "Landing/ThemeToggle", component: ThemeToggle, tags: ["autodocs"] } satisfies Meta<typeof ThemeToggle>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
